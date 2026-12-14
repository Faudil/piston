import { DailyPicksQuery, type DailyPicksResponse } from '@piston/shared'

/** « D'autres offres »: looks again among cached searches, a few times a day at most. */
export default defineEventHandler(async (event): Promise<DailyPicksResponse> => {
  const user = await requireUser(event)
  const { location } = await getValidatedQuery(event, zodValidator(DailyPicksQuery))
  return getDailyPicks(user.id, { location, more: true })
})
