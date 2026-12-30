import { DailyPicksQuery, type DailyPicksResponse } from '@piston/shared'

/**
 * Today's job picks, usually prepared in the morning. When the user turned
 * them on and none were looked for today yet, they are looked for now (see
 * server/utils/daily-picks.ts). Also notes the visit, for morning picks.
 */
export default defineEventHandler(async (event): Promise<DailyPicksResponse> => {
  const user = await requireUser(event)
  const { location } = await getValidatedQuery(event, zodValidator(DailyPicksQuery))
  await noteDashboardVisit(user.id, location)
  return getDailyPicks(user.id, { location })
})
