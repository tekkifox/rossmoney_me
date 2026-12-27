/**
 * Storage access for the admin second factor.
 *
 * Every read and write here uses the local API (or the adapter directly) so the
 * `totp-credentials` / `totp-recovery-codes` collections can stay closed to
 * REST, GraphQL and the admin UI. Nothing in this module returns plaintext
 * secrets except the recovery codes the enrolment flow shows once.
 */

import type { Payload } from 'payload'

import type { TotpCredential, TotpRecoveryCode } from '@/payload-types'

import { hashRecoveryCode, verifyRecoveryCodeHash } from './crypto'
import { formatRecoveryCode } from './totp'

export type CredentialDoc = TotpCredential
export type RecoveryCodeDoc = TotpRecoveryCode

/**
 * The Mongo adapter stores ids as strings; Payload's own type is wider, so the
 * local API is given the string form this deployment actually uses.
 */
const storageUserId = (id: number | string): string => id as string

const idOf = (value: unknown): number | string => {
  if (value && typeof value === 'object' && 'id' in value) {
    return (value as { id: number | string }).id
  }
  return value as number | string
}

export const findCredential = async (
  payload: Payload,
  userId: number | string,
): Promise<CredentialDoc | null> => {
  const result = await payload.find({
    collection: 'totp-credentials',
    depth: 0,
    limit: 1,
    overrideAccess: true,
    pagination: false,
    where: { user: { equals: userId } },
  })

  return (result.docs[0] as CredentialDoc | undefined) ?? null
}

export const findCredentialsById = async (
  payload: Payload,
  credentialId: number | string,
): Promise<CredentialDoc | null> => {
  const result = await payload.find({
    collection: 'totp-credentials',
    depth: 0,
    limit: 1,
    overrideAccess: true,
    pagination: false,
    where: { id: { equals: credentialId } },
  })

  return (result.docs[0] as CredentialDoc | undefined) ?? null
}

/**
 * Creates or replaces a pending enrolment. The previous secret and any pending
 * state are overwritten; a confirmed enrolment is never replaced here.
 */
export const savePendingSecret = async ({
  payload,
  userId,
  encryptedSecret,
  existing,
}: {
  payload: Payload
  userId: number | string
  encryptedSecret: string
  existing: CredentialDoc | null
}): Promise<CredentialDoc> => {
  if (existing) {
    const updated = await payload.update({
      collection: 'totp-credentials',
      id: existing.id,
      data: {
        secret: encryptedSecret,
        confirmedAt: null,
        lastUsedStep: null,
        failedAttempts: 0,
        lastFailedAt: null,
        lockedUntil: null,
      },
      overrideAccess: true,
    })
    return updated as unknown as CredentialDoc
  }

  const created = await payload.create({
    collection: 'totp-credentials',
    data: {
      user: storageUserId(userId),
      secret: encryptedSecret,
      failedAttempts: 0,
    },
    overrideAccess: true,
  })
  return created as unknown as CredentialDoc
}

/**
 * Confirms a pending enrolment.
 *
 * The confirming code is not recorded as used: it is the first proof that the
 * device works, and the user is already signed in. The first login with a code
 * then consumes that step, so the replay rule applies where it matters.
 */
export const confirmCredential = async ({
  payload,
  credential,
}: {
  payload: Payload
  credential: CredentialDoc
}): Promise<void> => {
  await payload.update({
    collection: 'totp-credentials',
    id: credential.id,
    data: {
      confirmedAt: new Date().toISOString(),
      lastUsedStep: null,
      failedAttempts: 0,
      lastFailedAt: null,
      lockedUntil: null,
    },
    overrideAccess: true,
  })
}

