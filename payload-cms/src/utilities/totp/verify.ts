/**
 * Verifies one submitted code against an enrolment.
 *
 * Both a six-digit authenticator code and a one-time recovery code are accepted.
 * Failures go through the same counter as a wrong password: the credential is
 * locked for the collection's `lockTime` after `maxLoginAttempts` mistakes, and
 * a correct code clears the count. The counter is checked before the code, so a
 * locked account cannot keep guessing.
 */

import type { Payload } from 'payload'

import { decryptTotpSecret } from './crypto'
import {
  clearExpiredLock,
  consumeCredentialStep,
  consumeMatchingRecoveryCode,
  credentialUserId,
  isCredentialLocked,
  registerFailedCode,
  resetCredentialFailures,
  type CredentialDoc,
} from './store'
import { looksLikeRecoveryCode, verifyTotpCode } from './totp'

export type TotpCodeResult =
  | { ok: true; method: 'authenticator' | 'recovery' }
  | { ok: false; reason: 'invalid' | 'locked' | 'missing' | 'unavailable' }

export const verifyUserCode = async ({
  payload,
  credential,
  code,
  now = Date.now(),
}: {
  payload: Payload
  credential: CredentialDoc
  code: string
  now?: number
}): Promise<TotpCodeResult> => {
  const submitted = code?.trim()
  if (!submitted) {
    return { ok: false, reason: 'missing' }
  }

  const prepared = await clearExpiredLock(payload, credential, now)
  if (isCredentialLocked(prepared, now)) {
    return { ok: false, reason: 'locked' }
  }

  let secret: string
  try {
    secret = decryptTotpSecret(prepared.secret)
  } catch {
    payload.logger.error(
      `[totp] could not decrypt an enrolment for user ${String(credentialUserId(prepared))}; check TOTP_ENCRYPTION_KEY`,
    )
    return { ok: false, reason: 'unavailable' }
  }

  if (looksLikeRecoveryCode(submitted)) {
    const used = await consumeMatchingRecoveryCode({
      payload,
      userId: credentialUserId(prepared),
      code: submitted,
      now: new Date(now),
    })

    if (!used) {
      await registerFailedCode({ payload, credential: prepared, now })
      return { ok: false, reason: 'invalid' }
    }

    await resetCredentialFailures(payload, prepared.id)
    return { ok: true, method: 'recovery' }
  }

  const verification = verifyTotpCode({
    secret,
    token: submitted,
    lastUsedStep: prepared.lastUsedStep ?? null,
    now,
  })

  if (!verification.valid) {
    await registerFailedCode({ payload, credential: prepared, now })
    return { ok: false, reason: 'invalid' }
  }

  await consumeCredentialStep({
    payload,
    credentialId: prepared.id,
    step: verification.step,
  })

  return { ok: true, method: 'authenticator' }
}
