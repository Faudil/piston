import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod'
import {
  and,
  applications,
  asc,
  cvDocuments,
  dailyPickRuns,
  dailyPicks,
  desc,
  eq,
  generations,
  gte,
  inArray,
  isNull,
  jobOffers,
  jobPostingChecks,
  resumeProfiles,
  resumes,
  sql,
  users,
} from '@piston/db'
import {
  cvSearchTermsPrompt,
  dailyPicksPrompt,
  wrapAds,
  wrapFeedback,
  wrapResume,
} from '@piston/prompts'
import {
  CvSearchTermsOutput,
  DailyPicksOutput,
  LIMITS,
  upgradeCvDocument,
  type DailyPick,
  type DailyPickFeedbackBody,
  type DailyPickFeedbackResponse,
  type DailyPickProblem,
  type DailyPicksResponse,
  type JobSearchResult,
} from '@piston/shared'

/**
 * Daily job picks: about three job ads a day that fit the user's resume.
 *
 * Opt-in. Nothing runs for a user who has not turned it on. For those who
 * have, picks are prepared each morning (prepareMorningPicks, from 7 h Paris
 * time) if they opened the dashboard in the last 7 days; a visit before that,
 * or after a missed morning, looks for them then. « D'autres offres » looks
 * again, a few times a day at most. What to search for is read off the
 * resume once per version (readCvSearchTerms). Built to spend little:
 *
 * - Searches go through the shared cache (searchJobsCached): users who look
 *   for the same job in the same city share one Tavily call for 48 hours.
 * - At most one new Tavily search per user per day, on the first look only,
 *   and none once 70 % of the month's web budget is spent: past that, picks
 *   come from cached searches only, leaving the rest to searches people type.
 * - Ads already suggested, or already saved as offers, are never suggested
 *   again, so cached results keep giving new picks.
 * - Each ad is checked to still be online first (checkPostings, a plain page
 *   fetch, no Tavily), and only ads not known to be closed go to Claude.
 * - One call to the fast model rates the dozen remaining ads, told which
 *   recent picks the user applied to and which were not for them.
 *
 * Each pick takes an answer from the user (recordPickFeedback): « J'ai
 * postulé » adds it to the tracked applications, « Pas pour moi » and « Un
 * problème » hide it, and a closed, broken or dubious ad is hidden from
 * every user.
 */

/** The days are French days: the users are in France. */
const TIME_ZONE = 'Europe/Paris'
/** Searches a day's picks come from. */
const MAX_QUERIES = 2
/** Ads sent to Claude at most. */
const MAX_CANDIDATES = 12
/** Below this score, an ad is not suggested. */
const MIN_SCORE = 55
/** Share of the monthly web budget past which picks stop making new searches. */
const FRESH_SEARCH_BUDGET_RATIO = 0.7
/** Resume characters sent to Claude: plenty to judge a fit. */
const MAX_RESUME_CHARS = 12_000

/** `YYYY-MM-DD` in Paris. */
export function parisDay(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE }).format(now)
}

/**
 * A job title from an ad title: « Chargé de communication H/F - Globex |
 * Indeed » gives « Chargé de communication ». Null when nothing is left.
 */