/** A successful login consumes the acccepted step so the code cannot be replayed. */
/**
 * Claims an accepted TOTP step, atomically.
 *
 * The read in `verifyUserCode` happened before this write, so an unconditional
 * `lastUsedStep = step` would let two logins that present the same code at the
 * same time both verify and both proceed. The update therefore only matches
 * while the stored step is absent, null, or older than the one being consumed;
 * MongoDB serialises the two writes and the loser's condition no longer holds.
 *
 * The Mongo adapter's `updateOne` uses `findOneAndUpdate` and **returns `null`
 * when the `where` matches nothing** (see
 * `@payloadcms/db-mongodb/dist/updateOne.js`), so a null result is a failed
 * claim. The returned document is also checked, so a future adapter that
 * returns the previous document instead of the new one cannot report a claim
 * that did not happen.
 *
 * Returns `true` only for the caller that actually consumed the step.
 */
export const consumeCredentialStep = async ({
  payload,
  credentialId,
  step,
}: {
  payload: Payload
  credentialId: number | string
  step: number
}): Promise<boolean> => {
  const updated = await payload.db.updateOne({
    collection: 'totp-credentials',
    where: {
      and: [
        { id: { equals: credentialId } },
        {
          or: [
            // A credential created but never used: the field is missing.
            { lastUsedStep: { exists: false } },
            // `confirmCredential` explicitly writes null, which MongoDB's
            // `$lt` does not match because null and numbers are different BSON
            // types. (An `equals: null` query also matches a missing field.)
            { lastUsedStep: { equals: null } },
            { lastUsedStep: { less_than: step } },
          ],
        },
      ],
    },
    data: {
      failedAttempts: 0,
      lastFailedAt: null,
      lastUsedStep: step,
      lockedUntil: null,
    },
  })

  const claimedStep = (updated as unknown as CredentialDoc | null)?.lastUsedStep
  return typeof claimedStep === 'number' && claimedStep >= step
}

export const totpLockSettings = (payload: Payload): { maxAttempts: number; lockTimeMs: number } => {
  const auth = payload.collections.users?.config?.auth
  return {
    maxAttempts: auth?.maxLoginAttempts && auth.maxLoginAttempts > 0 ? auth.maxLoginAttempts : 5,
    lockTimeMs: auth?.lockTime && auth.lockTime > 0 ? auth.lockTime : 10 * 60 * 1000,
  }
}

export const isCredentialLocked = (credential: CredentialDoc, now = Date.now()): boolean => {
  if (!credential.lockedUntil) {
    return false
  }
  const until = new Date(credential.lockedUntil).getTime()
  return Number.isFinite(until) && until > now
}

/**
 * Clears an expired lock before an attempt is checked, so the next mistake
 * starts a fresh budget instead of re-locking immediately.
 */
export const clearExpiredLock = async (
  payload: Payload,
  credential: CredentialDoc,
  now = Date.now(),
): Promise<CredentialDoc> => {
  if (!credential.lockedUntil) {
    return credential
  }
  const until = new Date(credential.lockedUntil).getTime()
  if (Number.isFinite(until) && until > now) {
    return credential
  }

  const updated = await payload.db.updateOne({
    collection: 'totp-credentials',
    where: { id: { equals: credential.id } },
    data: { failedAttempts: 0, lockedUntil: null },
  })

  return (updated as unknown as CredentialDoc | null) ?? {
    ...credential,
    failedAttempts: 0,
    lockedUntil: null,
  }
}

/**
 * Counts one wrong code and locks the second factor for `lockTime` once the
 * collection's `maxLoginAttempts` is reached. Mirrors Payload's own password
 * counter: the increment is atomic, runs outside the login transaction (so a
 * rolled-back login cannot undo it) and is cleared by a correct code.
 */
export const resetCredentialFailures = async (
  payload: Payload,
  credentialId: number | string,
): Promise<void> => {
  await payload.db.updateOne({
    collection: 'totp-credentials',
    where: { id: { equals: credentialId } },
    data: { failedAttempts: 0, lastFailedAt: null, lockedUntil: null },
  })
}

