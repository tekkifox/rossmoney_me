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
  | { ok: false; reason: 'invalid' | 'locked' | 'missing' | 'replayed' | 'unavailable' }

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

  // The code verified against the step read above, but only the caller that
  // wins this conditional write may proceed. A concurrent login presenting the
  // same code loses here and is refused like an invalid code.
  //
  // A replay is deliberately not counted as a failed attempt: the code is
  // already spent, so the attempt cannot succeed, and counting it would let a
  // double-submitted form (or a client retrying a timed-out response) burn the
  // account's lock budget and lock out the user holding the real device.
  const claimed = await consumeCredentialStep({
    payload,
    credentialId: prepared.id,
    step: verification.step,
  })

  if (!claimed) {
    return { ok: false, reason: 'replayed' }
  }

  return { ok: true, method: 'authenticator' }
}
