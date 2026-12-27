// @vitest-environment node
//
// The login path with and without a second factor, against a real Payload
// instance and the throwaway MongoDB from the test global setup. These are the
// assertions that matter for the security claim: a token exists only after the
// code was checked, and a lost factor never locks the operator out.
import type { Payload, PayloadRequest } from 'payload'
import { getPayload } from 'payload'
import { Secret, TOTP } from 'otpauth'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import { totpEndpoints } from '@/endpoints/totp'
import { encryptTotpSecret } from '@/utilities/totp/crypto'
import {
  TOTP_CODE_INVALID_MESSAGE,
  TOTP_CODE_REQUIRED_MESSAGE,
  TOTP_ENROLMENT_REQUIRED_MESSAGE,
  TOTP_LOCKED_MESSAGE,
} from '@/utilities/totp/messages'
import {
  confirmCredential,
  countUnusedRecoveryCodes,
  findCredential,
  replaceRecoveryCodes,
  savePendingSecret,
} from '@/utilities/totp/store'
import { generateRecoveryCodes, generateTotpSecret } from '@/utilities/totp/totp'
import { verifyUserCode } from '@/utilities/totp/verify'

const EMAIL = 'second-factor-login@example.com'
const PASSWORD = 'second-factor-login-password'
const OTHER_EMAIL = 'second-factor-unenrolled@example.com'

const PERIOD_MS = 30_000

let payload: Payload
let userId: number | string
let secret: string
let recoveryCodes: string[] = []
let replacementCodes: string[] = []
let previousPayloadSecret: string | undefined
let previousBreakGlass: string | undefined
let previousRequired: string | undefined

const restoreEnv = (name: string, value: string | undefined) => {
  if (value === undefined) {
    Reflect.deleteProperty(process.env, name)
  } else {
    process.env[name] = value
  }
}

const codeForStep = (totpSecret: string, step: number) =>
  TOTP.generate({
    digits: 6,
    period: 30,
    secret: Secret.fromBase32(totpSecret),
    timestamp: step * PERIOD_MS,
  })

const currentStep = () => Math.floor(Date.now() / PERIOD_MS)

const login = (email: string, password: string, totp?: string) =>
  payload.login({
    collection: 'users',
    data: { email, password } as { email: string; password: string },
    ...(totp ? { context: { totp } } : {}),
  })

const createUser = async (email: string) => {
  await payload.delete({ collection: 'users', where: { email: { equals: email } }, overrideAccess: true })
  return payload.create({
    collection: 'users',
    data: { email, password: PASSWORD },
    overrideAccess: true,
  })
}

/** Resets counters and the replay marker so each scenario starts clean. */
const resetCredentialState = async () => {
  const credential = await findCredential(payload, userId)
  expect(credential).not.toBeNull()

  await payload.db.updateOne({
    collection: 'totp-credentials',
    where: { id: { equals: credential!.id } },
    data: { failedAttempts: 0, lastFailedAt: null, lastUsedStep: null, lockedUntil: null },
  })
}

const callEndpoint = async (path: string, code: string) => {
  const endpoint = totpEndpoints.find((entry) => entry.path === path)
  if (!endpoint) {
    throw new Error(`No endpoint registered for ${path}`)
  }

  const user = await payload.findByID({
    collection: 'users',
    id: userId,
    depth: 0,
    overrideAccess: true,
  })

  const req = {
    context: {},
    data: { code },
    headers: new Headers(),
    payload,
    user,
  } as unknown as PayloadRequest

  const response = await endpoint.handler(req)
  const body = (await response.json()) as {
    errors?: Array<{ message: string }>
    recoveryCodes?: string[]
  }

  return { status: response.status, body }
}

const enrol = async () => {
  const existing = await findCredential(payload, userId)
  const credential = await savePendingSecret({
    payload,
    userId,
    encryptedSecret: encryptTotpSecret(secret),
    existing,
  })
  await confirmCredential({ payload, credential })
  recoveryCodes = await replaceRecoveryCodes({
    payload,
    userId,
    codes: generateRecoveryCodes(),
  })
}

