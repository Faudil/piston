import { JobSearchBody, type JobSearchResponse } from '@piston/shared'

/**
 * Searches live job offers on French job boards through Tavily. The same
 * search made in the last few hours, by anyone, is answered from the shared
 * cache without a Tavily call.
 */
export default defineEventHandler(async (event): Promise<JobSearchResponse> => {
  const user = await requireUser(event)
  const body = await readValidatedBody(event, zodValidator(JobSearchBody))
  if (!isWebSearchEnabled()) {
    throw createError({
      statusCode: 503,
      message: "La recherche web n'est pas configurée sur ce serveur.",
    })
  }
  const search = await searchJobsCached(user.id, body.query, body.location || undefined, {
    maxAgeHours: SEARCH_CACHE_HOURS.manual,
  })
  return { results: search!.results }
})
