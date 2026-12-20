import { eq, users } from '@piston/db'
import { DailyPicksSettingsBody } from '@piston/shared'

/** Turns daily picks on or off. Off by default: nothing is searched until the user opts in. */
export default defineEventHandler(async (event) => {
  const user = await requireUser(event)
  const { enabled } = await readValidatedBody(event, zodValidator(DailyPicksSettingsBody))
  await useDb().update(users).set({ dailyPicksEnabled: enabled }).where(eq(users.id, user.id))
  return { enabled }
})
