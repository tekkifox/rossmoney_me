import { getPayload } from 'payload'

import config from '../../src/payload.config.js'
import { clearTotpForUser } from '../../src/utilities/totp/store'

export const totpTestUser = {
  email: 'totp-e2e@payloadcms.com',
  password: 'totp-e2e-password',
}

/**
 * Seeds the account the two-factor spec enrols. Unlike the shared admin user it
 * starts with no second factor, so the spec owns its complete enrolment state.
 */
export async function seedTotpTestUser(): Promise<void> {
  const payload = await getPayload({ config })

  await payload.delete({
    collection: 'users',
    where: { email: { equals: totpTestUser.email } },
  })

  await payload.create({
    collection: 'users',
    data: totpTestUser,
  })
}

/** Removes the user and anything the enrolment wrote for it. */
export async function cleanupTotpTestUser(): Promise<void> {
  const payload = await getPayload({ config })

  const users = await payload.find({
    collection: 'users',
    where: { email: { equals: totpTestUser.email } },
    limit: 1,
    overrideAccess: true,
  })

  for (const user of users.docs) {
    await clearTotpForUser(payload, user.id)
  }

  await payload.delete({
    collection: 'users',
    where: { email: { equals: totpTestUser.email } },
  })
}
