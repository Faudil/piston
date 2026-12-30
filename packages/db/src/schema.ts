import { sql } from 'drizzle-orm'
import {
  boolean,
  customType,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'
import {
  accessRequestStatuses,
  apiProviders,
  usageStatuses,
  applicationStatuses,
  generationKinds,
  type ApplicationOutcome,
  type CvAssetMimeType,
  type CvContent,
  type CvDesign,
  type CvRevisionSource,
  type CvTemplateId,
  type DailyPickFeedback,
  type DailyPickProblem,
  type GenerationInputRefs,
  type GenerationOutputs,
  type JobSearchResult,
  type StatusChange,
} from '@piston/shared'

/**
 * PostgreSQL `bytea`, which Drizzle has no built-in column for. Reads return a
 * Buffer (postgres.js) or a plain Uint8Array (PGlite in tests): both are
 * Uint8Array, which is the type exposed. Used to keep the imported CV PDF.
 */
const bytea = customType<{ data: Uint8Array; driverData: Uint8Array }>({
  dataType: () => 'bytea',
})

/** Columns shared by every table: a UUID primary key and two timestamps. */
const base = {
  id: uuid('id').primaryKey().defaultRandom(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
}

export const generationKind = pgEnum('generation_kind', generationKinds)
export const applicationStatus = pgEnum('application_status', applicationStatuses)
export const apiProvider = pgEnum('api_provider', apiProviders)
export const usageStatus = pgEnum('usage_status', usageStatuses)
export const accessRequestStatus = pgEnum('access_request_status', accessRequestStatuses)

export const users = pgTable('users', {
  ...base,
  email: text('email').notNull().unique(),
  displayName: text('display_name').notNull(),
  passwordHash: text('password_hash').notNull(),
  /**
   * Bumped on password change or reset: sessions carrying an older number are
   * rejected (« log out everywhere »). See server/middleware/auth.ts.
   */
  sessionVersion: integer('session_version').notNull().default(0),
  /**
   * Can open /admin: review access requests, see totals, manage accounts.
   * Granted from the command line only (`bun cli/user.js make-admin <email>`).
   */
  isAdmin: boolean('is_admin').notNull().default(false),
  /**
   * This user's Claude quota over 24 hours, in micro-dollars, when an admin set
   * one. Null: the server's default (USER_DAILY_BUDGET_USD).
   */
  aiDailyBudgetMicros: integer('ai_daily_budget_micros'),
  /**
   * Onboarding messages the user has closed (the welcome dialog, page tips),
   * stored here rather than in the browser so they stay closed on every device.
   */
  dismissedHints: text('dismissed_hints')
    .array()
    .notNull()
    .default(sql`'{}'::text[]`),
  /**
   * Daily job picks are opt-in: until the user turns them on, the dashboard
   * spends no web search and no Claude call on them.
   */
  dailyPicksEnabled: boolean('daily_picks_enabled').notNull().default(false),
  /**
   * Last dashboard visit (at most hourly precision). Morning picks are only
   * prepared for users seen in the last days: none for people who left.
   */
  dailyPicksSeenAt: timestamp('daily_picks_seen_at', { withTimezone: true }),
  /** The city the user last searched in (from the job search), for morning picks. */
  dailyPicksLocation: text('daily_picks_location'),
})

/**
 * A request to join, sent from the public /demande page. The requester picks
 * their password up front, so an approval creates the account directly and
 * no e-mail has to be sent. The hash is erased once the request is reviewed.
 */
export const accessRequests = pgTable(
  'access_requests',
  {
    ...base,
    email: text('email').notNull(),
    displayName: text('display_name').notNull(),
    /** Optional note for the admin (« Je suis l'amie de Camille »). */
    message: text('message'),
    passwordHash: text('password_hash'),
    status: accessRequestStatus('status').notNull().default('pending'),
    reviewedBy: uuid('reviewed_by').references(() => users.id, { onDelete: 'set null' }),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    /** The account created by the approval. */
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
  },
  (t) => [
    // At most one pending request per address.
    uniqueIndex('access_requests_one_pending_per_email')
      .on(t.email)
      .where(sql`${t.status} = 'pending'`),
    index('access_requests_status_created_idx').on(t.status, t.createdAt),
  ],
)

/**
 * One row per throttled event (a failed login, a sign-up attempt, an invite
 * check). `bucket` says what is counted, e.g. `login-ip:203.0.113.7` or
 * `login-email:ada@example.com`. Stored in Postgres so limits survive restarts.
 * Old rows are purged opportunistically (server/utils/throttle.ts).
 */
export const authAttempts = pgTable(
  'auth_attempts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    bucket: text('bucket').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('auth_attempts_bucket_created_idx').on(t.bucket, t.createdAt)],
)

export const invites = pgTable('invites', {
  ...base,
  token: text('token').notNull().unique(),
  // Nullable so the very first invite can be created from the CLI, before any user exists.
  createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
  usedAt: timestamp('used_at', { withTimezone: true }),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
})

/**
 * A resume per specialty (« Communication », « Marketing digital »...). Each
 * profile has its own versions and its own current version.
 */
export const resumeProfiles = pgTable(
  'resume_profiles',
  {
    ...base,
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    // Used when no profile is chosen (offers without a profile, generations without one).
    isDefault: boolean('is_default').notNull().default(false),
  },
  (t) => [
    uniqueIndex('resume_profiles_user_name').on(t.userId, t.name),
    // The database itself guarantees at most one default profile per user.
    uniqueIndex('resume_profiles_one_default_per_user')
      .on(t.userId)
      .where(sql`${t.isDefault}`),
  ],
)

export const resumes = pgTable(
  'resumes',
  {
    ...base,
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    profileId: uuid('profile_id')
      .notNull()
      .references(() => resumeProfiles.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    rawText: text('raw_text').notNull(),
    sourceFilename: text('source_filename'),
    // Original imported PDF (max 5 MB), null for pasted resumes. Never select it in list queries.
    sourcePdf: bytea('source_pdf'),
    isCurrent: boolean('is_current').notNull().default(false),
    /**
     * Job titles to search the boards for, read from this version by the fast
     * model the first time daily picks need them (null until then). A version
     * never changes, so they are read once per version.
     */
    searchTitles: text('search_titles').array(),
    /** The city the resume gives, if any (same read). */
    searchCity: text('search_city'),
  },
  (t) => [
    index('resumes_user_idx').on(t.userId),
    // The database itself guarantees at most one current resume per profile.
    uniqueIndex('resumes_one_current_per_profile')
      .on(t.profileId)
      .where(sql`${t.isCurrent}`),
  ],
)

export const jobOffers = pgTable(
  'job_offers',
  {
    ...base,
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    company: text('company').notNull().default(''),
    rawText: text('raw_text').notNull(),
    url: text('url'),
    // The resume profile the offer is analyzed and written against; null = the default profile.
    profileId: uuid('profile_id').references(() => resumeProfiles.id, { onDelete: 'set null' }),
  },
  (t) => [index('job_offers_user_idx').on(t.userId)],
)

export const generations = pgTable(
  'generations',
  {
    ...base,
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: generationKind('kind').notNull(),
    inputRefs: jsonb('input_refs').$type<GenerationInputRefs>().notNull().default({}),
    output: jsonb('output').$type<GenerationOutputs[keyof GenerationOutputs]>().notNull(),
    model: text('model').notNull(),
    inputTokens: integer('input_tokens').notNull().default(0),
    outputTokens: integer('output_tokens').notNull().default(0),
  },
  (t) => [index('generations_user_kind_idx').on(t.userId, t.kind, t.createdAt)],
)

/**
 * Ledger of every paid API call (Claude, Tavily), written BEFORE the call as a
 * `reserved` row holding a conservative estimate, then settled with the real
 * numbers. All usage limits (per user, global, monthly budget) are computed
 * from it, so aborted and failed calls are counted too.
 */
export const apiUsage = pgTable(
  'api_usage',
  {
    ...base,
    // Kept (set to null) when the account is deleted: deleting an account must
    // not erase what it already spent from the global limits.
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    provider: apiProvider('provider').notNull(),
    /** Generation kind, 'import_offer', 'search' or 'extract'. */
    operation: text('operation').notNull(),
    model: text('model'),
    inputTokens: integer('input_tokens').notNull().default(0),
    outputTokens: integer('output_tokens').notNull().default(0),
    cacheReadTokens: integer('cache_read_tokens').notNull().default(0),
    cacheWriteTokens: integer('cache_write_tokens').notNull().default(0),
    /** Tavily credits (fractional: an extract costs 0.2). */
    credits: doublePrecision('credits').notNull().default(0),
    /** Estimated cost in micro-dollars (USD x 1e6); the estimate until settled. */
    estimatedCostMicros: integer('estimated_cost_micros').notNull().default(0),
    status: usageStatus('status').notNull().default('reserved'),
  },
  (t) => [
    index('api_usage_provider_created_idx').on(t.provider, t.createdAt),
    index('api_usage_user_provider_created_idx').on(t.userId, t.provider, t.createdAt),
  ],
)

export const applications = pgTable(
  'applications',
  {
    ...base,
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    jobOfferId: uuid('job_offer_id')
      .notNull()
      .references(() => jobOffers.id, { onDelete: 'cascade' }),
    status: applicationStatus('status').notNull().default('to_send'),
    // Only set once the application is closed: did it end with an offer or a rejection?
    outcome: text('outcome').$type<ApplicationOutcome>(),
    notes: text('notes').notNull().default(''),
    statusHistory: jsonb('status_history').$type<StatusChange[]>().notNull().default([]),
  },
  (t) => [
    index('applications_user_idx').on(t.userId),
    // One application per offer (an offer already belongs to a single user).
    uniqueIndex('applications_one_per_offer').on(t.jobOfferId),
  ],
)

/**
 * A structured CV built in Piston (« Créer mon CV »), one per specialty or
 * per offer. Its content and design are validated by `CvContent` and
 * `CvDesign` (@piston/shared) on every write. See docs/design/cv-builder.md.
 *
 * The JSON may still be in the v1 schema (documents not saved since v2):
 * read it through `upgradeCvDocument` (@piston/shared), never as is. It is
 * rewritten as v2 on the next save; no migration touches it.
 */
export const cvDocuments = pgTable(
  'cv_documents',
  {
    ...base,
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    profileId: uuid('profile_id')
      .notNull()
      .references(() => resumeProfiles.id, { onDelete: 'cascade' }),
    // Set when the document is a copy tailored to an offer.
    offerId: uuid('offer_id').references(() => jobOffers.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    templateId: text('template_id').$type<CvTemplateId>().notNull().default('sobre'),
    content: jsonb('content').$type<CvContent>().notNull(),
    design: jsonb('design').$type<CvDesign>().notNull(),
  },
  (t) => [index('cv_documents_user_idx').on(t.userId, t.profileId)],
)

/** Full snapshots of a CV document, so the user can go back (capped per document). */
export const cvDocumentRevisions = pgTable(
  'cv_document_revisions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // Insertion order. created_at is not enough: Postgres' now() is the start
    // of the transaction, so a save that records the manual changes and then
    // an AI snapshot gives both revisions the exact same timestamp.
    seq: integer('seq').generatedAlwaysAsIdentity(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    documentId: uuid('document_id')
      .notNull()
      .references(() => cvDocuments.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    label: text('label').notNull(),
    source: text('source').$type<CvRevisionSource>().notNull(),
    // The Claude proposal whose edits were accepted, for AI revisions.
    generationId: uuid('generation_id').references(() => generations.id, { onDelete: 'set null' }),
    templateId: text('template_id').$type<CvTemplateId>().notNull(),
    content: jsonb('content').$type<CvContent>().notNull(),
    design: jsonb('design').$type<CvDesign>().notNull(),
  },
  (t) => [index('cv_document_revisions_document_idx').on(t.documentId, t.seq)],
)

/**
 * Binary files of a CV document: its photo. Deleted with the document (or
 * the user). Personal data: never sent to Claude, left out of the account
 * export's JSON like resume PDFs (the export lists them without bytes).
 */
export const cvDocumentAssets = pgTable(
  'cv_document_assets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    documentId: uuid('document_id')
      .notNull()
      .references(() => cvDocuments.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    // Sniffed from the bytes (PNG, JPEG or WebP), never taken from the client.
    mimeType: text('mime_type').$type<CvAssetMimeType>().notNull(),
    // At most CV_ASSET_MAX_BYTES (2 MB). Never select it in list queries.
    bytes: bytea('bytes').notNull(),
    width: integer('width').notNull(),
    height: integer('height').notNull(),
  },
  (t) => [index('cv_document_assets_document_idx').on(t.documentId)],
)

/**
 * Read-only share links of a CV document (`/partage/<token>`): anyone holding
 * the link sees the CV as a PDF, without an account. The token is 32 random
 * bytes in base64url (unguessable, unique); a link can be revoked, expires
 * (optional) and counts its views. Deleted with the document or the user.
 */
export const cvShareLinks = pgTable(
  'cv_share_links',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    documentId: uuid('document_id')
      .notNull()
      .references(() => cvDocuments.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    token: text('token').notNull(),
    // Null = never expires.
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    viewCount: integer('view_count').notNull().default(0),
  },
  (t) => [
    uniqueIndex('cv_share_links_token_unique').on(t.token),
    index('cv_share_links_document_idx').on(t.documentId),
  ],
)

/**
 * Job-board search results shared by every user: a search is keyed by its
 * normalized query and location (job titles and a city, nothing personal), so
 * two people looking for « Chargé de communication » in Lyon reuse one Tavily
 * call until the entry is older than the caller accepts.
 */
export const jobSearchCache = pgTable('job_search_cache', {
  ...base,
  /** Normalized query + location, see `searchCacheKey`. */
  key: text('key').notNull().unique(),
  query: text('query').notNull(),
  location: text('location').notNull().default(''),
  results: jsonb('results').$type<JobSearchResult[]>().notNull(),
  fetchedAt: timestamp('fetched_at', { withTimezone: true }).notNull(),
})

/**
 * Whether a job ad found on a board is still online, shared by every user and
 * re-checked once it is older than a few hours. `open` is null when the board
 * would not say (blocked, timed out): such an ad is not ruled out.
 */
export const jobPostingChecks = pgTable('job_posting_checks', {
  ...base,
  url: text('url').notNull().unique(),
  open: boolean('open'),
  /** Why the ad counts as closed (`gone`, `redirected`, `expired_text`, `too_old`), for the logs. */
  reason: text('reason'),
  checkedAt: timestamp('checked_at', { withTimezone: true }).notNull(),
})

/**
 * One row per user and day on which picks were looked for (Paris day). It is
 * both the « already done today » marker and a lock: the first request of
 * the day inserts it, a concurrent one finds it and does not search again.
 */
export const dailyPickRuns = pgTable(
  'daily_pick_runs',
  {
    ...base,
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** `YYYY-MM-DD`, Europe/Paris. */
    day: text('day').notNull(),
    /** How many times picks were looked for that day (the first visit, then « D'autres offres »). */
    runs: integer('runs').notNull().default(1),
    /** The searches the picks came from, shown to the user. */
    queries: text('queries')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
  },
  (t) => [uniqueIndex('daily_pick_runs_user_day').on(t.userId, t.day)],
)

/**
 * An offer suggested to a user. An ad is suggested to a user at most once
 * (unique on user + url), so picks never repeat from one day to the next.
 */
export const dailyPicks = pgTable(
  'daily_picks',
  {
    ...base,
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    day: text('day').notNull(),
    url: text('url').notNull(),
    title: text('title').notNull(),
    source: text('source').notNull(),
    snippet: text('snippet').notNull().default(''),
    publishedDate: text('published_date'),
    /** Fit with the resume, 0 to 100, from Claude. */
    score: integer('score').notNull(),
    /** One plain sentence on why it fits. */
    reason: text('reason').notNull(),
    /** What the user said about it; null until they say something. A pick with feedback is no longer shown. */
    feedback: text('feedback').$type<DailyPickFeedback>(),
    /** Detail of a `problem` feedback. */
    problem: text('problem').$type<DailyPickProblem>(),
    feedbackAt: timestamp('feedback_at', { withTimezone: true }),
    /** The offer created when the user said they applied. */
    offerId: uuid('offer_id').references(() => jobOffers.id, { onDelete: 'set null' }),
  },
  (t) => [
    uniqueIndex('daily_picks_user_url').on(t.userId, t.url),
    index('daily_picks_user_day_idx').on(t.userId, t.day),
  ],
)

export type UserRow = typeof users.$inferSelect
export type InviteRow = typeof invites.$inferSelect
export type ResumeProfileRow = typeof resumeProfiles.$inferSelect
export type ResumeRow = typeof resumes.$inferSelect
export type JobOfferRow = typeof jobOffers.$inferSelect
export type GenerationRow = typeof generations.$inferSelect
export type ApplicationRow = typeof applications.$inferSelect
export type CvDocumentRow = typeof cvDocuments.$inferSelect
export type CvDocumentRevisionRow = typeof cvDocumentRevisions.$inferSelect
export type CvDocumentAssetRow = typeof cvDocumentAssets.$inferSelect
export type CvShareLinkRow = typeof cvShareLinks.$inferSelect
