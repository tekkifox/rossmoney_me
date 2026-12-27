import type { CollectionConfig } from 'payload'

/**
 * Recovery codes, one document each.
 *
 * A separate document per code makes "use once" a single conditional update
 * (`usedAt` still null), so two requests that race with the same code cannot
 * both succeed. Only a salted SHA-256 hash of the code is stored; the plaintext
 * is returned to the enrolling user exactly once and never written anywhere.
 *
 * Access is refused for every REST/GraphQL operation, like `totp-credentials`.
 */
export const TotpRecoveryCodes: CollectionConfig = {
  slug: 'totp-recovery-codes',
  admin: {
    hidden: true,
    useAsTitle: 'id',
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
      index: true,
    },
    {
      name: 'codeHash',
      type: 'text',
      required: true,
    },
    {
      name: 'salt',
      type: 'text',
      required: true,
    },
    {
      /** Set exactly once, when the code is redeemed. */
      name: 'usedAt',
      type: 'date',
      index: true,
    },
  ],
  timestamps: true,
}
