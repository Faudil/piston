import * as z from 'zod'
import {
  ApplicationOutcome,
  ApplicationStatus,
  CoverLetterTemplate,
  CoverLetterTone,
  DailyPickFeedback,
  DailyPickProblem,
  GenerationKind,
  OnboardingHint,
} from './enums'
import { LIMITS } from './limits'

/** Request body schemas, validated on the server by every API route. */

const longText = z
  .string()
  .trim()
  .min(1, 'Ce champ est obligatoire.')
  .max(LIMITS.maxTextLength, `Le texte ne doit pas dépasser ${LIMITS.maxTextLength} caractères.`)

// --- Auth -------------------------------------------------------------------

export const LoginBody = z.object({
  email: z.email('Adresse e-mail invalide.').toLowerCase(),
  password: z.string().min(1, 'Mot de passe requis.').max(200),
})
export type LoginBody = z.infer<typeof LoginBody>

export const RegisterBody = z.object({
  token: z.string().min(1),
  email: z.email('Adresse e-mail invalide.').toLowerCase(),
  displayName: z.string().trim().min(1, 'Nom requis.').max(80),
  password: z.string().min(10, 'Le mot de passe doit faire au moins 10 caractères.').max(200),
})
export type RegisterBody = z.infer<typeof RegisterBody>

/** Sent from the public /demande page. */
export const AccessRequestBody = z.object({
  email: z.email('Adresse e-mail invalide.').toLowerCase(),
  displayName: z.string().trim().min(1, 'Nom requis.').max(80),
  password: z.string().min(10, 'Le mot de passe doit faire au moins 10 caractères.').max(200),
  message: z
    .string()
    .trim()
    .max(500, 'Le message ne doit pas dépasser 500 caractères.')
    .optional()
    .transform((value) => value || undefined),
})
export type AccessRequestBody = z.infer<typeof AccessRequestBody>

/** POST /api/onboarding/dismiss */
export const DismissHintBody = z.object({ hint: OnboardingHint })
export type DismissHintBody = z.infer<typeof DismissHintBody>

/** PATCH /api/admin/users/:id */
export const AdminUserPatchBody = z
  .object({
    isAdmin: z.boolean().optional(),
    /** This member's Claude quota over 24 hours, in USD. Null: the server's default. */
    aiDailyBudgetUsd: z
      .number()
      .min(
        LIMITS.aiDailyBudgetUsd.min,
        `Le budget doit être d’au moins ${LIMITS.aiDailyBudgetUsd.min} $.`,
      )
      .max(
        LIMITS.aiDailyBudgetUsd.max,
        `Le budget ne peut pas dépasser ${LIMITS.aiDailyBudgetUsd.max} $.`,
      )
      .nullable()
      .optional(),
  })
  .refine((body) => body.isAdmin !== undefined || body.aiDailyBudgetUsd !== undefined, {
    message: 'Rien à modifier.',
  })
export type AdminUserPatchBody = z.infer<typeof AdminUserPatchBody>

// --- Resume profiles --------------------------------------------------------

const profileName = z
  .string()
  .trim()
  .min(1, 'Nom du profil requis.')
  .max(60, 'Le nom du profil ne doit pas dépasser 60 caractères.')

export const CreateProfileBody = z.object({
  name: profileName,
})
export type CreateProfileBody = z.infer<typeof CreateProfileBody>

/** Renaming a profile and/or making it the default one (a default cannot be unset, only moved). */
export const UpdateProfileBody = z
  .object({
    name: profileName.optional(),
    isDefault: z.literal(true).optional(),
  })
  .refine((body) => body.name !== undefined || body.isDefault !== undefined, 'Aucune modification.')
export type UpdateProfileBody = z.infer<typeof UpdateProfileBody>

// --- Resumes ----------------------------------------------------------------

export const CreateResumeBody = z.object({
  title: z.string().trim().min(1).max(120),
  rawText: longText,
  /** The profile the version is added to. Default: the default profile, created if needed. */
  profileId: z.uuid().optional(),
})
export type CreateResumeBody = z.infer<typeof CreateResumeBody>

/** Renaming a resume version. */
export const UpdateResumeBody = z.object({
  title: z.string().trim().min(1, 'Titre requis.').max(120),
})
export type UpdateResumeBody = z.infer<typeof UpdateResumeBody>

export const ResumesQuery = z.object({
  profileId: z.uuid().optional(),
})
export type ResumesQuery = z.infer<typeof ResumesQuery>

// --- Offers -----------------------------------------------------------------

