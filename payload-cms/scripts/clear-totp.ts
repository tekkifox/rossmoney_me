#!/usr/bin/env node
/**
 * Development-only break-glass command for a lost authenticator.
 *
 * The production container does not run this file: it imports the Payload
 * config, which imports `next`, and the standalone image prunes `next`, so tsx
 * fails with `ERR_MODULE_NOT_FOUND: .../next/cache`. Use the plain-Node
 * `scripts/clear-totp.mjs` (`clear:totp`) there; this tsx variant stays useful
 * in a development checkout because it goes through Payload's local API.
 *
 * Removes the encrypted secret, the replay/attempt counters and every recovery
 * code, and clears Payload's password lockout for that account so the operator
 * can sign in with the password again. It never touches the password itself and
 * never prints the secret or a code.
 *
 * Usage (from the repository root):
 *   pnpm --filter payload-cms run clear:totp:payload -- --email admin@example.com
 *   pnpm --filter payload-cms run clear:totp:payload -- --email admin@example.com --apply
 *   pnpm --filter payload-cms run clear:totp:payload -- --id 665f... --apply
 *
 * The default is a dry run. `--apply` deletes. Set the same database variables
 * the CMS uses (`MONGODB_URI`/`DATABASE_URL`, `PAYLOAD_SECRET`, and
 * `TOTP_ENCRYPTION_KEY` when it is configured) before running it. Safe to run
 * more than once: a user with no enrolment is reported, not treated as an error.
 */
import 'dotenv/config'

import { getPayload } from 'payload'

import config from '../src/payload.config'
import {
  clearTotpForUser,
  countUnusedRecoveryCodes,
  findCredential,
} from '../src/utilities/totp/store'

type Options = { apply: boolean; email?: string; id?: string }

function printUsage() {
  console.log(`Usage: pnpm --filter payload-cms run clear:totp:payload -- (--email <address> | --id <id>) [--apply]

  --email <address>  The user to clear, by email address.
  --id <id>          The user to clear, by document id.
  --apply            Delete the enrolment. Without it this is a dry run.
`)
}

function parseArgs(argv: string[]): Options | null {
  const options: Options = { apply: false }

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]

    switch (arg) {
      case '--':
        // pnpm forwards the separator itself; ignore it.
        break
      case '--apply':
        options.apply = true
        break
      case '--email':
        options.email = argv[index + 1]
        index += 1
        break
      case '--id':
        options.id = argv[index + 1]
        index += 1
        break
      case '--help':
      case '-h':
        printUsage()
        return null
      default:
        throw new Error(`Unknown argument: ${arg}`)
    }
  }

  if (!options.email && !options.id) {
    throw new Error('Provide --email or --id (see --help).')
  }
  if (options.email && options.id) {
    throw new Error('Choose either --email or --id, not both.')
  }

  return options
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  if (!options) {
    return
  }

  const payload = await getPayload({ config })

  try {
    const result = await payload.find({
      collection: 'users',
      depth: 0,
      limit: 2,
      overrideAccess: true,
      pagination: false,
      where: options.email
        ? { email: { equals: options.email.trim().toLowerCase() } }
        : { id: { equals: options.id } },
    })

    if (result.docs.length === 0) {
      console.error('No user matched. Nothing was changed.')
      process.exitCode = 1
      return
    }
    if (result.docs.length > 1) {
      console.error('More than one user matched; use --id. Nothing was changed.')
      process.exitCode = 1
      return
    }

    const user = result.docs[0]
    const credential = await findCredential(payload, user.id)
    const recoveryCodes = credential?.confirmedAt
      ? await countUnusedRecoveryCodes(payload, user.id)
      : 0

    console.log(`User: ${String(user.email ?? user.id)} (${String(user.id)})`)
    console.log(
      credential
        ? `Enrolment: ${credential.confirmedAt ? 'confirmed' : 'pending'}; recovery codes unused: ${recoveryCodes}`
        : 'Enrolment: none',
    )
    console.log(
      `Password lockout: loginAttempts=${String(user.loginAttempts ?? 0)} lockUntil=${String(user.lockUntil ?? 'none')}`,
    )

    if (!options.apply) {
      console.log('\nDry run. Re-run with --apply to clear the second factor.')
      return
    }

    await clearTotpForUser(payload, user.id)
    await payload.update({
      collection: 'users',
      id: user.id,
      data: { loginAttempts: 0, lockUntil: null },
      overrideAccess: true,
    })

    console.log('\nCleared the second factor and the password lockout for this user.')
  } finally {
    await payload.destroy?.()
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
})
