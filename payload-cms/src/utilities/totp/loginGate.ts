/**
 * The login boundary.
 *
 * `users.hooks.beforeLogin` runs after Payload has checked the password and
 * before it signs a token for it. Throwing here is what makes the second factor
 * mandatory at every entry point that uses the local strategy (the admin's own
 * login handler, `payload.login`, and therefore REST and tests) rather than a
 * screen that a token can be used around.
 *
 * What it deliberately does not do:
 *
 * - API keys and other auth strategies never run this hook, so the bot's
 *   `Authorization: users API-Key …` calls are unchanged.
 * - GraphQL's login mutation cannot carry the code, so a TOTP-enrolled user
 *   signs in through the REST endpoint (or the admin, which uses it).
 */

import { APIError, type PayloadRequest } from 'payload'

import { totpBreakGlassEnabled, totpRequiredForEveryone } from './config'
import {
  TOTP_CODE_INVALID_MESSAGE,
  TOTP_CODE_REQUIRED_MESSAGE,
  TOTP_ENROLMENT_REQUIRED_MESSAGE,
  TOTP_LOCKED_MESSAGE,
  TOTP_UNAVAILABLE_MESSAGE,
} from './messages'
import {
  clearExpiredLock,
  findCredential,
  isCredentialLocked,
  type CredentialDoc,
} from './store'
import { verifyUserCode } from './verify'

export {
  TOTP_CODE_INVALID_MESSAGE,
  TOTP_CODE_REQUIRED_MESSAGE,
  TOTP_ENROLMENT_REQUIRED_MESSAGE,
  TOTP_LOCKED_MESSAGE,
  TOTP_UNAVAILABLE_MESSAGE,
}

type LoginUser = {
  id: number | string
  email?: string | null
}

/** The code may arrive in the REST body or, for local API callers, in `context`. */
export const readSubmittedTotpCode = (req: PayloadRequest): string => {
  const fromContext = (req.context as Record<string, unknown> | undefined)?.totp
  if (typeof fromContext === 'string' && fromContext.trim() !== '') {
    return fromContext.trim()
  }

  const body = req.data as Record<string, unknown> | undefined
  const fromBody = body?.totp
  return typeof fromBody === 'string' ? fromBody.trim() : ''
}

const unauthorized = (message: string): APIError => new APIError(message, 401, null, true)

/**
 * Refuses a login that has not presented a valid second factor, when one is
 * enrolled, and refuses every login without an enrolment when
 * `TOTP_REQUIRED=1` is set.
 */
export const totpLoginGate = async ({
  req,
  user,
}: {
  req: PayloadRequest
  user: LoginUser
}): Promise<void> => {
  const payload = req.payload
  const credential = await findCredential(payload, user.id)
  const enrolled = Boolean(credential?.confirmedAt)

  if (totpBreakGlassEnabled()) {
    if (enrolled) {
      // Audited on every use: the operator can see exactly which logins skipped
      // the second factor while the switch was on.
      payload.logger.warn(
        `[totp] break-glass active: second factor skipped for user ${String(user.id)}`,
      )
    }
    return
  }

  if (!enrolled) {
    if (totpRequiredForEveryone()) {
      payload.logger.warn(
        `[totp] login refused for user ${String(user.id)}: TOTP_REQUIRED is set and no enrolment exists`,
      )
      throw unauthorized(TOTP_ENROLMENT_REQUIRED_MESSAGE)
    }
    return
  }

  const prepared = await clearExpiredLock(payload, credential as CredentialDoc)
  if (isCredentialLocked(prepared)) {
    payload.logger.warn(`[totp] login refused for user ${String(user.id)}: second factor is locked`)
    throw unauthorized(TOTP_LOCKED_MESSAGE)
  }

  const code = readSubmittedTotpCode(req)
  if (!code) {
    throw unauthorized(TOTP_CODE_REQUIRED_MESSAGE)
  }

  const result = await verifyUserCode({ payload, credential: prepared, code })

  if (!result.ok) {
    if (result.reason === 'locked') {
      payload.logger.warn(
        `[totp] login refused for user ${String(user.id)}: second factor is locked`,
      )
      throw unauthorized(TOTP_LOCKED_MESSAGE)
    }

    if (result.reason === 'unavailable') {
      throw unauthorized(TOTP_UNAVAILABLE_MESSAGE)
    }

    if (result.reason === 'replayed') {
      // Another request consumed this step between our read and our claim. The
      // code is spent; answer like an invalid code so the form asks for the
      // next one, and leave the failure counter alone (see verify.ts).
      payload.logger.warn(`[totp] replayed authenticator code for user ${String(user.id)}`)
      throw unauthorized(TOTP_CODE_INVALID_MESSAGE)
    }

    payload.logger.warn(`[totp] wrong authenticator code for user ${String(user.id)}`)
    throw unauthorized(TOTP_CODE_INVALID_MESSAGE)
  }

  payload.logger.info(
    `[totp] second factor verified for user ${String(user.id)} (${result.method})`,
  )
}