export const CreateOfferBody = z.object({
  title: z.string().trim().min(1, 'Intitulé requis.').max(200),
  company: z.string().trim().max(200).default(''),
  rawText: longText,
  url: z.url('URL invalide.').max(2000).optional().or(z.literal('')),
  /** The resume profile the offer is analyzed against. Null or absent: the default profile. */
  profileId: z.uuid().nullable().optional(),
})
export type CreateOfferBody = z.infer<typeof CreateOfferBody>

/** Editing an offer: any subset of the creation fields, at least one. */
export const UpdateOfferBody = z
  .object({
    title: CreateOfferBody.shape.title,
    // Not `CreateOfferBody.shape.company`: its default('') would wipe the company on every edit.
    company: z.string().trim().max(200),
    rawText: CreateOfferBody.shape.rawText,
    url: CreateOfferBody.shape.url,
    profileId: z.uuid().nullable(),
  })
  .partial()
  .refine((body) => Object.keys(body).length > 0, 'Aucune modification.')
export type UpdateOfferBody = z.infer<typeof UpdateOfferBody>

// --- Generations ------------------------------------------------------------

export const ResumeReviewBody = z.object({
  /** A specific version. Otherwise the current version of `profileId`, or of the default profile. */
  resumeId: z.uuid().optional(),
  profileId: z.uuid().optional(),
})
export type ResumeReviewBody = z.infer<typeof ResumeReviewBody>

export const OfferAnalysisBody = z.object({
  offerId: z.uuid(),
})
export type OfferAnalysisBody = z.infer<typeof OfferAnalysisBody>

export const CoverLetterBody = z
  .object({
    offerId: z.uuid(),
    tone: CoverLetterTone,
    template: CoverLetterTemplate.default('classique'),
    highlights: z.array(z.string().trim().min(1).max(300)).max(3).default([]),
    /**
     * With the `personnalise` template, the structure the user wants, in their
     * own words. Empty: Claude chooses.
     */
    customStructure: z
      .string()
      .trim()
      .max(1000, 'La structure ne doit pas dépasser 1000 caractères.')
      .optional(),
    /**
     * The application the letter is written for. Its notes (recruiter's name,
     * referral...) are given to Claude as context. Its offer must be `offerId`.
     */
    applicationId: z.uuid().optional(),
    /**
     * A previous letter of the user, for another offer, that a new letter takes
     * its structure and style from. Its template replaces `template`.
     */
    modelLetterId: z.uuid().optional(),
    /**
     * When set, only these paragraphs of an existing letter are rewritten.
     * `generationId` points at the letter being edited, `paragraphs` carries the
     * current (possibly user-edited) text. Without `instructions`, Claude
     * improves them on its own.
     */
    rewriteParagraphs: z
      .object({
        generationId: z.uuid(),
        indexes: z
          .array(z.number().int().min(0))
          .min(1)
          .max(20)
          .refine((indexes) => new Set(indexes).size === indexes.length, {
            message: 'Un paragraphe ne peut être choisi qu’une fois.',
          }),
        paragraphs: z.array(z.string().max(5000)).min(1).max(20),
        instructions: z
          .string()
          .trim()
          .max(1000, 'Les corrections ne doivent pas dépasser 1000 caractères.')
          .optional(),
      })
      .optional(),
    /**
     * When set, the whole letter `generationId` is revised following the
     * user's corrections (e.g. « plus court »). `paragraphs` is the current text.
     */
    revision: z
      .object({
        generationId: z.uuid(),
        paragraphs: z.array(z.string().max(5000)).min(1).max(20),
        instructions: z
          .string()
          .trim()
          .min(1, 'Indique ce que tu veux corriger.')
          .max(1000, 'Les corrections ne doivent pas dépasser 1000 caractères.'),
      })
      .optional(),
  })
  .refine(
    (body) =>
      !body.customStructure ||
      (body.template === 'personnalise' &&
        !body.modelLetterId &&
        !body.rewriteParagraphs &&
        !body.revision),
    {
      message: 'Une structure personnalisée ne sert qu’à écrire une nouvelle lettre personnalisée.',
      path: ['customStructure'],
    },
  )
  .refine((body) => !(body.rewriteParagraphs && body.revision), {
    message: 'Choisis soit des paragraphes à réécrire, soit des corrections, pas les deux.',
    path: ['revision'],
  })
  .refine((body) => !(body.modelLetterId && (body.rewriteParagraphs || body.revision)), {
    message: 'Une lettre modèle ne sert qu’à écrire une nouvelle lettre.',
    path: ['modelLetterId'],
  })
