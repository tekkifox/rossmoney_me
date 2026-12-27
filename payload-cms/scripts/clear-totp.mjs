#!/usr/bin/env node
/**
 * Break-glass for a lost authenticator: clear one user's second factor.
 *
 * This is the copy that runs in the production container. It is plain Node and
 * talks to MongoDB through the driver the CMS already ships; it must not import
 * the Payload config or `next`. The production image is a Next.js standalone
 * build, so `next` is pruned and the tsx command
 * (`scripts/clear-totp.ts`, kept for development) fails with
 * `ERR_MODULE_NOT_FOUND: .../next/cache` there. Keep this file free of
 * application imports: `tests/int/totp-clear-standalone.int.spec.ts` pins it.
 *
 * It removes the credential document, every recovery code and Payload's
 * password lockout for that account, so the operator can sign in with the
 * password again. It never touches the password and never prints a secret.
 *
 * Usage inside the production container:
 *   node /app/payload-cms/scripts/clear-totp.mjs --email admin@example.com
 *   node /app/payload-cms/scripts/clear-totp.mjs --email admin@example.com --apply
 *   node /app/payload-cms/scripts/clear-totp.mjs --id 665f... --apply
 *
 * From a development checkout:
 *   pnpm --filter payload-cms run clear:totp -- --email admin@example.com --apply
 *
 * The default is a dry run. `--apply` deletes. It reads the same database
 * variables as the CMS (`MONGODB_URI` or `DATABASE_URL`). Safe to run more
 * than once: a user with no enrolment is reported, not treated as an error.
 */
import { createRequire } from 'node:module'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
const PACKAGE_DIR = resolve(SCRIPT_DIR, '..')

const require = createRequire(import.meta.url)
// Development checkouts keep the database URI in `.env`; the production image
// has no dotenv and gets the value from the container environment instead.
try {
  require('dotenv/config')
} catch (error) {
  if (error?.code !== 'MODULE_NOT_FOUND') {
    throw error
  }
}

const URI = (
  process.env.MONGODB_URI ||
  process.env.DATABASE_URL ||
  process.env.DEV_MONGO_URI ||
  ''
).trim()

/**
 * The standalone image keeps the app's packages in pnpm's virtual store but
 * only links the ones the server bundle traced, so `require('mongodb')` fails
 * there even though the driver is present. Try normal resolution first (a
 * development checkout) and then the store that ships with the image.
 */
function loadMongodb() {
  try {
    return require(require.resolve('mongodb'))
  } catch (error) {
    if (error?.code !== 'MODULE_NOT_FOUND') {
      throw error
    }
  }

  const stores = [
    join(PACKAGE_DIR, 'node_modules', '.pnpm'),
    join(PACKAGE_DIR, '..', 'node_modules', '.pnpm'),
  ]

  for (const store of stores) {
    const driver = findDriver(store, declaredMongodbVersion())
    if (driver) {
      return require(driver)
    }
  }

  throw new Error(
    'Could not load the mongodb driver. Run this from payload-cms, or use the pnpm command in a development checkout.',
  )
}

function declaredMongodbVersion() {
  try {
    const manifest = JSON.parse(readFileSync(join(PACKAGE_DIR, 'package.json'), 'utf8'))
    return manifest?.dependencies?.mongodb ?? null
  } catch {
    return null
  }
}

function findDriver(store, preferredVersion) {
  if (!existsSync(store)) {
    return null
  }

  const candidates = readdirSync(store).filter((entry) => entry.startsWith('mongodb@'))
  const preferred = preferredVersion ? `mongodb@${preferredVersion}` : null
  candidates.sort((left, right) => {
    if (left === preferred) return -1
    if (right === preferred) return 1
    return left.localeCompare(right, undefined, { numeric: true })
  })

  for (const entry of candidates) {
    const driver = join(store, entry, 'node_modules', 'mongodb')
    if (existsSync(join(driver, 'package.json'))) {
      return driver
    }
  }

  return null
}

