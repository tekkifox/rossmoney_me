// @vitest-environment node
//
// The production break-glass command: `scripts/clear-totp.mjs`, run with plain
// Node and no Payload/Next import. It is exercised twice: through the normal
// development resolution, and from a directory that reproduces the standalone
// image's layout (the driver is only in pnpm's virtual store, with no top-level
// `mongodb` symlink), which is the case the old tsx command could not survive.
import { execFile } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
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

const PACKAGE_DIR = process.cwd()
const SCRIPT = join(PACKAGE_DIR, 'scripts', 'clear-totp.mjs')
const EMAIL = 'clear-totp-standalone@example.com'
const UNENROLLED_EMAIL = 'clear-totp-standalone-none@example.com'
const PASSWORD = 'clear-totp-standalone-password'
const RECOVERY_CODES = 10

let payload: Payload
let userId: number | string
let unenrolledUserId: number | string
let isolatedDir: string
let previousPayloadSecret: string | undefined

/**
 * A minimal copy of the script next to a `node_modules` that has only pnpm's
 * `.pnpm` store, mirroring the standalone image: normal `require('mongodb')`
 * fails and the script's fallback must find the driver there.
 */
const makeIsolatedLayout = (): string => {
  // pnpm keeps the virtual store at the workspace root in a checkout and under
  // payload-cms in the image; either location is fine for this simulation.
  const store = [
    join(PACKAGE_DIR, 'node_modules', '.pnpm'),
    join(PACKAGE_DIR, '..', 'node_modules', '.pnpm'),
  ].find((candidate) => existsSync(candidate))
  if (!store) {
    throw new Error('No pnpm virtual store found; install dependencies first.')
  }

  const dir = mkdtempSync(join(tmpdir(), 'clear-totp-standalone-'))
  mkdirSync(join(dir, 'scripts'))
  copyFileSync(SCRIPT, join(dir, 'scripts', 'clear-totp.mjs'))
  copyFileSync(join(PACKAGE_DIR, 'package.json'), join(dir, 'package.json'))
  mkdirSync(join(dir, 'node_modules'))
  symlinkSync(store, join(dir, 'node_modules', '.pnpm'), 'dir')
  return dir
}

const runCommand = async (args: string[], cwd = isolatedDir) => {
  return execFileAsync(process.execPath, [join(cwd, 'scripts', 'clear-totp.mjs'), ...args], {
    cwd,
    env: { ...process.env },
    timeout: 90_000,
  })
}

describe('clear-totp.mjs (production command)', () => {
  beforeAll(async () => {
    previousPayloadSecret = process.env.PAYLOAD_SECRET
    process.env.PAYLOAD_SECRET ??= 'totp-clear-standalone-test-secret'

    const { default: config } = await import('@/payload.config')
    payload = await getPayload({ config: await config })

    for (const email of [EMAIL, UNENROLLED_EMAIL]) {
      await payload.delete({ collection: 'users', where: { email: { equals: email } }, overrideAccess: true })
    }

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

    const unenrolled = await payload.create({
      collection: 'users',
      data: { email: UNENROLLED_EMAIL, password: PASSWORD },
      overrideAccess: true,
    })
    unenrolledUserId = unenrolled.id

    isolatedDir = makeIsolatedLayout()
  }, 120_000)

  afterAll(async () => {
    if (isolatedDir) {
      rmSync(isolatedDir, { recursive: true, force: true })
    }
    await payload.delete({ collection: 'users', where: { email: { in: [EMAIL, UNENROLLED_EMAIL] } }, overrideAccess: true })
    if (previousPayloadSecret === undefined) {
      Reflect.deleteProperty(process.env, 'PAYLOAD_SECRET')
    } else {
      process.env.PAYLOAD_SECRET = previousPayloadSecret
    }
    await payload.destroy()
  })

  it('imports nothing from the application, Payload or Next', () => {
    const source = readFileSync(SCRIPT, 'utf8')
    const staticImports = [...source.matchAll(/^\s*import\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/gm)].map(
      (match) => match[1],
    )

    expect(staticImports.length).toBeGreaterThan(0)
    for (const specifier of staticImports) {
      expect(specifier.startsWith('node:')).toBe(true)
    }
    expect(source).not.toMatch(/\b(?:from|import\s*\()\s*['"](?:next|payload)(?:\/|['"])/)
    expect(source).not.toMatch(/\brequire\s*\(\s*['"](?:next|payload)(?:\/|['"])/)
    expect(source).not.toMatch(/payload\.config/)
    // No application alias or source-relative import either: the point is that
    // the file depends on nothing the standalone image has to trace.
    expect(source).not.toMatch(/['"]@\//)
    expect(source).not.toMatch(/['"]\.\.\/src\//)
  })

  it('finds the driver with only the pnpm store and reports without changing anything', async () => {
    // The production image has no top-level `mongodb` link, exactly like this
    // isolated directory; the fallback must find the driver in the store.
    expect(() => readFileSync(join(isolatedDir, 'node_modules', 'mongodb', 'package.json'))).toThrow(
      /ENOENT/,
    )

    const { stdout } = await runCommand(['--email', EMAIL])

    expect(stdout).toContain('Enrolment: confirmed')
    expect(stdout).toContain(`recovery codes unused: ${RECOVERY_CODES}`)
    expect(stdout).toContain('Dry run')
    expect(await findCredential(payload, userId)).not.toBeNull()
    expect(await countUnusedRecoveryCodes(payload, userId)).toBe(RECOVERY_CODES)
  })

  it('clears the secret, the counters and every recovery code with --apply', async () => {
    await payload.db.updateOne({
      collection: 'users',
      where: { id: { equals: userId } },
      data: { loginAttempts: 4, lockUntil: new Date(Date.now() + 600_000).toISOString() },
    })

    const { stdout } = await runCommand(['--email', EMAIL, '--apply'])

    expect(stdout).toContain(
      `Deleted ${RECOVERY_CODES} recovery code(s) and 1 credential(s).`,
    )
    expect(stdout).toContain('Cleared the second factor')
    expect(await findCredential(payload, userId)).toBeNull()
    expect(await countUnusedRecoveryCodes(payload, userId)).toBe(0)

    const cleared = await payload.findByID({
      collection: 'users',
      id: userId,
      depth: 0,
      overrideAccess: true,
    })
    expect(cleared.loginAttempts ?? 0).toBe(0)
    expect(cleared.lockUntil ?? null).toBeNull()
  })

  it('is a no-op for a user with no factor', async () => {
    const { stdout } = await runCommand(['--email', UNENROLLED_EMAIL, '--apply'])

    expect(stdout).toContain('Enrolment: none')
    expect(stdout).toContain('Deleted 0 recovery code(s) and 0 credential(s).')
    expect(stdout).toContain('Cleared the second factor')
    expect(await findCredential(payload, unenrolledUserId)).toBeNull()
  })
})
