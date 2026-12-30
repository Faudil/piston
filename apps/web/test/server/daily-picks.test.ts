import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  apiUsage,
  applications,
  dailyPickRuns,
  dailyPicks,
  eq,
  jobOffers,
  jobPostingChecks,
  jobSearchCache,
  resumes,
  users,
} from '@piston/db'
import picksRoute from '../../server/api/daily-picks.get'
import moreRoute from '../../server/api/daily-picks/more.post'
import settingsRoute from '../../server/api/daily-picks/settings.patch'
import feedbackRoute from '../../server/api/daily-picks/[id]/feedback.post'
import searchRoute from '../../server/api/jobs/search.post'
import {
  jobTitleFrom,
  parisDay,
  parisHour,
  prepareMorningPicks,
} from '../../server/utils/daily-picks'
import { fetchPostingCheck, isTooOld, looksClosed } from '../../server/utils/job-postings'
import { normalizeSearchText, searchCacheKey } from '../../server/utils/tavily'
import { testState } from './state'
import { callRoute, insertOffer, loginAsNewUser, mockClaude, resetTestState } from './helpers'

let fetchMock: ReturnType<typeof vi.spyOn>

const ad = (n: number, extra: Record<string, unknown> = {}) => ({
  title: `Chargé de communication H/F ${n}`,
  url: `https://www.welcometothejungle.com/fr/companies/acme/jobs/ad-${n}`,
  content: `Annonce ${n} : animer nos réseaux sociaux à Lyon.`,
  published_date: new Date().toISOString().slice(0, 10),
  ...extra,
})

/**
 * Answers Tavily searches with `ads`, and ad pages with 200 (open) unless
 * the URL is in `closed`, which answers 404.
 */
function mockWeb(ads: Array<ReturnType<typeof ad>>, closed: string[] = []) {
  fetchMock.mockImplementation(async (input: unknown) => {
    const url = String(input)
    if (url === 'https://api.tavily.com/search') {
      return new Response(JSON.stringify({ usage: { credits: 1 }, results: ads }))
    }
    if (closed.includes(url)) return new Response('Not found', { status: 404 })
    return new Response('<h1>Chargé de communication</h1><button>Postuler</button>')
  })
}
const tavilyCalls = () =>
  fetchMock.mock.calls.filter(([url]) => String(url) === 'https://api.tavily.com/search').length
const pageCalls = () =>
  fetchMock.mock.calls.filter(([url]) => String(url) !== 'https://api.tavily.com/search').length

const ratings = (...items: Array<[number, number]>) => ({
  ratings: items.map(([index, score]) => ({ index, score, reason: `Raison ${index}.` })),
})

const getPicks = () => callRoute(picksRoute, { path: '/api/daily-picks' })
const morePicks = () => callRoute(moreRoute, { method: 'POST', path: '/api/daily-picks/more' })
const setEnabled = (enabled: boolean) =>
  callRoute(settingsRoute, {
    method: 'PATCH',
    path: '/api/daily-picks/settings',
    body: { enabled },
  })

/**
 * A logged-in user with daily picks on and a saved offer to search from. The
 * resume counts as already read (no titles), so Claude is only called to rate.
 */
async function optedInUser(email?: string) {
  const login = await loginAsNewUser(email)
  await testState.db
    .update(resumes)
    .set({ searchTitles: [] })
    .where(eq(resumes.id, login.resume.id))
  await insertOffer(login.user.id, { title: 'Chargé de communication H/F - Globex' })
  expect((await setEnabled(true)).status).toBe(200)
  return login
}

