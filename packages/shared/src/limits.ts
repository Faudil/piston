/** Input size limits enforced on every route that accepts user text or files. */
export const LIMITS = {
  /** What an admin can set as a member's Claude quota over 24 hours, in USD. */
  aiDailyBudgetUsd: { min: 0.1, max: 100 },
  /** Maximum length of a resume or job offer, in characters. */
  maxTextLength: 20_000,
  /** Maximum size of an imported PDF, in bytes (5 MB). */
  maxPdfBytes: 5 * 1024 * 1024,
  /**
   * Largest request body the server reads, whatever the route (6 MB: the
   * biggest upload, plus its multipart framing). See apps/web/nitro-bun-entry.ts.
   */
  maxRequestBytes: 6 * 1024 * 1024,
  /** Invitation links expire after this many days. */
  inviteValidityDays: 7,
  /** Invitation links one user may create per rolling 7 days. */
  invitesPerUserPerWeek: 5,
  /** Tavily calls (searches and page imports) per user per rolling 24 hours. */
  webCallsPerUserPerDay: 50,
  /** Job ads suggested per day when daily picks are on. */
  dailyPicksPerDay: 3,
  /** Times a day the picks can be looked for (the first visit, then « D'autres offres »). */
  dailyPickRunsPerDay: 3,
  /** Pending access requests kept at once: past this, /demande refuses new ones (spam guard). */
  maxPendingAccessRequests: 30,
} as const
