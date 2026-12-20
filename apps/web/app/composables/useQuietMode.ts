/**
 * Quiet mode: hides scores, counters and quota meters, and leaves only the
 * day's plan. A preference of this browser, kept in a cookie so the server
 * renders the right version at once (no flash of numbers).
 */
export function useQuietMode() {
  const quiet = useCookie<boolean>('piston-quiet', {
    default: () => false,
    maxAge: 60 * 60 * 24 * 365,
    sameSite: 'lax',
  })
  return { quiet }
}
