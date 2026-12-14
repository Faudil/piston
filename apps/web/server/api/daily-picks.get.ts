import { DailyPicksQuery, type DailyPicksResponse } from '@piston/shared'

/**
 * Today's job picks. When the user turned them on and none were looked for
 * today, they are looked for now (see server/utils/daily-picks.ts).
 */
export default defineEventHandler(async (event): Promise<DailyPicksResponse> => {
  const user = await requireUser(event)
  const { location } = await getValidatedQuery(event, zodValidator(DailyPicksQuery))
  return getDailyPicks(user.id, { location })
})