export const registerFailedCode = async ({
  payload,
  credential,
  now = Date.now(),
}: {
  payload: Payload
  credential: CredentialDoc
  now?: number
}): Promise<void> => {
  const { maxAttempts, lockTimeMs } = totpLockSettings(payload)
  const nextAttempts = (credential.failedAttempts ?? 0) + 1

  const data: Record<string, unknown> = {
    failedAttempts: { $inc: 1 },
    lastFailedAt: new Date(now).toISOString(),
  }

  if (nextAttempts >= maxAttempts) {
    data.lockedUntil = new Date(now + lockTimeMs).toISOString()
  }

  await payload.db.updateOne({
    collection: 'totp-credentials',
    where: { id: { equals: credential.id } },
    data,
  })
}

export const listUnusedRecoveryCodes = async (
  payload: Payload,
  userId: number | string,
): Promise<RecoveryCodeDoc[]> => {
  const result = await payload.find({
    collection: 'totp-recovery-codes',
    depth: 0,
    limit: 100,
    overrideAccess: true,
    pagination: false,
    where: {
      and: [{ user: { equals: userId } }, { usedAt: { exists: false } }],
    },
  })

  return result.docs as RecoveryCodeDoc[]
}

export const countUnusedRecoveryCodes = async (
  payload: Payload,
  userId: number | string,
): Promise<number> => {
  const result = await payload.count({
    collection: 'totp-recovery-codes',
    overrideAccess: true,
    where: {
      and: [{ user: { equals: userId } }, { usedAt: { exists: false } }],
    },
  })

  return result.totalDocs
}

/**
 * Replaces every recovery code for a user with a fresh set. Returns the
 * plaintext codes, which the caller shows exactly once.
 */
export const replaceRecoveryCodes = async ({
  payload,
  userId,
  codes,
}: {
  payload: Payload
  userId: number | string
  codes: string[]
}): Promise<string[]> => {
  await payload.delete({
    collection: 'totp-recovery-codes',
    overrideAccess: true,
    where: { user: { equals: userId } },
  })

  for (const code of codes) {
    const { hash, salt } = hashRecoveryCode(code)
    await payload.create({
      collection: 'totp-recovery-codes',
      data: {
        user: storageUserId(userId),
        codeHash: hash,
        salt,
      },
      overrideAccess: true,
    })
  }

  return codes.map(formatRecoveryCode)
}

/**
 * Uses one recovery code, atomically: the update only matches a code whose
 * `usedAt` is still unset, so two requests racing with the same code cannot both
 * win.
 */
export const consumeMatchingRecoveryCode = async ({
  payload,
  userId,
  code,
  now = new Date(),
}: {
  payload: Payload
  userId: number | string
  code: string
  now?: Date
}): Promise<boolean> => {
  const codes = await listUnusedRecoveryCodes(payload, userId)

  for (const candidate of codes) {
    if (!verifyRecoveryCodeHash(code, { hash: candidate.codeHash, salt: candidate.salt })) {
      continue
    }

    try {
      const updated = await payload.db.updateOne({
        collection: 'totp-recovery-codes',
        where: {
          and: [{ id: { equals: candidate.id } }, { usedAt: { exists: false } }],
        },
        data: { usedAt: now.toISOString() },
      })

      return Boolean(updated && (updated as unknown as RecoveryCodeDoc).usedAt)
    } catch {
      return false
    }
  }

  return false
}

/** Removes an enrolment and every recovery code. Used by disable and the CLI. */
export const clearTotpForUser = async (
  payload: Payload,
  userId: number | string,
): Promise<void> => {
  await payload.delete({
    collection: 'totp-recovery-codes',
    overrideAccess: true,
    where: { user: { equals: userId } },
  })
  await payload.delete({
    collection: 'totp-credentials',
    overrideAccess: true,
    where: { user: { equals: userId } },
  })
}

export const credentialUserId = (credential: CredentialDoc): number | string =>
  idOf(credential.user)
