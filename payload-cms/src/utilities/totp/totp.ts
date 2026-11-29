/**
 * The authenticator side of the second factor: secret generation, the
 * `otpauth://` URI an authenticator app scans, code verification inside a
 * clock-drift window, and recovery-code generation.
 *
 * The HMAC itself is `otpauth`'s; this module owns only the window and replay
 * rules, which are the part that must be predictable and testable.
 */

import { randomInt } from 'node:crypto'

import { Secret, TOTP } from 'otpauth'

/** Implicit in every authenticator app's default setup; changing these needs a re-enrolment. */
export const TOTP_PERIOD_SECONDS = 30
export const TOTP_DIGITS = 6

/** One step either side of now, i.e. ±30 seconds of clock drift. */
export const TOTP_WINDOW_STEPS = 1

export const RECOVERY_CODE_COUNT = 10
/** 16 characters from a 32-symbol alphabet: 80 bits of entropy. */
export const RECOVERY_CODE_LENGTH = 16

/**
 * Crockford-style alphabet without I, O, 0 and 1: a code read off a screen and
 * typed into a phone has no visually ambiguous characters.
 */
const RECOVERY_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

/** Base32, 20 bytes: the size Google Authenticator and RFC 4226 recommend. */
export const generateTotpSecret = (): string => new Secret({ size: 20 }).base32

export const buildTotpUri = ({
  secret,
  label,
  issuer,
}: {
  secret: string
  label: string
  issuer: string
}): string =>
  new TOTP({
    algorithm: 'SHA1',
    digits: TOTP_DIGITS,
    issuer,
    label,
    period: TOTP_PERIOD_SECONDS,
    secret: Secret.fromBase32(secret),
  }).toString()

/** Strips the spaces authenticator apps and users insert; leaves non-digits to be rejected. */
export const normalizeTotpToken = (token: string): string => token.replace(/[\s-]/g, '')

export type TotpVerification = { valid: false } | { valid: true; step: number }

/**
 * Verifies a six-digit code at `now` (epoch ms).
 *
 * A code is accepted when it matches the current step or one step either side.
 * `lastUsedStep` makes a code single-use: a step at or before it is refused even
 * if it is still inside the drift window. The matched step is returned so the
 * caller can persist it.
 */
export const verifyTotpCode = ({
  secret,
  token,
  lastUsedStep = null,
  now = Date.now(),
  windowSteps = TOTP_WINDOW_STEPS,
}: {
  secret: string
  token: string
  lastUsedStep?: number | null
  now?: number
  windowSteps?: number
}): TotpVerification => {
  const normalized = normalizeTotpToken(token)
  if (!new RegExp(`^\\d{${TOTP_DIGITS}}$`).test(normalized)) {
    return { valid: false }
  }

  let parsed: Secret
  try {
    parsed = Secret.fromBase32(secret)
  } catch {
    return { valid: false }
  }

  const currentStep = Math.floor(now / 1000 / TOTP_PERIOD_SECONDS)

  for (let offset = -windowSteps; offset <= windowSteps; offset += 1) {
    const step = currentStep + offset
    if (step < 0) {
      continue
    }
    if (lastUsedStep !== null && step <= lastUsedStep) {
      continue
    }

    const candidate = TOTP.generate({
      digits: TOTP_DIGITS,
      period: TOTP_PERIOD_SECONDS,
      secret: parsed,
      timestamp: step * TOTP_PERIOD_SECONDS * 1000,
    })

    if (constantTimeEquals(candidate, normalized)) {
      return { valid: true, step }
    }
  }

  return { valid: false }
}

/** Generates the plaintext codes shown to the user once; only their hashes are stored. */
export const generateRecoveryCodes = (count = RECOVERY_CODE_COUNT): string[] =>
  Array.from({ length: count }, () => {
    let raw = ''
    for (let index = 0; index < RECOVERY_CODE_LENGTH; index += 1) {
      raw += RECOVERY_CODE_ALPHABET[randomInt(RECOVERY_CODE_ALPHABET.length)]
    }
    return raw
  })

/** Groups a raw code as `xxxx-xxxx-xxxx-xxxx` for display. */
export const formatRecoveryCode = (code: string): string => {
  const normalized = code.replace(/[\s-]/g, '').toUpperCase()
  return normalized.match(/.{1,4}/g)?.join('-') ?? normalized
}

/** Looks like a recovery code rather than a six-digit authenticator token. */
export const looksLikeRecoveryCode = (value: string): boolean =>
  value.replace(/[\s-]/g, '').length > TOTP_DIGITS

const constantTimeEquals = (left: string, right: string): boolean => {
  if (left.length !== right.length) {
    return false
  }
  let mismatch = 0
  for (let index = 0; index < left.length; index += 1) {
    mismatch |= left.charCodeAt(index) ^ right.charCodeAt(index)
  }
  return mismatch === 0
}