export type CoverLetterBody = z.infer<typeof CoverLetterBody>

/** Starting a letter the user writes themselves. */
export const ManualLetterBody = z
  .object({
    /** The application the letter is written for. Its offer must be the offer of the route. */
    applicationId: z.uuid().optional(),
  })
  .strict()
export type ManualLetterBody = z.infer<typeof ManualLetterBody>

export const SearchLeadsBody = z
  .object({
    /** The profile whose current resume is used. Default: the default profile. */
    profileId: z.uuid().optional(),
  })
  .strict()
export type SearchLeadsBody = z.infer<typeof SearchLeadsBody>

export const GenerationsQuery = z.object({
  kind: GenerationKind.optional(),
  /** Only generations made from this resume profile (`inputRefs.profileId`). */
  profileId: z.uuid().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(20),
})
export type GenerationsQuery = z.infer<typeof GenerationsQuery>

/** Saving a user-edited cover letter. */
export const UpdateGenerationBody = z.object({
  paragraphs: z.array(z.string().max(5000)).min(1).max(20),
})
export type UpdateGenerationBody = z.infer<typeof UpdateGenerationBody>

// --- Applications -----------------------------------------------------------

export const CreateApplicationBody = z.object({
  jobOfferId: z.uuid(),
  notes: z.string().max(5000).default(''),
})
export type CreateApplicationBody = z.infer<typeof CreateApplicationBody>

export const UpdateApplicationBody = z
  .object({
    status: ApplicationStatus.optional(),
    outcome: ApplicationOutcome.nullable().optional(),
    notes: z.string().max(5000).optional(),
  })
  .refine((body) => Object.keys(body).length > 0, 'Aucune modification.')
export type UpdateApplicationBody = z.infer<typeof UpdateApplicationBody>

export const IdParam = z.object({ id: z.uuid() })

// --- Web search (Tavily) ----------------------------------------------------

/** Searches job boards for live offers matching a query. */
export const JobSearchBody = z.object({
  query: z.string().trim().min(2, 'Recherche trop courte.').max(200),
  location: z.string().trim().max(100).optional(),
})
export type JobSearchBody = z.infer<typeof JobSearchBody>

/** Turning daily picks on or off. */
export const DailyPicksSettingsBody = z.object({ enabled: z.boolean() }).strict()
export type DailyPicksSettingsBody = z.infer<typeof DailyPicksSettingsBody>

/** What the user says about a pick: applied, not interested, or a problem with the ad. */
export const DailyPickFeedbackBody = z
  .object({
    feedback: DailyPickFeedback,
    problem: DailyPickProblem.optional(),
  })
  .strict()
  .refine((body) => body.feedback !== 'problem' || body.problem, {
    message: 'Précise le problème.',
    path: ['problem'],
  })
export type DailyPickFeedbackBody = z.infer<typeof DailyPickFeedbackBody>

/** `POST /api/daily-picks/:id/feedback`. `offerId` is set after « J'ai postulé ». */
export interface DailyPickFeedbackResponse {
  ok: true
  offerId: string | null
  applicationId: string | null
}

/** `GET /api/daily-picks` and `POST /api/daily-picks/refresh`: the city the user searches in, if any. */
export const DailyPicksQuery = z.object({
  location: z.string().trim().max(100).optional(),
})
export type DailyPicksQuery = z.infer<typeof DailyPicksQuery>

/** Fetches a job ad from its URL to prefill the new-offer form. */
export const ImportOfferBody = z.object({
  url: z.url('URL invalide.').max(2000),
})
export type ImportOfferBody = z.infer<typeof ImportOfferBody>

// --- Account ----------------------------------------------------------------

export const UpdateAccountBody = z.object({
  displayName: z.string().trim().min(1, 'Nom requis.').max(80),
})
export type UpdateAccountBody = z.infer<typeof UpdateAccountBody>

export const ChangePasswordBody = z.object({
  currentPassword: z.string().min(1, 'Mot de passe actuel requis.').max(200),
  newPassword: z.string().min(10, 'Le mot de passe doit faire au moins 10 caractères.').max(200),
})
export type ChangePasswordBody = z.infer<typeof ChangePasswordBody>

/** Deleting the account requires typing the account's e-mail address. */
export const DeleteAccountBody = z.object({
  confirmEmail: z.string().trim().toLowerCase().min(1, 'Saisis ton adresse e-mail.'),
})
export type DeleteAccountBody = z.infer<typeof DeleteAccountBody>
