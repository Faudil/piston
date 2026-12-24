import { randomBytes } from 'node:crypto'
import { and, cvDocuments, cvShareLinks, desc, eq, sql, type CvShareLinkRow } from '@piston/db'
import type { CvShareLink } from '@piston/shared'

/**
 * Share links: a read-only, revocable, unguessable URL to the PDF of a CV
 * document, for people without an account (a recruiter, a friend). The
 * trade-offs are in docs/DECISIONS.md.
 */

/** 32 random bytes (256 bits), base64url: 43 URL-safe characters. */
export function generateShareToken(): string {
  return randomBytes(32).toString('base64url')
}

/** Anything that cannot be a token we issued is rejected before the database. */
const TOKEN_FORMAT = /^[A-Za-z0-9_-]{32,64}$/

const DAY_MS = 24 * 60 * 60 * 1000

function toShareLink(row: CvShareLinkRow): CvShareLink {
  return {
    id: row.id,
    token: row.token,
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt?.toISOString() ?? null,
    revokedAt: row.revokedAt?.toISOString() ?? null,
    viewCount: row.viewCount,
  }
}

/** Creates a link for one of the user's documents (404 for anyone else's). */
export async function createShareLink(
  userId: string,
  documentId: string,
  expiresInDays: 7 | 30 | null,
): Promise<CvShareLink> {
  await getUserCvDocument(userId, documentId)
  const [row] = await useDb()
    .insert(cvShareLinks)
    .values({
      documentId,
      userId,
      token: generateShareToken(),
      expiresAt: expiresInDays ? new Date(Date.now() + expiresInDays * DAY_MS) : null,
    })
    .returning()
  return toShareLink(row!)
}

/** The document's links, newest first (revoked ones included, so the owner sees what happened). */
export async function listShareLinks(userId: string, documentId: string): Promise<CvShareLink[]> {
  await getUserCvDocument(userId, documentId)
  const rows = await useDb()
    .select()
    .from(cvShareLinks)
    .where(and(eq(cvShareLinks.documentId, documentId), eq(cvShareLinks.userId, userId)))
    .orderBy(desc(cvShareLinks.createdAt))
  return rows.map(toShareLink)
}

/** Revokes a link of the user's document. Idempotent; the row stays, with its views. */
export async function revokeShareLink(userId: string, documentId: string, linkId: string) {
  const [row] = await useDb()
    .update(cvShareLinks)
    .set({ revokedAt: sql`coalesce(${cvShareLinks.revokedAt}, now())` })
    .where(
      and(
        eq(cvShareLinks.id, linkId),
        eq(cvShareLinks.documentId, documentId),
        eq(cvShareLinks.userId, userId),
      ),
    )
    .returning()
  if (!row) throw createError({ statusCode: 404, message: 'Lien introuvable.' })
  return toShareLink(row)
}

/**
 * The live link behind a public token and its document: 404 for an unknown
 * token, 410 for a revoked or expired one (French messages, shown by the page).
 */
export async function resolveShareLink(token: string) {
  const unknown = createError({ statusCode: 404, message: "Ce lien de partage n'existe pas." })
  if (!TOKEN_FORMAT.test(token)) throw unknown
  const [row] = await useDb()
    .select({ link: cvShareLinks, document: cvDocuments })
    .from(cvShareLinks)
    .innerJoin(cvDocuments, eq(cvDocuments.id, cvShareLinks.documentId))
    .where(eq(cvShareLinks.token, token))
  if (!row) throw unknown
  if (row.link.revokedAt) {
    throw createError({ statusCode: 410, message: 'Ce lien de partage a été désactivé.' })
  }
  if (row.link.expiresAt && row.link.expiresAt.getTime() <= Date.now()) {
    throw createError({ statusCode: 410, message: 'Ce lien de partage a expiré.' })
  }
  return { link: row.link, document: readCvRow(row.document) }
}

/** Counts one view of a link. */
export async function recordShareView(linkId: string) {
  await useDb()
    .update(cvShareLinks)
    .set({ viewCount: sql`${cvShareLinks.viewCount} + 1` })
    .where(eq(cvShareLinks.id, linkId))
}

/** Rendered PDFs kept in memory, the most recently used last. */
const MAX_CACHED_PDFS = 20
const pdfCache = new Map<string, Promise<Uint8Array>>()

/**
 * The PDF of a shared document, rendered once per version: repeated views of
 * a link cost no CPU. The key holds the photo as stored, because deleting it
 * does not touch the document. Concurrent first views share one render.
 */
export async function sharedCvPdf(
  userId: string,
  document: Awaited<ReturnType<typeof resolveShareLink>>['document'],
): Promise<Uint8Array> {
  const assets = await loadCvRenderAssets(userId, document.id, document.content)
  const photo = Object.keys(assets.images ?? {}).join()
  const key = `${document.id}:${document.updatedAt.getTime()}:${photo}`
  const pdf = pdfCache.get(key) ?? renderCvPdf(document, assets)
  // Re-inserted, so the first key is always the least recently used.
  pdfCache.delete(key)
  pdfCache.set(key, pdf)
  if (pdfCache.size > MAX_CACHED_PDFS) pdfCache.delete(pdfCache.keys().next().value!)
  pdf.catch(() => pdfCache.delete(key))
  return pdf
}

/** Public PDF requests allowed per link, client address and minute. */
const VIEWS_PER_MINUTE = 20
const WINDOW_MS = 60_000
const recentViews = new Map<string, number[]>()

/**
 * Caps how often one client can fetch one link's PDF. Counted per address, so
 * someone hammering a link does not lock out its real recipient. In memory and
 * per process (unlike the DB-backed throttle.ts): it protects the server, not
 * an account, so losing the counters on restart is fine.
 */
export function consumeShareView(token: string, ip: string, now = Date.now()) {
  const key = `${token}:${ip}`
  const recent = (recentViews.get(key) ?? []).filter((time) => now - time < WINDOW_MS)
  if (recent.length >= VIEWS_PER_MINUTE) {
    recentViews.set(key, recent)
    throw createError({
      statusCode: 429,
      message: 'Trop de consultations de ce lien. Réessaie dans une minute.',
    })
  }
  recent.push(now)
  recentViews.set(key, recent)
  // Keep the map small: forget clients that have been quiet for a window.
  if (recentViews.size > 500) {
    for (const [other, times] of recentViews) {
      if (times.every((time) => now - time >= WINDOW_MS)) recentViews.delete(other)
    }
  }
}

/** Forgets every counter and cached PDF. Used by tests. */
export function resetShareViews() {
  recentViews.clear()
  pdfCache.clear()
}
