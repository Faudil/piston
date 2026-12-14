import { inArray, jobPostingChecks } from '@piston/db'

/**
 * Is a job ad found on a board still online? Checked without Tavily: one
 * plain GET of the ad page, no redirect followed, a few seconds at most. The
 * answer is shared by every user and kept for CHECK_HOURS.
 *
 * - 404 or 410: closed.
 * - A redirect to the site root or to a parent page (the company page, the
 *   listing): closed. Job boards send expired ads there.
 * - A page that says the ad expired or was filled: closed.
 * - Any other page: open.
 * - Blocked, rate-limited, server error, timeout: unknown (`null`). Some
 *   boards turn away every bot; their ads are not ruled out for it.
 *
 * Only URLs on the known job boards are fetched (see isJobBoardUrl), and
 * redirects are never followed, so this cannot be pointed at another host.
 */

/** A check is reused for this long. */
export const CHECK_HOURS = 12
/** Ads published longer ago than this are taken as closed without a check. */
export const MAX_AD_AGE_DAYS = 45
const TIMEOUT_MS = 6_000
/** Only the start of the page is read: the « expired » banner sits at the top. */
const MAX_BODY_CHARS = 200_000

/** Wording job boards use on an expired ad (French and English). */
const CLOSED_PATTERNS = [
  /n['’]est plus (disponible|en ligne|active|accessible)/i,
  /offre (a )?expir[ée]/i,
  /annonce (a )?expir[ée]/i,
  /offre (est |a été )?(clôturée|pourvue|désactivée)/i,
  /annonce (est |a été )?(clôturée|pourvue|désactivée|supprimée|retirée)/i,
  /a déjà été pourvu/i,
  /ne recrute plus pour ce poste/i,
  /this job (has )?expired/i,
  /no longer (available|accepting applications)/i,
]

export interface PostingCheck {
  open: boolean | null
  reason: string | null
}

const unknown: PostingCheck = { open: null, reason: null }

/** Whether a page's text says the ad is closed. */
export function looksClosed(html: string): boolean {
  const text = html.slice(0, MAX_BODY_CHARS)
  return CLOSED_PATTERNS.some((pattern) => pattern.test(text))
}

/** True for a redirect to the site root or to a parent of the ad's page. */
function isRedirectAway(from: URL, location: string): boolean {
  let to: URL
  try {
    to = new URL(location, from)
  } catch {
    return false
  }
  const trim = (path: string) => path.replace(/\/+$/, '') || '/'
  const target = trim(to.pathname)
  const source = trim(from.pathname)
  if (target === source) return false // http -> https, a tracking parameter...
  return target === '/' || source.startsWith(`${target}/`)
}

/** One live check of one ad page. Never throws. */
export async function fetchPostingCheck(url: string): Promise<PostingCheck> {
  if (!isJobBoardUrl(url)) return unknown
  const ad = new URL(url)
  let response: Response
  try {
    response = await fetch(ad, {
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: {
        accept: 'text/html',
        'accept-language': 'fr-FR,fr;q=0.9',
        'user-agent': 'Mozilla/5.0 (compatible; Piston/1.0; job ad availability check)',
      },
    })
  } catch {
    return unknown
  }
  if (response.status === 404 || response.status === 410) return { open: false, reason: 'gone' }
  if (response.status >= 300 && response.status < 400) {
    const location = response.headers.get('location')
    return location && isRedirectAway(ad, location)
      ? { open: false, reason: 'redirected' }
      : unknown
  }
  if (!response.ok) return unknown
  const html = await response.text().catch(() => '')
  if (looksClosed(html)) return { open: false, reason: 'expired_text' }
  return { open: true, reason: null }
}

/** True when the job board's publication date is older than MAX_AD_AGE_DAYS. */
export function isTooOld(publishedDate: string | null, now = new Date()): boolean {
  if (!publishedDate) return false
  const time = new Date(publishedDate).getTime()
  if (Number.isNaN(time)) return false
  return now.getTime() - time > MAX_AD_AGE_DAYS * 24 * 60 * 60 * 1000
}

/**
 * Checks a few ads at once (in parallel) and returns, by URL, whether each is
 * still open. Recent shared checks are reused; new ones are saved.
 */
export async function checkPostings(
  ads: Array<{ url: string; publishedDate: string | null }>,
): Promise<Map<string, PostingCheck>> {
  const result = new Map<string, PostingCheck>()
  if (!ads.length) return result
  const db = useDb()
  const urls = ads.map((ad) => ad.url)
  const known = await db.select().from(jobPostingChecks).where(inArray(jobPostingChecks.url, urls))
  const maxAge = CHECK_HOURS * 60 * 60 * 1000
  for (const row of known) {
    // A closed ad stays closed: no need to look again.
    if (row.open === false || Date.now() - row.checkedAt.getTime() < maxAge) {
      result.set(row.url, { open: row.open, reason: row.reason })
    }
  }

  const toCheck = ads.filter((ad) => !result.has(ad.url))
  const checks = await Promise.all(
    toCheck.map(async (ad): Promise<[string, PostingCheck]> => {
      if (isTooOld(ad.publishedDate)) return [ad.url, { open: false, reason: 'too_old' }]
      // End-to-end tests (see fake-ai.ts): never reach the real job boards.
      if (isFakeAi()) return [ad.url, { open: true, reason: null }]
      return [ad.url, await fetchPostingCheck(ad.url)]
    }),
  )
  const checkedAt = new Date()
  for (const [url, check] of checks) {
    result.set(url, check)
    await db
      .insert(jobPostingChecks)
      .values({ url, open: check.open, reason: check.reason, checkedAt })
      .onConflictDoUpdate({
        target: jobPostingChecks.url,
        set: { open: check.open, reason: check.reason, checkedAt },
      })
  }
  return result
}
