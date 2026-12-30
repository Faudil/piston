/**
 * Prepares daily picks each morning, so they are waiting on the dashboard
 * (see prepareMorningPicks). A timer checks every 15 minutes; the first check
 * at or after MORNING_HOUR (Paris) on a new day runs it once. A restart later
 * in the day runs it again, which is harmless: users who already have today's
 * picks are skipped.
 *
 * Off in development, in the end-to-end tests and without a Tavily key.
 */
const CHECK_EVERY_MS = 15 * 60 * 1000

export default defineNitroPlugin(() => {
  if (import.meta.dev || isFakeAi() || !isWebSearchEnabled()) return

  let lastDay: string | null = null
  let running = false
  const tick = async () => {
    const now = new Date()
    const day = parisDay(now)
    if (running || day === lastDay || parisHour(now) < MORNING_HOUR) return
    running = true
    lastDay = day
    try {
      await prepareMorningPicks(now)
    } catch (error) {
      console.error('[daily-picks] morning run failed', error)
    } finally {
      running = false
    }
  }
  const timer = setInterval(() => void tick(), CHECK_EVERY_MS)
  timer.unref?.()
  // Not right at startup: migrations run first (plugins/migrate.ts).
  setTimeout(() => void tick(), 60_000).unref?.()
})