export function jobTitleFrom(title: string): string | null {
  const cleaned = title
    .split(/\s+[-–—|·]\s+/)[0]!
    .replace(/\(?\b[HFhf]\s*\/\s*[HFhf]\b\)?/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return cleaned.length >= 3 ? cleaned.slice(0, 80) : null
}

/**
 * Up to MAX_QUERIES job titles to search for, most explicit first: the
 * target title of their built CVs, the titles read off their current resume
 * (`cvTitles`, see readCvSearchTerms), the offers they saved, the jobs
 * suggested by « Pistes », the names of their resume profiles. These are
 * short and common, which is also what lets users share cached searches.
 */
export async function pickQueries(userId: string, cvTitles: string[] = []): Promise<string[]> {
  const db = useDb()
  const [documents, offers, leads, profiles] = await Promise.all([
    db
      .select({ content: cvDocuments.content, design: cvDocuments.design })
      .from(cvDocuments)
      .where(and(eq(cvDocuments.userId, userId), isNull(cvDocuments.offerId)))
      .orderBy(desc(cvDocuments.updatedAt))
      .limit(3),
    db
      .select({ title: jobOffers.title })
      .from(jobOffers)
      .where(eq(jobOffers.userId, userId))
      .orderBy(desc(jobOffers.createdAt))
      .limit(5),
    db
      .select({ output: generations.output })
      .from(generations)
      .where(and(eq(generations.userId, userId), eq(generations.kind, 'search_leads')))
      .orderBy(desc(generations.createdAt))
      .limit(1),
    db
      .select({ name: resumeProfiles.name })
      .from(resumeProfiles)
      .where(and(eq(resumeProfiles.userId, userId), eq(resumeProfiles.isDefault, false)))
      .orderBy(asc(resumeProfiles.createdAt)),
  ])

  const candidates: string[] = []
  for (const document of documents) {
    try {
      candidates.push(upgradeCvDocument(document).content.header.title)
    } catch {
      /* an unreadable document is skipped */
    }
  }
  candidates.push(...cvTitles)
  for (const offer of offers) candidates.push(offer.title)
  const leadJobs = (leads[0]?.output as { jobs?: Array<{ title?: unknown }> } | undefined)?.jobs
  for (const job of leadJobs ?? []) if (typeof job.title === 'string') candidates.push(job.title)
  for (const profile of profiles) candidates.push(profile.name)

  const queries: string[] = []
  const keys = new Set<string>()
  for (const candidate of candidates) {
    const title = jobTitleFrom(candidate)
    const key = title && normalizeSearchText(title)
    if (!title || !key || keys.has(key)) continue
    keys.add(key)
    queries.push(title)
    if (queries.length === MAX_QUERIES) break
  }
  return queries
}

/**
 * The city to search in: the one the user typed in the job search (now, or
 * last time, for morning picks), else their built CV's, else their resume's.
 */
async function pickLocation(
  userId: string,
  typed: string | undefined,
  cvCity: string | null,
): Promise<string | undefined> {
  if (typed?.trim()) return typed.trim()
  const [user] = await useDb()
    .select({ location: users.dailyPicksLocation })
    .from(users)
    .where(eq(users.id, userId))
  if (user?.location?.trim()) return user.location.trim()
  const fromResume = cvCity?.trim() || undefined
  const [document] = await useDb()
    .select({ content: cvDocuments.content, design: cvDocuments.design })
    .from(cvDocuments)
    .where(and(eq(cvDocuments.userId, userId), isNull(cvDocuments.offerId)))
    .orderBy(desc(cvDocuments.updatedAt))
    .limit(1)
  if (!document) return fromResume
  try {
    return upgradeCvDocument(document).content.header.city.trim() || fromResume
  } catch {
    return fromResume
  }
}

/** The resume fields daily picks use. */
interface PickResume {
  id: string
  rawText: string
  searchTitles: string[] | null
  searchCity: string | null
}

/**
 * What to search for, read off the resume by the fast model. Read once per
 * resume version and saved on it: a version never changes. Returns no titles
 * (and does not retry until the next version) when the answer is unusable.
 */
export async function readCvSearchTerms(
  userId: string,
  resume: PickResume,
): Promise<{ titles: string[]; city: string | null }> {
  if (resume.searchTitles) return { titles: resume.searchTitles, city: resume.searchCity }

  const usageId = await reserveUsage(userId, 'anthropic', 'cv_search_terms')
  let output: CvSearchTermsOutput | null
  try {
    const model = claudeModelFor('cv_search_terms')
    const message = await useClaude().messages.parse({
      model,
      max_tokens: 500,
      ...lightThinking(model),
      output_config: { effort: 'low', format: zodOutputFormat(CvSearchTermsOutput) },
      system: cvSearchTermsPrompt(),
      messages: [{ role: 'user', content: wrapResume(resume.rawText.slice(0, MAX_RESUME_CHARS)) }],
    })
    await settleUsage(usageId, { status: 'done', usage: message.usage, model: message.model })
    output = message.parsed_output
  } catch (error) {
    await settleUsage(usageId, { status: 'failed' })
    throw createError({ statusCode: 502, message: describeClaudeError(error) })
  }

  const titles = (output?.searchTitles ?? [])
    .map((title) => jobTitleFrom(title))
    .filter((title): title is string => Boolean(title))
    .slice(0, 3)
  const city = output?.city.trim().slice(0, 100) || null
  await useDb()
    .update(resumes)
    .set({ searchTitles: titles, searchCity: city })
    .where(eq(resumes.id, resume.id))
  return { titles, city }
}

/** Days without a dashboard visit after which morning picks stop being prepared. */
export const MORNING_ACTIVE_DAYS = 7
/** Morning picks are prepared from this hour on, Paris time. */
export const MORNING_HOUR = 7

/**
 * Called on each dashboard visit: notes the visit (hourly precision, to
 * write rarely) and the city typed in the job search, both used by morning
 * picks.
 */
export async function noteDashboardVisit(userId: string, location: string | undefined) {
  const db = useDb()
  const [user] = await db
    .select({ seenAt: users.dailyPicksSeenAt, location: users.dailyPicksLocation })
    .from(users)
    .where(eq(users.id, userId))
  if (!user) return
  const patch: Partial<typeof users.$inferInsert> = {}
  if (!user.seenAt || Date.now() - user.seenAt.getTime() > 60 * 60 * 1000) {
    patch.dailyPicksSeenAt = new Date()
  }
  const typed = location?.trim()
  if (typed && typed !== user.location) patch.dailyPicksLocation = typed.slice(0, 100)
  if (Object.keys(patch).length) await db.update(users).set(patch).where(eq(users.id, userId))
}

/** The hour in Paris, 0 to 23. */
export function parisHour(now = new Date()): number {
  return Number(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: TIME_ZONE,
      hour: 'numeric',
      hourCycle: 'h23',
    }).format(now),
  )
}