describe('login with a second factor', () => {
  beforeAll(async () => {
    // The test process usually has no .env; the config falls back to a literal
    // Payload secret, but encryption reads the environment directly.
    previousPayloadSecret = process.env.PAYLOAD_SECRET
    process.env.PAYLOAD_SECRET ??= 'totp-integration-test-payload-secret'

    const { default: config } = await import('@/payload.config')
    payload = await getPayload({ config: await config })

    const user = await createUser(EMAIL)
    userId = user.id
    secret = generateTotpSecret()
  }, 120_000)

  afterEach(() => {
    restoreEnv('TOTP_BREAK_GLASS', previousBreakGlass)
    restoreEnv('TOTP_REQUIRED', previousRequired)
  })

  afterAll(async () => {
    await payload.delete({ collection: 'users', where: { email: { equals: EMAIL } }, overrideAccess: true })
    await payload.delete({
      collection: 'users',
      where: { email: { equals: OTHER_EMAIL } },
      overrideAccess: true,
    })

    restoreEnv('PAYLOAD_SECRET', previousPayloadSecret)

    await payload.destroy()
  })

  it('logs in exactly as before while the user has no enrolment', async () => {
    const result = await login(EMAIL, PASSWORD)

    expect(result.token).toBeTruthy()
    expect(result.user?.email).toBe(EMAIL)
  })

  it('refuses the password-only login once the factor is enrolled', async () => {
    await enrol()

    await expect(login(EMAIL, PASSWORD)).rejects.toThrow(TOTP_CODE_REQUIRED_MESSAGE)

    const credential = await findCredential(payload, userId)
    expect(credential?.confirmedAt).toBeTruthy()
    // A refused login is not a password failure and does not burn a code try.
    expect(credential?.failedAttempts ?? 0).toBe(0)
  })

  it('accepts the current authenticator code and issues a token', async () => {
    await resetCredentialState()

    const result = await login(EMAIL, PASSWORD, codeForStep(secret, currentStep()))

    expect(result.token).toBeTruthy()
    expect(result.user?.email).toBe(EMAIL)
  })

  it('refuses a code that was already used, even inside its window', async () => {
    await resetCredentialState()
    const code = codeForStep(secret, currentStep())

    await expect(login(EMAIL, PASSWORD, code)).resolves.toBeTruthy()
    await expect(login(EMAIL, PASSWORD, code)).rejects.toThrow(TOTP_CODE_INVALID_MESSAGE)
  })

  it('lets only one of two concurrent verifications claim the same code', async () => {
    await resetCredentialState()
    const credential = await findCredential(payload, userId)
    expect(credential).not.toBeNull()

    const step = currentStep()
    const code = codeForStep(secret, step)
    const now = step * PERIOD_MS

    // Both calls receive the same snapshot (lastUsedStep is null), which is
    // exactly what two requests that read the credential before either writes
    // would see. Only the conditional claim may let one of them through.
    const [first, second] = await Promise.all([
      verifyUserCode({ payload, credential: credential!, code, now }),
      verifyUserCode({ payload, credential: credential!, code, now }),
    ])

    const results = [first, second]
    expect(results.filter((result) => result.ok)).toHaveLength(1)
    expect(results.find((result) => !result.ok)).toEqual({ ok: false, reason: 'replayed' })

    const after = await findCredential(payload, userId)
    expect(after?.lastUsedStep).toBe(step)
    // The loser is refused by the claim, not by the failed-attempt counter.
    expect(after?.failedAttempts ?? 0).toBe(0)
  })

  it('counts a wrong code like a failed login', async () => {
    await resetCredentialState()

    await expect(login(EMAIL, PASSWORD, '000000')).rejects.toThrow(TOTP_CODE_INVALID_MESSAGE)

    const credential = await findCredential(payload, userId)
    expect(credential?.failedAttempts ?? 0).toBeGreaterThanOrEqual(1)
  })

  it('accepts a recovery code exactly once', async () => {
    await resetCredentialState()
    const recoveryCode = recoveryCodes[0]

    await expect(login(EMAIL, PASSWORD, recoveryCode)).resolves.toBeTruthy()
    await expect(login(EMAIL, PASSWORD, recoveryCode)).rejects.toThrow(TOTP_CODE_INVALID_MESSAGE)
  })

  it('locks the second factor after repeated wrong codes', async () => {
    await resetCredentialState()

    for (let attempt = 0; attempt < 5; attempt += 1) {
      await expect(login(EMAIL, PASSWORD, '000000')).rejects.toThrow(TOTP_CODE_INVALID_MESSAGE)
    }

    await expect(login(EMAIL, PASSWORD, codeForStep(secret, currentStep()))).rejects.toThrow(
      TOTP_LOCKED_MESSAGE,
    )
  })

  it('lets the break-glass switch through, and logs it', async () => {
    previousBreakGlass = process.env.TOTP_BREAK_GLASS
    process.env.TOTP_BREAK_GLASS = '1'

    const result = await login(EMAIL, PASSWORD)

    expect(result.token).toBeTruthy()
    expect(result.user?.email).toBe(EMAIL)
  })

  it('refuses an unenrolled user when TOTP_REQUIRED=1 is set', async () => {
    await createUser(OTHER_EMAIL)
    previousRequired = process.env.TOTP_REQUIRED
    process.env.TOTP_REQUIRED = '1'

    await expect(login(OTHER_EMAIL, PASSWORD)).rejects.toThrow(TOTP_ENROLMENT_REQUIRED_MESSAGE)
  })

  it('admits an unenrolled user under break-glass even when TOTP_REQUIRED=1 is set', async () => {
    previousRequired = process.env.TOTP_REQUIRED
    previousBreakGlass = process.env.TOTP_BREAK_GLASS
    process.env.TOTP_REQUIRED = '1'
    process.env.TOTP_BREAK_GLASS = '1'

    const result = await login(OTHER_EMAIL, PASSWORD)

    expect(result.token).toBeTruthy()
  })

  describe('management actions require the authenticator', () => {
    it('refuses to disable with a recovery code and leaves the factor enabled', async () => {
      await resetCredentialState()
      const before = await countUnusedRecoveryCodes(payload, userId)

      const result = await callEndpoint('/totp/disable', recoveryCodes[1])

      expect(result.status).toBe(400)
      expect(result.body.errors?.[0]?.message).toBe(
        'Enter the current code from your authenticator app.',
      )
      expect(await findCredential(payload, userId)).not.toBeNull()
      // Refused before verification, so the backup code is still usable.
      expect(await countUnusedRecoveryCodes(payload, userId)).toBe(before)
    })

    it('refuses to replace recovery codes with a recovery code', async () => {
      const before = await countUnusedRecoveryCodes(payload, userId)

      const result = await callEndpoint('/totp/recovery-codes', recoveryCodes[1])

      expect(result.status).toBe(400)
      expect(await countUnusedRecoveryCodes(payload, userId)).toBe(before)
    })

    it('still accepts that recovery code at login', async () => {
      await expect(login(EMAIL, PASSWORD, recoveryCodes[1])).resolves.toBeTruthy()
    })

    it('replaces the recovery codes with an authenticator code', async () => {
      await resetCredentialState()

      const result = await callEndpoint(
        '/totp/recovery-codes',
        codeForStep(secret, currentStep()),
      )

      expect(result.status).toBe(200)
      expect(result.body.recoveryCodes).toHaveLength(10)
      expect(result.body.recoveryCodes).not.toEqual(recoveryCodes)
      replacementCodes = result.body.recoveryCodes ?? []
      expect(await countUnusedRecoveryCodes(payload, userId)).toBe(10)
    })

    it('refuses to disable with one of the replacement recovery codes', async () => {
      await resetCredentialState()

      const result = await callEndpoint('/totp/disable', replacementCodes[0])

      expect(result.status).toBe(400)
      expect(await findCredential(payload, userId)).not.toBeNull()
    })

    it('disables with an authenticator code', async () => {
      await resetCredentialState()

      const result = await callEndpoint('/totp/disable', codeForStep(secret, currentStep()))

      expect(result.status).toBe(200)
      expect(result.body).toEqual({ enabled: false })
      expect(await findCredential(payload, userId)).toBeNull()
    })
  })
})
