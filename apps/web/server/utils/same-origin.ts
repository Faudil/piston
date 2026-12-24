import type { H3Event } from 'h3'

/**
 * Whether a browser says this request comes from another origin. Sec-Fetch-Site
 * is preferred: it is right whatever Host header a reverse proxy forwards.
 * Browsers leave it out over plain HTTP, where Origin is compared with the host.
 */
export function isCrossSiteRequest(event: H3Event): boolean {
  const site = getRequestHeader(event, 'sec-fetch-site')
  if (site) return site !== 'same-origin' && site !== 'none'

  const origin = getRequestHeader(event, 'origin')
  if (!origin) return false
  const host = getRequestHost(event, { xForwardedHost: Boolean(useRuntimeConfig().trustProxy) })
  return !URL.canParse(origin) || new URL(origin).host !== host
}