/**
 * Prepares today's picks for every user who turned them on and opened the
 * dashboard in the last MORNING_ACTIVE_DAYS days, and has none looked for
 * today. One user after the other, with the same limits as a visit (one new
 * Tavily search at most, cached searches shared): people who stopped coming
 * cost nothing. A user's failure (quota, network) is logged and skipped; their
 * next visit tries again. Returns how many users were looked for.
 */
export async function prepareMorningPicks(now = new Date()): Promise<number> {
  const db = useDb()
  const day = parisDay(now)
  const since = new Date(now.getTime() - MORNING_ACTIVE_DAYS * 24 * 60 * 60 * 1000)
  const due = await db
    .select({ id: users.id })
    .from(users)
    .leftJoin(dailyPickRuns, and(eq(dailyPickRuns.userId, users.id), eq(dailyPickRuns.day, day)))
    .where(
      and(
        eq(users.dailyPicksEnabled, true),
        gte(users.dailyPicksSeenAt, since),
        isNull(dailyPickRuns.id),
      ),
    )
    .orderBy(asc(users.createdAt))

  let prepared = 0
  for (const user of due) {
    try {
      await getDailyPicks(user.id)
      prepared += 1
    } catch (error) {
      console.error(`[daily-picks] morning picks failed for ${user.id}`, error)
    }
  }
  if (due.length) console.info(`[daily-picks] morning picks: ${prepared}/${due.length} users`)
  return prepared
}

function toPick(row: typeof dailyPicks.$inferSelect): DailyPick {
  return {
    id: row.id,
    title: row.title,
    url: row.url,
    source: row.source,
    snippet: row.snippet,
    publishedDate: row.publishedDate,
    score: row.score,
    reason: row.reason,
  }
}

async function todaysPicks(userId: string, day: string): Promise<DailyPick[]> {
  const rows = await useDb()
    .select()
    .from(dailyPicks)
    .where(and(eq(dailyPicks.userId, userId), eq(dailyPicks.day, day), isNull(dailyPicks.feedback)))
    .orderBy(desc(dailyPicks.score))
  return rows.map(toPick)
}

/** Recent picks the user applied to, or said were not for them. */
type PastFeedback = { applied: string[]; notInterested: string[] }

/** How many past answers are shown to Claude. */
const FEEDBACK_SHOWN = 10

async function pastFeedback(userId: string): Promise<PastFeedback> {
  const rows = await useDb()
    .select({ title: dailyPicks.title, feedback: dailyPicks.feedback })
    .from(dailyPicks)
    .where(
      and(
        eq(dailyPicks.userId, userId),
        inArray(dailyPicks.feedback, ['applied', 'not_interested']),
      ),
    )
    .orderBy(desc(dailyPicks.feedbackAt))
    .limit(FEEDBACK_SHOWN * 2)
  const titles = (feedback: string) =>
    rows
      .filter((row) => row.feedback === feedback)
      .slice(0, FEEDBACK_SHOWN)
      .map((row) => row.title)
  return { applied: titles('applied'), notInterested: titles('not_interested') }
}

