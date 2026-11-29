/**
 * Public, stable login messages.
 *
 * They are shared by the server gate, the REST endpoints and the admin login
 * form, which matches on the exact strings to decide whether to reveal the
 * authenticator field. They are part of the wire contract: do not translate or
 * reword them without updating `components/admin/TotpLoginForm.tsx`.
 */
export const TOTP_CODE_REQUIRED_MESSAGE = 'TOTP code required'
export const TOTP_CODE_INVALID_MESSAGE = 'Invalid authenticator code'
export const TOTP_ENROLMENT_REQUIRED_MESSAGE = 'TOTP enrolment required'
export const TOTP_LOCKED_MESSAGE = 'Too many failed authenticator codes. Try again later.'
export const TOTP_UNAVAILABLE_MESSAGE = 'Authenticator verification is unavailable.'
export const TOTP_CODE_REPLAYED_MESSAGE = 'That code has already been used. Wait for the next code.'
