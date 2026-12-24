/**
 * Refuses API calls that change something when another site sends them. The
 * session cookie is SameSite=Lax, which already stops most of these; this also
 * covers sibling subdomains. Requests without these headers (curl, scripts)
 * carry no browser session to abuse and pass.
 */
export default defineEventHandler((event) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(event.method)) return
  if (!getRequestURL(event).pathname.startsWith('/api/')) return
  if (isCrossSiteRequest(event)) {
    throw createError({ statusCode: 403, message: 'Requête refusée : elle vient d’un autre site.' })
  }
})