/** Asks the fast model to rate the ads; returns the ratings worth suggesting. */
async function rateAds(
  userId: string,
  resume: string,
  ads: JobSearchResult[],
  feedback: PastFeedback,
): Promise<DailyPicksOutput['ratings']> {
  const usageId = await reserveUsage(userId, 'anthropic', 'daily_picks')
  let output: DailyPicksOutput | null
  try {
    const model = claudeModelFor('daily_picks')
    const message = await useClaude().messages.parse({
      model,
      max_tokens: 2000,
      ...lightThinking(model),
      output_config: { effort: 'low', format: zodOutputFormat(DailyPicksOutput) },
      system: dailyPicksPrompt(),
      messages: [
        {
          role: 'user',
          content: [
            wrapResume(resume.slice(0, MAX_RESUME_CHARS)),
            wrapFeedback(feedback),
            wrapAds(ads),
          ]
            .filter(Boolean)
            .join('\n\n'),
        },
      ],
    })
    await settleUsage(usageId, { status: 'done', usage: message.usage, model: message.model })
    output = message.parsed_output
  } catch (error) {
    await settleUsage(usageId, { status: 'failed' })
    throw createError({ statusCode: 502, message: describeClaudeError(error) })
  }
  return (output?.ratings ?? []).filter(
    (rating) => Number.isInteger(rating.index) && rating.index >= 0 && rating.index < ads.length,
  )
}

/**
 * Looks for new picks and saves them under `day`. `firstLook` is false for
 * « D'autres offres »: those only reuse cached searches.
 */
async function findPicks(
  userId: string,
  day: string,
  resume: string,
  queries: string[],
  location: string | undefined,
  firstLook: boolean,
): Promise<void> {
  const db = useDb()
  let freshSearches =
    firstLook && (await monthlySpendRatio('tavily')) < FRESH_SEARCH_BUDGET_RATIO ? 1 : 0

  const results: JobSearchResult[] = []
  for (const query of queries) {
    const search = await searchJobsCached(userId, query, location, {
      maxAgeHours: SEARCH_CACHE_HOURS.picks,
      allowFetch: freshSearches > 0,
    })
    if (search && !search.cached) freshSearches -= 1
    results.push(...(search?.results ?? []))
  }

  // Never the same ad twice: not one suggested before, not one already saved.
  const [suggested, saved] = await Promise.all([
    db.select({ url: dailyPicks.url }).from(dailyPicks).where(eq(dailyPicks.userId, userId)),
    db.select({ url: jobOffers.url }).from(jobOffers).where(eq(jobOffers.userId, userId)),
  ])
  const seen = new Set([...suggested, ...saved].map((row) => row.url).filter(Boolean))
  const candidates: JobSearchResult[] = []
  for (const result of results) {
    if (seen.has(result.url) || !isJobBoardUrl(result.url)) continue
    seen.add(result.url)
    candidates.push(result)
    if (candidates.length === MAX_CANDIDATES) break
  }
  if (!candidates.length) return

  const checks = await checkPostings(candidates)
  const live = candidates.filter((ad) => checks.get(ad.url)?.open !== false)
  if (!live.length) return

  const ratings = await rateAds(userId, resume, live, await pastFeedback(userId))
  const best = ratings
    .filter((rating) => rating.score >= MIN_SCORE)
    .sort((a, b) => b.score - a.score)
    .slice(0, LIMITS.dailyPicksPerDay)
  if (!best.length) return
  await db
    .insert(dailyPicks)
    .values(
      best.map((rating) => {
        const ad = live[rating.index]!
        return {
          userId,
          day,
          url: ad.url,
          title: ad.title,
          source: ad.source,
          snippet: ad.snippet,
          publishedDate: ad.publishedDate,
          score: rating.score,
          reason: rating.reason.trim(),
        }
      }),
    )
    .onConflictDoNothing()
}

/**
 * Today's picks of the user, looking for them first when that was not done
 * yet today (or when `more` asks for other ones).
 */
