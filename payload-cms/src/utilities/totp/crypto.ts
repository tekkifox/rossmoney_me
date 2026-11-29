/**
 * Storage primitives for the admin second factor: secret encryption and
 * recovery-code hashing.
 *
 * The authenticator secret is a credential: anyone who reads it can produce
 * valid codes forever. It is therefore encrypted with AES-256-GCM before it is
 * written to MongoDB, using the same envelope style as
 * `utilities/archviewSourceSecret.ts`:
 *
 *     v1.<iv base64>.<tag base64>.<ciphertext base64>
 *
 * The key is derived with HKDF-SHA256 from `TOTP_ENCRYPTION_KEY` when it is
 * set, otherwise from `PAYLOAD_SECRET` so a stock deployment still stores
 * encrypted secrets. Set `TOTP_ENCRYPTION_KEY` (`openssl rand -base64 32`) to
 * keep TOTP decryption working independently of Payload secret rotation.
 * Changing the material that is actually in use makes stored secrets
 * unreadable; the recovery is the CLI clear command plus re-enrolment.
 *
 * Recovery codes are random 80-bit values shown once. Only a salted SHA-256
 * hash is stored: the input space is too large to brute force and a fast hash
 * keeps the ten-code check cheap. Hashes never leave the database.
 */

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto'

const KEY_BYTES = 32
const IV_BYTES = 12
const TAG_BYTES = 16
const VERSION = 'v1'
const RECOVERY_HASH_BYTES = 32

type Env = Record<string, string | undefined>

export class TotpSecretError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TotpSecretError'
  }
}

/**
 * 32 bytes of key material for AES-256-GCM. HKDF is used even for an
 * already-random input so both supported sources produce the same shape and no
 * raw environment value is ever used as the cipher key.
 */
export const deriveTotpKey = (env: Env = process.env): Buffer => {
  const explicit = env.TOTP_ENCRYPTION_KEY?.trim()
  const fallback = env.PAYLOAD_SECRET?.trim()

  if (!explicit && !fallback) {
    throw new TotpSecretError(
      'Neither TOTP_ENCRYPTION_KEY nor PAYLOAD_SECRET is set, so the authenticator secret cannot be encrypted.',
    )
  }

  const material = explicit || fallback || ''
  if (material.length < 16) {
    throw new TotpSecretError(
      'The TOTP encryption material is too short. Use `openssl rand -base64 32` for TOTP_ENCRYPTION_KEY.',
    )
  }

  return Buffer.from(
    hkdfSync('sha256', material, 'rossmoney/totp', 'totp-secret/v1', KEY_BYTES),
  )
}

/** True when the environment can encrypt and decrypt authenticator secrets. */
export const canEncryptTotpSecrets = (env: Env = process.env): boolean => {
  try {
    deriveTotpKey(env)
    return true
  } catch {
    return false
  }
}

const isEnvelope = (value: unknown): value is string => {
  if (typeof value !== 'string') {
    return false
  }
  const parts = value.split('.')
  return (
    parts.length === 4 &&
    parts[0] === VERSION &&
    parts.slice(1).every((part) => part.length > 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(part))
  )
}

export const encryptTotpSecret = (plaintext: string, env: Env = process.env): string => {
  if (typeof plaintext !== 'string' || plaintext.length === 0) {
    throw new TotpSecretError('Cannot store an empty authenticator secret')
  }
  if (isEnvelope(plaintext)) {
    return plaintext
  }

  const key = deriveTotpKey(env)
  const iv = randomBytes(IV_BYTES)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()

  return [VERSION, iv.toString('base64'), tag.toString('base64'), ciphertext.toString('base64')].join(
    '.',
  )
}

/** Decrypts a stored secret. A wrong key or a tampered value throws; it never returns partial plaintext. */
export const decryptTotpSecret = (value: string, env: Env = process.env): string => {
  const key = deriveTotpKey(env)

  if (!isEnvelope(value)) {
    throw new TotpSecretError('The stored authenticator secret is not encrypted.')
  }

  const [, ivPart, tagPart, ciphertextPart] = value.split('.')
  const iv = Buffer.from(ivPart, 'base64')
  const tag = Buffer.from(tagPart, 'base64')
  const ciphertext = Buffer.from(ciphertextPart, 'base64')

  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
    throw new TotpSecretError('The stored authenticator secret is malformed.')
  }

  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv)
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8')
  } catch {
    throw new TotpSecretError(
      'Unable to decrypt the authenticator secret. Check that TOTP_ENCRYPTION_KEY (or PAYLOAD_SECRET) has not changed.',
    )
  }
}

/**
 * Salted hash of a recovery code. Normalisation is part of the contract: the
 * code is case-insensitive and dashes/spaces are ignored, so a user retyping
 * `abcd-efgh` gets the same hash as `ABCDEFGH`.
 */
export const hashRecoveryCode = (
  code: string,
  salt: Buffer = randomBytes(16),
): { hash: string; salt: string } => {
  const digest = createHash('sha256')
    .update(salt)
    .update(normalizeRecoveryCode(code), 'utf8')
    .digest()

  return { hash: digest.toString('base64'), salt: salt.toString('base64') }
}

/** Constant-time comparison of a submitted code against a stored hash. */
export const verifyRecoveryCodeHash = (code: string, stored: { hash: string; salt: string }): boolean => {
  if (!stored?.hash || !stored?.salt) {
    return false
  }

  let salt: Buffer
  let expected: Buffer
  try {
    salt = Buffer.from(stored.salt, 'base64')
    expected = Buffer.from(stored.hash, 'base64')
  } catch {
    return false
  }

  if (expected.length !== RECOVERY_HASH_BYTES) {
    return false
  }

  const actual = createHash('sha256')
    .update(salt)
    .update(normalizeRecoveryCode(code), 'utf8')
    .digest()

  return timingSafeEqual(actual, expected)
}

export const normalizeRecoveryCode = (code: string): string =>
  code.replace(/[\s-]/g, '').toUpperCase()