beforeEach(async () => {
  await resetTestState()
  fetchMock = vi.spyOn(globalThis, 'fetch')
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'info').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('daily picks are opt-in', () => {
  it('requires a login', async () => {
    expect((await getPicks()).status).toBe(401)
  })

  it('searches nothing until the user turns them on', async () => {
    const { user } = await loginAsNewUser()
    await insertOffer(user.id, { title: 'Chargé de communication' })
    const claude = mockClaude({ text: '{}', parsed: ratings([0, 90]) })

    const response = await getPicks()
    expect(await response.json()).toMatchObject({ enabled: false, state: 'off', picks: [] })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(claude.parse).not.toHaveBeenCalled()
    expect(await testState.db.select().from(apiUsage)).toHaveLength(0)
  })

  it('saves the setting on the user and can turn it off again', async () => {
    const { user } = await loginAsNewUser()
    await setEnabled(true)
    const [on] = await testState.db.select().from(users).where(eq(users.id, user.id))
    expect(on!.dailyPicksEnabled).toBe(true)
    await setEnabled(false)
    expect((await (await getPicks()).json()).state).toBe('off')
  })

  it('validates the setting', async () => {
    await loginAsNewUser()
    const response = await callRoute(settingsRoute, {
      method: 'PATCH',
      path: '/api/daily-picks/settings',
      body: { enabled: 'yes' },
    })
    expect(response.status).toBe(400)
  })
})

describe('GET /api/daily-picks', () => {
  it('says when nothing tells which job to look for', async () => {
    await loginAsNewUser()
    await setEnabled(true)
    expect(await (await getPicks()).json()).toMatchObject({ enabled: true, state: 'no_query' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('looks once a day: one search, one rating call, then reads the saved picks', async () => {
    await optedInUser()
    mockWeb([ad(1), ad(2), ad(3), ad(4)])
    const claude = mockClaude({ text: '{}', parsed: ratings([0, 90], [1, 40], [2, 70], [3, 60]) })

    const first = await (await getPicks()).json()
    expect(first.state).toBe('ready')
    expect(first.queries).toEqual(['Chargé de communication'])
    // Ranked by score, the one under the threshold left out.
    expect(first.picks.map((p: { url: string }) => p.url)).toEqual([
      ad(1).url,
      ad(3).url,
      ad(4).url,
    ])
    expect(first.picks[0]).toMatchObject({
      score: 90,
      reason: 'Raison 0.',
      source: 'www.welcometothejungle.com',
    })
    expect(tavilyCalls()).toBe(1)
    expect(claude.parse).toHaveBeenCalledTimes(1)
    const [params] = claude.parseCalls as Array<{ model: string }>
    expect(params!.model).toBe('claude-haiku-5-5')

    fetchMock.mockClear()
    const second = await (await getPicks()).json()
    expect(second.picks).toHaveLength(3)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(claude.parse).toHaveBeenCalledTimes(1)
  })

  it('never sends an ad that is closed to Claude', async () => {
    await optedInUser()
    mockWeb([ad(1), ad(2)], [ad(1).url])
    const claude = mockClaude({ text: '{}', parsed: ratings([0, 90]) })

    const body = await (await getPicks()).json()
    const [params] = claude.parseCalls as Array<{ messages: Array<{ content: string }> }>
    expect(params!.messages[0]!.content).not.toContain('ad-1')
    expect(params!.messages[0]!.content).toContain('Chargé de communication H/F 2')
    expect(body.picks.map((p: { url: string }) => p.url)).toEqual([ad(2).url])
    const [check] = await testState.db
      .select()
      .from(jobPostingChecks)
      .where(eq(jobPostingChecks.url, ad(1).url))
    expect(check).toMatchObject({ open: false, reason: 'gone' })
  })

  it('skips ads published too long ago without fetching them', async () => {
    await optedInUser()
    mockWeb([ad(1, { published_date: '2025-01-01' })])
    const claude = mockClaude({ text: '{}', parsed: ratings([0, 90]) })
    const body = await (await getPicks()).json()
    expect(body.picks).toEqual([])
    expect(pageCalls()).toBe(0)
    expect(claude.parse).not.toHaveBeenCalled()
  })

  it('shares searches and page checks between users', async () => {
    await optedInUser()
    mockWeb([ad(1), ad(2)])
    mockClaude({ text: '{}', parsed: ratings([0, 90]) })
    await getPicks()
    expect(tavilyCalls()).toBe(1)

    fetchMock.mockClear()
    await optedInUser('other@example.com')
    const body = await (await getPicks()).json()
    expect(body.picks).toHaveLength(1)
    expect(tavilyCalls()).toBe(0)
    expect(pageCalls()).toBe(0) // checked less than 12 hours ago
  })

  it('makes no new search once 70 % of the monthly web budget is spent', async () => {
    const { user } = await optedInUser()
    await testState.db.insert(apiUsage).values({
      userId: user.id,
      provider: 'tavily',
      operation: 'search',
      status: 'done',
      credits: 700,
    })
    mockWeb([ad(1)])
    const claude = mockClaude({ text: '{}', parsed: ratings([0, 90]) })
    const body = await (await getPicks()).json()
    expect(body).toMatchObject({ state: 'ready', picks: [] })
    expect(tavilyCalls()).toBe(0)
    expect(claude.parse).not.toHaveBeenCalled()
  })

  it('does not suggest an ad again, nor one already saved as an offer', async () => {
    const { user } = await optedInUser()
    await insertOffer(user.id, { title: 'Autre', url: ad(2).url })
    await testState.db.insert(dailyPicks).values({
      userId: user.id,
      day: '2026-01-01',
      url: ad(1).url,
      title: 'x',
      source: 'x',
      score: 80,
      reason: 'x',
    })
    mockWeb([ad(1), ad(2), ad(3)])
    const claude = mockClaude({ text: '{}', parsed: ratings([0, 90]) })
    const body = await (await getPicks()).json()
    expect(body.picks.map((p: { url: string }) => p.url)).toEqual([ad(3).url])
    const [params] = claude.parseCalls as Array<{ messages: Array<{ content: string }> }>
    expect(params!.messages[0]!.content).not.toMatch(/ad-1|ad-2/)
  })

  it('tries again on the next visit when the look failed', async () => {
    await optedInUser()
    fetchMock.mockResolvedValue(new Response('{}', { status: 500 }))
    expect((await getPicks()).status).toBe(502)
    expect(await testState.db.select().from(dailyPickRuns)).toHaveLength(0)

    mockWeb([ad(1)])
    mockClaude({ text: '{}', parsed: ratings([0, 90]) })
    expect((await (await getPicks()).json()).picks).toHaveLength(1)
  })
})

describe('reading the CV', () => {
  it('reads what to search for off the resume once per version', async () => {
    const { user, resume } = await loginAsNewUser()
    await setEnabled(true)
    mockWeb([ad(1)])
    const claude = mockClaude({
      text: '{}',
      parsed: {
        searchTitles: ['Chargée de communication (H/F)', 'Community manager'],
        city: 'Lyon',
      },
    })

    const body = await (await getPicks()).json()
    // No saved offer, no built CV: the searches come from the resume alone.
    expect(body.queries).toEqual(['Chargée de communication', 'Community manager'])
    const [first] = claude.parseCalls as Array<{
      model: string
      messages: Array<{ content: string }>
    }>
    expect(first!.model).toBe('claude-haiku-5-5')
    expect(first!.messages[0]!.content).toContain('<cv>')
    const search = fetchMock.mock.calls.find(
      ([url]) => String(url) === 'https://api.tavily.com/search',
    )!
    expect(JSON.parse(search[1].body).query).toBe("Chargée de communication offre d'emploi Lyon")

    const [saved] = await testState.db.select().from(resumes).where(eq(resumes.id, resume.id))
    expect(saved).toMatchObject({
      searchTitles: ['Chargée de communication', 'Community manager'],
      searchCity: 'Lyon',
    })
    const usage = await testState.db.select().from(apiUsage).where(eq(apiUsage.userId, user.id))
    expect(usage.map((row) => row.operation)).toContain('cv_search_terms')

    // Next look: the saved titles are reused, the resume is not read again.
    claude.parse.mockClear()
    await morePicks()
    const reads = (claude.parseCalls as Array<{ system: string }>).filter((call) =>
      String(call.system).includes('decide what to type into French job boards'),
    )
    expect(reads).toHaveLength(1)
  })

  it('prefers the city the user typed in the job search', async () => {
    await loginAsNewUser()
    await setEnabled(true)
    mockWeb([ad(1)])
    mockClaude({ text: '{}', parsed: { searchTitles: ['Comptable'], city: 'Lyon' } })
    await callRoute(picksRoute, { path: '/api/daily-picks?location=Nantes' })
    const search = fetchMock.mock.calls.find(
      ([url]) => String(url) === 'https://api.tavily.com/search',
    )!
    expect(JSON.parse(search[1].body).query).toBe("Comptable offre d'emploi Nantes")
  })
})

describe('morning picks', () => {
  /** Opted in, with a dashboard visit `daysAgo` days ago. */
  async function visitor(email: string, daysAgo: number) {
    const { user } = await optedInUser(email)
    await testState.db
      .update(users)
      .set({ dailyPicksSeenAt: new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000) })
      .where(eq(users.id, user.id))
    return user
  }

  it('prepares picks for opted-in users seen this week only', async () => {
    const recent = await visitor('recent@example.com', 2)
    await visitor('gone@example.com', 10)
    const { user: optedOut } = await loginAsNewUser('off@example.com')
    await testState.db
      .update(users)
      .set({ dailyPicksSeenAt: new Date() })
      .where(eq(users.id, optedOut.id))
    mockWeb([ad(1), ad(2)])
    mockClaude({ text: '{}', parsed: ratings([0, 90]) })

    expect(await prepareMorningPicks()).toBe(1)
    const picks = await testState.db.select().from(dailyPicks)
    expect(picks.map((p) => p.userId)).toEqual([recent.id])
    expect(await testState.db.select().from(dailyPickRuns)).toHaveLength(1)

    // Their visit then reads the prepared picks: no new search, no new call.
    fetchMock.mockClear()
    testState.user = { id: recent.id, email: recent.email, displayName: recent.displayName }
    const body = await (await getPicks()).json()
    expect(body.picks).toHaveLength(1)
    expect(fetchMock).not.toHaveBeenCalled()
    // Already done today: a second run skips them.
    expect(await prepareMorningPicks()).toBe(0)
  })

  it('keeps going when one user fails', async () => {
    await visitor('a@example.com', 1)
    await visitor('b@example.com', 1)
    let searches = 0
    fetchMock.mockImplementation(async (input: unknown) => {
      if (String(input) === 'https://api.tavily.com/search') {
        searches += 1
        if (searches === 1) return new Response('{}', { status: 500 })
        return new Response(JSON.stringify({ results: [ad(1)] }))
      }
      return new Response('<h1>Offre</h1>')
    })
    mockClaude({ text: '{}', parsed: ratings([0, 90]) })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await prepareMorningPicks()).toBe(1)
    // The failed user has no run row: their next visit or morning tries again.
    expect(await testState.db.select().from(dailyPickRuns)).toHaveLength(1)
  })

  it('notes dashboard visits for the morning run', async () => {
    const { user } = await loginAsNewUser()
    await callRoute(picksRoute, { path: '/api/daily-picks?location=Lille' })
    const [row] = await testState.db.select().from(users).where(eq(users.id, user.id))
    expect(row!.dailyPicksSeenAt).toBeInstanceOf(Date)
    expect(row!.dailyPicksLocation).toBe('Lille')
  })

  it('tells the Paris hour', () => {
    expect(parisHour(new Date('2026-12-30T06:30:00Z'))).toBe(7)
    expect(parisHour(new Date('2026-07-01T04:30:00Z'))).toBe(6)
  })
})

describe('POST /api/daily-picks/more', () => {
  it('looks again among cached searches only, a few times a day', async () => {
    await optedInUser()
    mockWeb([ad(1), ad(2), ad(3), ad(4), ad(5)])
    mockClaude({ text: '{}', parsed: ratings([0, 90]) })
    await getPicks()
    expect(tavilyCalls()).toBe(1)

    fetchMock.mockClear()
    const claude = mockClaude({ text: '{}', parsed: ratings([0, 80]) })
    const body = await (await morePicks()).json()
    expect(tavilyCalls()).toBe(0)
    expect(body.picks.map((p: { url: string }) => p.url)).toEqual([ad(1).url, ad(2).url])
    const [params] = claude.parseCalls as Array<{ messages: Array<{ content: string }> }>
    expect(params!.messages[0]!.content).not.toContain('ad-1')
    expect(body.canRefresh).toBe(true)

    expect((await morePicks()).status).toBe(200)
    const last = await morePicks()
    expect(last.status).toBe(429)
    expect((await last.json()).message).toBe(
      "C'est tout pour aujourd'hui. De nouvelles offres demain.",
    )
  })
})

describe('POST /api/daily-picks/:id/feedback', () => {
  const answer = (id: string, body: unknown) =>
    callRoute(feedbackRoute, {
      method: 'POST',
      path: `/api/daily-picks/${id}/feedback`,
      route: '/api/daily-picks/:id/feedback',
      body,
    })

  async function twoPicks() {
    const login = await optedInUser()
    mockWeb([ad(1), ad(2), ad(3), ad(4)])
    mockClaude({ text: '{}', parsed: ratings([0, 90], [1, 80], [2, 70]) })
    const { picks } = await (await getPicks()).json()
    return { ...login, picks: picks as Array<{ id: string; url: string }> }
  }

  it("« J'ai postulé » adds the ad to the tracked applications as sent", async () => {
    const { user, picks } = await twoPicks()
    const response = await answer(picks[0]!.id, { feedback: 'applied' })
    expect(response.status).toBe(200)
    const { offerId, applicationId } = await response.json()

    const [offer] = await testState.db.select().from(jobOffers).where(eq(jobOffers.id, offerId))
    expect(offer).toMatchObject({ userId: user.id, url: ad(1).url, title: ad(1).title })
    const [application] = await testState.db
      .select()
      .from(applications)
      .where(eq(applications.id, applicationId))
    expect(application).toMatchObject({ jobOfferId: offerId, status: 'sent' })
    expect(application!.statusHistory).toEqual([{ status: 'sent', at: expect.any(String) }])

    const after = await (await getPicks()).json()
    expect(after.picks.map((p: { url: string }) => p.url)).toEqual([ad(2).url, ad(3).url])
    // Saying it twice does not create a second application.
    expect((await answer(picks[0]!.id, { feedback: 'applied' })).status).toBe(200)
    expect(await testState.db.select().from(applications)).toHaveLength(1)
  })

  it('reuses an offer already saved with the same link', async () => {
    const { user, picks } = await twoPicks()
    const saved = await insertOffer(user.id, { url: ad(1).url })
    const { offerId } = await (await answer(picks[0]!.id, { feedback: 'applied' })).json()
    expect(offerId).toBe(saved.id)
  })

  it('tells Claude what the user applied to and turned down', async () => {
    const { picks } = await twoPicks()
    await answer(picks[0]!.id, { feedback: 'applied' })
    await answer(picks[1]!.id, { feedback: 'not_interested' })

    const claude = mockClaude({ text: '{}', parsed: ratings([0, 90]) })
    await morePicks()
    const [params] = claude.parseCalls as Array<{ messages: Array<{ content: string }> }>
    const content = params!.messages[0]!.content
    expect(content).toContain(
      `<retours>\n- A postulé : ${ad(1).title}\n- Pas intéressé : ${ad(2).title}\n</retours>`,
    )
  })

  it('hides an ad reported as closed from every user', async () => {
    const { picks } = await twoPicks()
    expect((await answer(picks[0]!.id, { feedback: 'problem' })).status).toBe(400)
    expect((await answer(picks[0]!.id, { feedback: 'problem', problem: 'closed' })).status).toBe(
      200,
    )
    const [check] = await testState.db
      .select()
      .from(jobPostingChecks)
      .where(eq(jobPostingChecks.url, ad(1).url))
    expect(check).toMatchObject({ open: false, reason: 'reported_closed' })

    // Another user searching the same job never gets it.
    await optedInUser('other@example.com')
    const claude = mockClaude({ text: '{}', parsed: ratings([0, 90]) })
    await getPicks()
    const [params] = claude.parseCalls as Array<{ messages: Array<{ content: string }> }>
    expect(params!.messages[0]!.content).not.toContain('ad-1')
  })

  it("only answers for the user's own picks", async () => {
    const { picks } = await twoPicks()
    await loginAsNewUser('other@example.com')
    expect((await answer(picks[0]!.id, { feedback: 'not_interested' })).status).toBe(404)
  })
})

describe('job search cache', () => {
  const search = (query: string) =>
    callRoute(searchRoute, {
      method: 'POST',
      path: '/api/jobs/search',
      body: { query, location: 'Lyon' },
    })

  it('answers the same search, by anyone, from the cache for a few hours', async () => {
    await loginAsNewUser()
    mockWeb([ad(1)])
    expect((await search('Chargée de communication (H/F)')).status).toBe(200)
    await loginAsNewUser('other@example.com')
    const response = await search('communication chargée')
    expect((await response.json()).results).toHaveLength(1)
    expect(tavilyCalls()).toBe(1)
    // The cache hit costs the second user nothing.
    const rows = await testState.db.select().from(apiUsage)
    expect(rows).toHaveLength(1)

    // Older than 6 hours: searched again.
    await testState.db
      .update(jobSearchCache)
      .set({ fetchedAt: new Date(Date.now() - 7 * 60 * 60 * 1000) })
    await search('communication chargée')
    expect(tavilyCalls()).toBe(2)
  })
})

describe('helpers', () => {
  it('normalizes searches so close wordings share a cache entry', () => {
    expect(normalizeSearchText("Chargée de communication (H/F) - offre d'emploi")).toBe(
      'chargee communication',
    )
    expect(searchCacheKey('Communication, chargée', ' LYON ')).toBe(
      searchCacheKey('chargée de communication', 'Lyon'),
    )
    expect(searchCacheKey('comptable', 'Lyon')).not.toBe(searchCacheKey('comptable', 'Paris'))
  })

  it('turns ad titles into job titles', () => {
    expect(jobTitleFrom('Chargé de communication H/F - Globex | Indeed')).toBe(
      'Chargé de communication',
    )
    expect(jobTitleFrom('Comptable (F/H)')).toBe('Comptable')
    expect(jobTitleFrom(' - ')).toBeNull()
  })

  it('counts days in Paris', () => {
    expect(parisDay(new Date('2026-12-14T23:30:00Z'))).toBe('2026-12-15')
  })

  it('recognizes expired ads', () => {
    expect(looksClosed("<p>Cette offre n'est plus disponible.</p>")).toBe(true)
    expect(looksClosed('<p>Désolé, cette offre a expiré</p>')).toBe(true)
    expect(looksClosed('<p>This job has expired on Indeed</p>')).toBe(true)
    expect(looksClosed('<h1>Chargé de communication</h1><p>Postuler</p>')).toBe(false)
    expect(isTooOld('2020-01-01')).toBe(true)
    expect(isTooOld(null)).toBe(false)
  })

  it('reads redirects and errors of job boards', async () => {
    const url = 'https://www.welcometothejungle.com/fr/companies/acme/jobs/ad-1'
    const redirect = (location: string) =>
      new Response(null, { status: 301, headers: { location } })

    fetchMock.mockResolvedValueOnce(redirect('/fr/companies/acme'))
    expect(await fetchPostingCheck(url)).toEqual({ open: false, reason: 'redirected' })
    fetchMock.mockResolvedValueOnce(redirect(url.replace('https:', 'http:')))
    expect(await fetchPostingCheck(url)).toEqual({ open: null, reason: null })
    fetchMock.mockResolvedValueOnce(new Response('', { status: 403 }))
    expect(await fetchPostingCheck(url)).toEqual({ open: null, reason: null })
    fetchMock.mockRejectedValueOnce(new Error('timeout'))
    expect(await fetchPostingCheck(url)).toEqual({ open: null, reason: null })
    expect(fetchMock.mock.calls[0]![1]).toMatchObject({ redirect: 'manual' })

    // Never fetches a page off the job boards.
    fetchMock.mockClear()
    expect(await fetchPostingCheck('http://169.254.169.254/latest')).toEqual({
      open: null,
      reason: null,
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
