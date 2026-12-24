import type { H3Event } from 'h3'
import { and, authAttempts, count, eq, gte, lt, sql } from '@piston/db'

/** Sliding window shared by every rule below. */
const WINDOW_MS = 15 * 60 * 1000

/** What is counted, and how many events one key may produce per window. */
export const THROTTLE = {
  /** Failed logins for one e-mail address, whoever they come from. */
  loginEmail: { name: 'login-email', limit: 10 },
  /** Failed logins from one IP address, whatever the e-mail. */
  loginIp: { name: 'login-ip', limit: 30 },
  /** Failed sign-ups (unusable invitation link) from one IP address. */
  registerIp: { name: 'register-ip', limit: 10 },
  /** Invitation link checks from one IP address (every call counts: a guessing oracle). */
  inviteCheckIp: { name: 'invite-check-ip', limit: 60 },
  /** Access requests sent from one IP address (every call counts). */
  accessRequestIp: { name: 'access-request-ip', limit: 5 },
} as const

export type ThrottleRule = (typeof THROTTLE)[keyof typeof THROTTLE]

/**
 * The client's IP address. Behind a reverse proxy the socket address is the
 * proxy's, so with TRUST_PROXY=true the address is read from X-Forwarded-For.
 * The LAST entry is the one our own proxy appended; earlier entries are
 * written by the client and can be anything. This assumes exactly one trusted
 * proxy hop (nginx-proxy). Never enable TRUST_PROXY when the app is reachable
 * without that proxy: anyone could then pick their own IP.
 */
export function clientIp(event: H3Event): string {
  if (useRuntimeConfig().trustProxy) {
    const forwarded = getRequestHeader(event, 'x-forwarded-for')?.split(',').pop()?.trim()
    if (forwarded) return forwarded
  }
  return getRequestIP(event) ?? 'unknown'
}

/** Key of one counter: rule name and what is counted (an IP, an e-mail). */
function throttleBucket(rule: ThrottleRule, key: string) {
  return `${rule.name}:${key}`
}

/** Advisory-lock namespace of the counters (the ledger's locks use the one-key form). */
const THROTTLE_LOCK = 4_217_004

/**
 * Counts one event against the rule and returns its id, or throws a French 429
 * when `key` already used up its allowance in the window. The check and the
 * insert run under an advisory lock per counter, so a burst of parallel
 * requests cannot all pass the check. When only failures should count, call
 * this first and `releaseAttempt` once the request turns out fine.
 */
export async function takeAttempt(rule: ThrottleRule, key: string): Promise<string> {
  const bucket = throttleBucket(rule, key)
  const db = useDb()
  const id = await db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(${THROTTLE_LOCK}::int, hashtext(${bucket}::text))`,
    )
    const [row] = await tx
      .select({ total: count() })
      .from(authAttempts)
      .where(
        and(
          eq(authAttempts.bucket, bucket),
          gte(authAttempts.createdAt, new Date(Date.now() - WINDOW_MS)),
        ),
      )
    if ((row?.total ?? 0) >= rule.limit) {
      throw createError({
        statusCode: 429,
        message: 'Trop de tentatives, réessaie dans quelques minutes.',
      })
    }
    const [attempt] = await tx
      .insert(authAttempts)
      .values({ bucket })
      .returning({ id: authAttempts.id })
    return attempt!.id
  })
  // Housekeeping: one call in fifty also deletes events older than a day.
  if (Math.random() < 0.02) {
    await db.delete(authAttempts).where(lt(authAttempts.createdAt, new Date(Date.now() - 864e5)))
  }
  return id
}

/** Uncounts an event taken with `takeAttempt`. */
export async function releaseAttempt(id: string) {
  await useDb().delete(authAttempts).where(eq(authAttempts.id, id))
}

/** Forgets the events of a key (a successful login resets that e-mail's counter). */
export async function clearAttempts(rule: ThrottleRule, key: string) {
  await useDb()
    .delete(authAttempts)
    .where(eq(authAttempts.bucket, throttleBucket(rule, key)))
}

/**
 * Counts one invitation link check from this client, or throws a 429.
 * Called for the API route and for the /invite/ page, which checks the link
 * itself during server rendering through an internal request whose client
 * address is unknown: such internal calls are skipped, the page request that
 * triggered them was already counted.
 */
export async function throttleInviteCheck(event: H3Event) {
  const ip = clientIp(event)
  if (ip === 'unknown') return
  await takeAttempt(THROTTLE.inviteCheckIp, ip)
}
