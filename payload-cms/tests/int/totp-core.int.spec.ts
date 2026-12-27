// @vitest-environment node
//
// Pure unit coverage for the second factor's primitives: the code window and
// replay rule, recovery-code hashing, and secret encryption. No database and no
// Payload instance is needed here; `totp-login.int.spec.ts` covers the login
// path itself.
import { Secret, TOTP } from 'otpauth'
import { describe, expect, it } from 'vitest'

import {
  decryptTotpSecret,
  encryptTotpSecret,
  hashRecoveryCode,
  normalizeRecoveryCode,
  verifyRecoveryCodeHash,
} from '@/utilities/totp/crypto'
import {
  RECOVERY_CODE_COUNT,
  RECOVERY_CODE_LENGTH,
  formatRecoveryCode,
  generateRecoveryCodes,
  generateTotpSecret,
  looksLikeRecoveryCode,
  verifyTotpCode,
} from '@/utilities/totp/totp'

const PERIOD_MS = 30_000
const SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP'
const NOW = 1_767_225_600_000 // 2026-01-01T00:00:00Z, exactly a step boundary

const stepFor = (now: number) => Math.floor(now / PERIOD_MS)

const codeForStep = (secret: string, step: number) =>
  TOTP.generate({
    digits: 6,
    period: 30,
    secret: Secret.fromBase32(secret),
    timestamp: step * PERIOD_MS,
  })

describe('verifyTotpCode', () => {
  it('accepts the current code and reports its step', () => {
    const step = stepFor(NOW)
    const result = verifyTotpCode({ secret: SECRET, token: codeForStep(SECRET, step), now: NOW })

    expect(result).toEqual({ valid: true, step })
  })

  it('accepts one step either side for clock drift', () => {
    const step = stepFor(NOW)

    expect(
      verifyTotpCode({ secret: SECRET, token: codeForStep(SECRET, step - 1), now: NOW }),
    ).toEqual({ valid: true, step: step - 1 })
    expect(
      verifyTotpCode({ secret: SECRET, token: codeForStep(SECRET, step + 1), now: NOW }),
    ).toEqual({ valid: true, step: step + 1 })
  })

  it('rejects codes outside the drift window', () => {
    const step = stepFor(NOW)

    expect(
      verifyTotpCode({ secret: SECRET, token: codeForStep(SECRET, step - 2), now: NOW }).valid,
    ).toBe(false)
    expect(
      verifyTotpCode({ secret: SECRET, token: codeForStep(SECRET, step + 2), now: NOW }).valid,
    ).toBe(false)
  })

  it('rejects a code that was already used in its window', () => {
    const step = stepFor(NOW)
    const token = codeForStep(SECRET, step - 1)

    expect(
      verifyTotpCode({ secret: SECRET, token, lastUsedStep: step - 1, now: NOW }).valid,
    ).toBe(false)
    // A later step is still accepted after an earlier one was consumed.
    expect(
      verifyTotpCode({ secret: SECRET, token: codeForStep(SECRET, step), lastUsedStep: step - 1, now: NOW }),
    ).toEqual({ valid: true, step })
  })

  it('rejects a correct code for a different secret', () => {
    const step = stepFor(NOW)
    const other = generateTotpSecret()

    expect(
      verifyTotpCode({ secret: SECRET, token: codeForStep(other, step), now: NOW }).valid,
    ).toBe(false)
  })

  it('rejects malformed tokens without throwing', () => {
    for (const token of ['', '12345', '1234567', 'abcdef', '12 34 5']) {
      expect(verifyTotpCode({ secret: SECRET, token, now: NOW }).valid).toBe(false)
    }
  })

  it('tolerates spaces and dashes in a six-digit code', () => {
    const step = stepFor(NOW)
    const code = codeForStep(SECRET, step)
    const spaced = `${code.slice(0, 3)} ${code.slice(3)}`

    expect(verifyTotpCode({ secret: SECRET, token: spaced, now: NOW }).valid).toBe(true)
  })
})

