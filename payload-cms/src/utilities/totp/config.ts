/**
 * Environment switches for the admin second factor.
 *
 * Both are read at request time, not at module load, so a test can set them
 * without re-importing the config and an operator can flip them with a restart.
 * Only the exact value `1` enables a switch: a half-copied `true` in a
 * deployment file must not silently weaken (or harden) the login.
 */

type Env = Record<string, string | undefined>

/**
 * Break-glass: skip the second factor at the login boundary.
 *
 * This exists so the operator can never be locked out of their own CMS. It is
 * deliberately loud: every skipped verification writes a `warn` line naming the
 * user id, so an audit of the log shows the window in which it was on. It does
 * not touch stored TOTP state, so turning it off restores the second factor
 * exactly as it was.
 */
export const totpBreakGlassEnabled = (env: Env = process.env): boolean =>
  env.TOTP_BREAK_GLASS === '1'

/**
 * Require every admin to have a second factor. Off unless explicitly set.
 *
 * A user without an enrolled authenticator is refused at login while this is
 * on. Bootstrap a new admin with `TOTP_BREAK_GLASS=1`, enrol at
 * `/admin/totp`, then unset it; the CLI clear command undoes an enrolment.
 */
export const totpRequiredForEveryone = (env: Env = process.env): boolean =>
  env.TOTP_REQUIRED === '1'

/** Issuer shown in authenticator apps. */
export const totpIssuer = (env: Env = process.env): string =>
  env.TOTP_ISSUER?.trim() || 'Ross Money CMS'
