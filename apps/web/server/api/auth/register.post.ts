import { and, eq, gte, invites, isNull, users } from '@piston/db'
import { RegisterBody } from '@piston/shared'

/** Creates an account from an invitation link. There is no other way to sign up. */
export default defineEventHandler(async (event) => {
  const body = await readValidatedBody(event, zodValidator(RegisterBody))
  // Invitation tokens are the only secret here: limit guessing per IP.
  const ip = clientIp(event)
  const attempt = await takeAttempt(THROTTLE.registerIp, ip)
  const passwordHash = await hashPassword(body.password)

  const user = await createAccount(body, passwordHash).catch(async (error) => {
    // Only an unusable invitation counts as a failure.
    if ((error as { statusCode?: number }).statusCode !== 400) await releaseAttempt(attempt)
    throw error
  })
  await releaseAttempt(attempt)

  await startSession(event, user)
  return { ok: true }
})

async function createAccount(body: RegisterBody, passwordHash: string) {
  return useDb().transaction(async (tx) => {
    // Marking the invite as used in the same statement that checks it makes
    // the link single-use even if two sign-ups race.
    const [invite] = await tx
      .update(invites)
      .set({ usedAt: new Date() })
      .where(
        and(
          eq(invites.token, body.token),
          isNull(invites.usedAt),
          gte(invites.expiresAt, new Date()),
        ),
      )
      .returning()
    if (!invite) {
      throw createError({
        statusCode: 400,
        message: "Ce lien d'invitation est invalide ou expiré.",
      })
    }

    const existing = await tx.query.users.findFirst({ where: eq(users.email, body.email) })
    if (existing) {
      throw createError({ statusCode: 409, message: 'Un compte existe déjà avec cet e-mail.' })
    }

    const [created] = await tx
      .insert(users)
      .values({ email: body.email, displayName: body.displayName, passwordHash })
      .returning()
    return created!
  })
}