describe('recovery codes', () => {
  it('generates the documented count, length and alphabet', () => {
    const codes = generateRecoveryCodes()

    expect(codes).toHaveLength(RECOVERY_CODE_COUNT)
    expect(new Set(codes).size).toBe(RECOVERY_CODE_COUNT)
    for (const code of codes) {
      expect(code).toHaveLength(RECOVERY_CODE_LENGTH)
      expect(code).toMatch(/^[A-Z2-9]+$/)
      expect(code).not.toMatch(/[IO01]/)
    }
  })

  it('formats for display and still hashes to the same value', () => {
    const [code] = generateRecoveryCodes(1)
    const formatted = formatRecoveryCode(code)
    const stored = hashRecoveryCode(code)

    expect(formatted).toBe(code.match(/.{1,4}/g)?.join('-'))
    expect(verifyRecoveryCodeHash(formatted, stored)).toBe(true)
    expect(verifyRecoveryCodeHash(code.toLowerCase(), stored)).toBe(true)
  })

  it('uses a different salt for every code', () => {
    const first = hashRecoveryCode('ABCDEFGH23456789')
    const second = hashRecoveryCode('ABCDEFGH23456789')

    expect(first.salt).not.toBe(second.salt)
    expect(first.hash).not.toBe(second.hash)
  })

  it('rejects a wrong code and a tampered hash', () => {
    const [code] = generateRecoveryCodes(1)
    const stored = hashRecoveryCode(code)
    const tampered = { ...stored, hash: Buffer.alloc(32, 1).toString('base64') }

    expect(verifyRecoveryCodeHash('ABCDEFGH23456789', stored)).toBe(false)
    expect(verifyRecoveryCodeHash(code, tampered)).toBe(false)
    expect(verifyRecoveryCodeHash(code, { hash: 'nope', salt: stored.salt })).toBe(false)
  })

  it('distinguishes a recovery code from a six-digit token', () => {
    expect(looksLikeRecoveryCode('123456')).toBe(false)
    expect(looksLikeRecoveryCode('ABCD-EFGH-JKLM-NPQR')).toBe(true)
  })

  it('normalises case and dashes', () => {
    expect(normalizeRecoveryCode('abcd-efgh jklm')).toBe('ABCDEFGHJKLM')
  })
})

describe('authenticator secret encryption', () => {
  const env = { PAYLOAD_SECRET: 'unit-test-payload-secret-0123456789' }

  it('round-trips a secret and never stores it in plaintext', () => {
    const secret = generateTotpSecret()
    const encrypted = encryptTotpSecret(secret, env)

    expect(encrypted.startsWith('v1.')).toBe(true)
    expect(encrypted).not.toContain(secret)
    expect(decryptTotpSecret(encrypted, env)).toBe(secret)
  })

  it('fails closed when the ciphertext is tampered with', () => {
    const encrypted = encryptTotpSecret(generateTotpSecret(), env)
    const parts = encrypted.split('.')
    const bytes = Buffer.from(parts[3], 'base64')
    bytes[0] ^= 0xff
    parts[3] = bytes.toString('base64')

    expect(() => decryptTotpSecret(parts.join('.'), env)).toThrow(/decrypt/i)
  })

  it('fails closed under a different key', () => {
    const encrypted = encryptTotpSecret(generateTotpSecret(), env)

    expect(() =>
      decryptTotpSecret(encrypted, { PAYLOAD_SECRET: 'another-secret-value-0123456789' }),
    ).toThrow(/decrypt/i)
  })

  it('refuses to encrypt without key material', () => {
    expect(() => encryptTotpSecret(generateTotpSecret(), {})).toThrow(/PAYLOAD_SECRET/)
  })

  it('does not double-wrap an existing envelope', () => {
    const encrypted = encryptTotpSecret(generateTotpSecret(), env)

    expect(encryptTotpSecret(encrypted, env)).toBe(encrypted)
  })
})