export async function getDailyPicks(
  userId: string,
  options: { location?: string; more?: boolean } = {},
): Promise<DailyPicksResponse> {
  const db = useDb()
  const empty = { picks: [], queries: [], canRefresh: false }
  const [user] = await db
    .select({ enabled: users.dailyPicksEnabled })
    .from(users)
    .where(eq(users.id, userId))
  if (!user?.enabled) return { enabled: false, state: 'off', ...empty }
  if (!isWebSearchEnabled()) return { enabled: true, state: 'unavailable', ...empty }

  const day = parisDay()
  const findRun = async () =>
    (
      await db
        .select()
        .from(dailyPickRuns)
        .where(and(eq(dailyPickRuns.userId, userId), eq(dailyPickRuns.day, day)))
    )[0]
  const answer = async (): Promise<DailyPicksResponse> => {
    const run = await findRun()
    return {
      enabled: true,
      state: 'ready',
      picks: await todaysPicks(userId, day),
      queries: run?.queries ?? [],
      canRefresh: (run?.runs ?? 0) < LIMITS.dailyPickRunsPerDay,
    }
  }

  const existing = await findRun()
  if (existing && !options.more) return answer()
  if (existing && existing.runs >= LIMITS.dailyPickRunsPerDay) {
    throw createError({
      statusCode: 429,
      message: "C'est tout pour aujourd'hui. De nouvelles offres demain.",
    })
  }

  let resume: PickResume
  try {
    resume = await getResumeForGeneration(userId)
  } catch {
    return { enabled: true, state: 'no_resume', ...empty }
  }
  const cvTerms = await readCvSearchTerms(userId, resume)
  const queries = await pickQueries(userId, cvTerms.titles)
  if (!queries.length) return { enabled: true, state: 'no_query', ...empty }

  // Claim the look: the run row is the lock. A request that loses the race
  // (two tabs, a double click) just reads what the winner found.
  const firstLook = !existing
  const [claimed] = firstLook
    ? await db
        .insert(dailyPickRuns)
        .values({ userId, day, queries })
        .onConflictDoNothing()
        .returning({ id: dailyPickRuns.id })
    : await db
        .update(dailyPickRuns)
        .set({ runs: sql`${dailyPickRuns.runs} + 1`, queries })
        .where(
          and(
            eq(dailyPickRuns.id, existing.id),
            sql`${dailyPickRuns.runs} < ${LIMITS.dailyPickRunsPerDay}`,
          ),
        )
        .returning({ id: dailyPickRuns.id })
  if (!claimed) return answer()

  try {
    const location = await pickLocation(userId, options.location, cvTerms.city)
    await findPicks(userId, day, resume.rawText, queries, location, firstLook)
  } catch (error) {
    // Give the look back, so a later visit can try again.
    if (firstLook) await db.delete(dailyPickRuns).where(eq(dailyPickRuns.id, claimed.id))
    else
      await db
        .update(dailyPickRuns)
        .set({ runs: sql`${dailyPickRuns.runs} - 1` })
        .where(eq(dailyPickRuns.id, claimed.id))
    throw error
  }
  return answer()
}

/** Problems that make an ad unfit for anyone: it is then hidden from every user. */
const SHARED_PROBLEMS = new Set<DailyPickProblem>(['closed', 'broken_link', 'suspicious'])

/**
 * Saves what the user said about a pick. « J'ai postulé » files the ad as an
 * offer (or reuses the one saved with the same link) with an application
 * marked as sent, so it shows in the tracked applications.
 */
export async function recordPickFeedback(
  userId: string,
  pickId: string,
  body: DailyPickFeedbackBody,
): Promise<DailyPickFeedbackResponse> {
  const db = useDb()
  return db.transaction(async (tx) => {
    const [pick] = await tx
      .select()
      .from(dailyPicks)
      .where(and(eq(dailyPicks.id, pickId), eq(dailyPicks.userId, userId)))
    if (!pick) throw createError({ statusCode: 404, message: 'Offre introuvable.' })

    let offerId: string | null = null
    let applicationId: string | null = null
    if (body.feedback === 'applied') {
      const [saved] = await tx
        .select({ id: jobOffers.id })
        .from(jobOffers)
        .where(and(eq(jobOffers.userId, userId), eq(jobOffers.url, pick.url)))
      offerId =
        saved?.id ??
        (
          await tx
            .insert(jobOffers)
            .values({
              userId,
              title: pick.title.slice(0, 200),
              rawText: [pick.snippet, pick.url].filter(Boolean).join('\n\n'),
              url: pick.url,
            })
            .returning({ id: jobOffers.id })
        )[0]!.id
      const now = new Date().toISOString()
      const [existing] = await tx
        .select({ id: applications.id })
        .from(applications)
        .where(eq(applications.jobOfferId, offerId))
      applicationId =
        existing?.id ??
        (
          await tx
            .insert(applications)
            .values({
              userId,
              jobOfferId: offerId,
              status: 'sent',
              statusHistory: [{ status: 'sent', at: now }],
            })
            .returning({ id: applications.id })
        )[0]!.id
    }

    await tx
      .update(dailyPicks)
      .set({
        feedback: body.feedback,
        problem: body.feedback === 'problem' ? body.problem : null,
        feedbackAt: new Date(),
        offerId,
      })
      .where(eq(dailyPicks.id, pick.id))

    if (body.feedback === 'problem' && body.problem && SHARED_PROBLEMS.has(body.problem)) {
      const reason = `reported_${body.problem}`
      await tx
        .insert(jobPostingChecks)
        .values({ url: pick.url, open: false, reason, checkedAt: new Date() })
        .onConflictDoUpdate({
          target: jobPostingChecks.url,
          set: { open: false, reason, checkedAt: new Date() },
        })
    }
    return { ok: true as const, offerId, applicationId }
  })
}
