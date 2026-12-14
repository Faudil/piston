import { DailyPickFeedbackBody, IdParam, type DailyPickFeedbackResponse } from '@piston/shared'

/**
 * What the user says about a pick: « J'ai postulé » (added to the tracked
 * applications as sent), « Pas pour moi », or « Un problème avec l'offre ».
 * The pick is no longer shown either way.
 */
export default defineEventHandler(async (event): Promise<DailyPickFeedbackResponse> => {
  const user = await requireUser(event)
  const { id } = await getValidatedRouterParams(event, zodValidator(IdParam))
  const body = await readValidatedBody(event, zodValidator(DailyPickFeedbackBody))
  return recordPickFeedback(user.id, id, body)
})