function printUsage() {
  console.log(`Usage: clear-totp.mjs (--email <address> | --id <id>) [--apply]

  --email <address>  The user to clear, by email address.
  --id <id>          The user to clear, by document id.
  --apply            Delete the enrolment. Without it this is a dry run.
`)
}

function parseArgs(argv) {
  const options = { apply: false }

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

const isObjectId = (value) => /^[0-9a-f]{24}$/i.test(value)

function userFilter(id, ObjectId) {
  // The Mongo adapter may store the primary key as an ObjectId or as a string,
  // so accept either form and let MongoDB match the one this database uses.
  const values = [id]
  if (isObjectId(id) && typeof id === 'string') {
    values.push(new ObjectId(id))
  }
  return { _id: { $in: values } }
}

function relationshipFilter(user, ObjectId) {
  const values = [user._id]
  const stringId = String(user._id)
  if (!values.includes(stringId)) {
    values.push(stringId)
  }
  if (isObjectId(stringId)) {
    values.push(new ObjectId(stringId))
  }
  return { user: { $in: values } }
}

function redact(value) {
  const text = String(value ?? 'unknown error')
  return URI ? text.split(URI).join('[redacted]') : text
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  if (!options) {
    return
  }
  if (!URI) {
    throw new Error('No MongoDB URI configured: set MONGODB_URI (or DATABASE_URL).')
  }

  const { MongoClient, ObjectId } = loadMongodb()
  const client = new MongoClient(URI, {
    appName: 'clear-totp',
    serverSelectionTimeoutMS: 15_000,
  })

  try {
    await client.connect()
    const db = client.db()
    const users = db.collection('users')
    const credentials = db.collection('totp-credentials')
    const recoveryCodes = db.collection('totp-recovery-codes')

    const filter = options.email
      ? { email: options.email.trim().toLowerCase() }
      : userFilter(options.id, ObjectId)

    const matches = await users.find(filter).limit(2).toArray()

    if (matches.length === 0) {
      console.error('No user matched. Nothing was changed.')
      process.exitCode = 1
      return
    }
    if (matches.length > 1) {
      console.error('More than one user matched; use --id. Nothing was changed.')
      process.exitCode = 1
      return
    }

    const user = matches[0]
    const related = relationshipFilter(user, ObjectId)
    const credential = await credentials.findOne(related)
    const unusedCodes = await recoveryCodes.countDocuments({
      ...related,
      $or: [{ usedAt: { $exists: false } }, { usedAt: null }],
    })

    console.log(`User: ${String(user.email ?? user._id)} (${String(user._id)})`)
    console.log(
      credential
        ? `Enrolment: ${credential.confirmedAt ? 'confirmed' : 'pending'}; recovery codes unused: ${unusedCodes}`
        : 'Enrolment: none',
    )
    console.log(
      `Password lockout: loginAttempts=${String(user.loginAttempts ?? 0)} lockUntil=${String(user.lockUntil ?? 'none')}`,
    )

    if (!options.apply) {
      console.log('\nDry run. Re-run with --apply to clear the second factor.')
      return
    }

    // Delete the recovery codes first, then the credential: a failure halfway
    // through leaves a credential with no codes (login still gated) rather than
    // recovery codes that can no longer be used because their credential says
    // the enrolment is gone.
    const deletedCodes = await recoveryCodes.deleteMany(related)
    const deletedCredentials = await credentials.deleteMany(related)
    await users.updateOne(userFilter(String(user._id), ObjectId), {
      $set: { loginAttempts: 0, lockUntil: null },
    })

    console.log(
      `\nDeleted ${deletedCodes.deletedCount} recovery code(s) and ${deletedCredentials.deletedCount} credential(s).`,
    )
    console.log('Cleared the second factor and the password lockout for this user.')
  } finally {
    await client.close().catch(() => undefined)
  }
}

main().catch((error) => {
  console.error(redact(error instanceof Error ? error.message : error))
  process.exitCode = 1
})
