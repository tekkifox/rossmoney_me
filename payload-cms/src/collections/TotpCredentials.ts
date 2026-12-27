import type { CollectionConfig } from 'payload'

/**
 * One authenticator enrolment per admin.
 *
 * This collection is the reason the credential never sits on the `users`
 * document: Payload's login, refresh and logout write the user document they
 * read when the request started, so a counter kept next to the password could
 * be restored by a second session. Keeping the secret, the replay counter and
 * the failure counter in their own document avoids that entirely.
 *
 * Every REST/GraphQL operation is refused, including for a signed-in admin; the
 * collection is hidden from the admin UI. Only server code using the local API
 * (`overrideAccess` default true) and the CLI command touch it.
 */
export const TotpCredentials: CollectionConfig = {
  slug: 'totp-credentials',
  admin: {
    hidden: true,
    useAsTitle: 'user',
  },
  access: {
    create: () => false,
    delete: () => false,
    read: () => false,
    update: () => false,
  },
  graphQL: {
    disableMutations: true,
    disableQueries: true,
  },
  fields: [
    {
      name: 'user',
      type: 'relationship',
      relationTo: 'users',
      required: true,
      unique: true,
      index: true,
    },
    {
      /** AES-256-GCM envelope, never base32 plaintext. See utilities/totp/crypto.ts. */
      name: 'secret',
      type: 'text',
      required: true,
    },
    {
      /** Set when the first code is confirmed; before that the enrolment is pending. */
      name: 'confirmedAt',
      type: 'date',
    },
    {
      /** Highest accepted TOTP step, so a code cannot be replayed inside its drift window. */
      name: 'lastUsedStep',
      type: 'number',
    },
    {
      name: 'failedAttempts',
      type: 'number',
      defaultValue: 0,
    },
    {
      name: 'lastFailedAt',
      type: 'date',
    },
    {
      /** TOTP-only lockout, independent of Payload's password lock. */
      name: 'lockedUntil',
      type: 'date',
    },
  ],
  timestamps: true,
}
