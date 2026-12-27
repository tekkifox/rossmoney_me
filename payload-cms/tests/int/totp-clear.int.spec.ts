// @vitest-environment node
//
// The development (tsx) break-glass command, run as a developer would run it:
// a real child process against the throwaway database, first as a dry run and
// then with `--apply`. It also proves the command removes the recovery codes,
// not just the secret. The production-safe plain-Node command is covered by
// `totp-clear-standalone.int.spec.ts`.
import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { promisify } from 'node:util'

import type { Payload } from 'payload'
import { getPayload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { encryptTotpSecret } from '@/utilities/totp/crypto'
import {
  confirmCredential,
  countUnusedRecoveryCodes,
  findCredential,
  replaceRecoveryCodes,
  savePendingSecret,
} from '@/utilities/totp/store'
import { generateRecoveryCodes, generateTotpSecret } from '@/utilities/totp/totp'

const execFileAsync = promisify(execFile)

const EMAIL = 'clear-totp-command@example.com'
const PASSWORD = 'clear-totp-command-password'

let payload: Payload
let userId: number | string
let previousPayloadSecret: string | undefined

const runCommand = async (args: string[]) => {
  const tsx = join(process.cwd(), 'node_modules', '.bin', 'tsx')

  return execFileAsync(tsx, ['scripts/clear-totp.ts', ...args], {
    cwd: process.cwd(),
    env: { ...process.env },
    timeout: 90_000,
  })
}

describe('clear:totp:payload command (development)', () => {
  beforeAll(async () => {
    previousPayloadSecret = process.env.PAYLOAD_SECRET
    process.env.PAYLOAD_SECRET ??= 'totp-clear-command-test-secret'

    const { default: config } = await import('@/payload.config')
    payload = await getPayload({ config: await config })

    await payload.delete({ collection: 'users', where: { email: { equals: EMAIL } }, overrideAccess: true })
    const user = await payload.create({
      collection: 'users',
      data: { email: EMAIL, password: PASSWORD },
      overrideAccess: true,
    })
    userId = user.id

    const secret = generateTotpSecret()
    const credential = await savePendingSecret({
      payload,
      userId,
      encryptedSecret: encryptTotpSecret(secret),
      existing: null,
    })
    await confirmCredential({ payload, credential })
    await replaceRecoveryCodes({ payload, userId, codes: generateRecoveryCodes() })
  }, 120_000)

  afterAll(async () => {
    await payload.delete({ collection: 'users', where: { email: { equals: EMAIL } }, overrideAccess: true })
    if (previousPayloadSecret === undefined) {
      Reflect.deleteProperty(process.env, 'PAYLOAD_SECRET')
    } else {
      process.env.PAYLOAD_SECRET = previousPayloadSecret
    }
    await payload.destroy()
  })

  it('reports the enrolment without changing it by default', async () => {
    const { stdout } = await runCommand(['--email', EMAIL])

    expect(stdout).toContain('Enrolment: confirmed')
    expect(stdout).toContain('Dry run')
    expect(await findCredential(payload, userId)).not.toBeNull()
  })

  it('clears the secret, the counters and every recovery code with --apply', async () => {
    const { stdout } = await runCommand(['--email', EMAIL, '--apply'])

    expect(stdout).toContain('Cleared the second factor')
    expect(await findCredential(payload, userId)).toBeNull()
    expect(await countUnusedRecoveryCodes(payload, userId)).toBe(0)
  })

  it('is safe to run again when the factor is already cleared', async () => {
    const { stdout } = await runCommand(['--email', EMAIL, '--apply'])

    expect(stdout).toContain('Enrolment: none')
    expect(stdout).toContain('Cleared the second factor')
  })
})
