/**
 * Admin endpoints for the second factor, mounted on the `users` collection.
 *
 * | Method | Path                          | Purpose                                    |
 * | ------ | ----------------------------- | ------------------------------------------ |
 * | POST   | /api/users/totp/setup         | Start an enrolment; returns QR + manual key|
 * | POST   | /api/users/totp/confirm       | Activate with a code; returns recovery codes|
 * | POST   | /api/users/totp/recovery-codes| Replace the recovery codes                 |
 * | POST   | /api/users/totp/disable       | Remove the second factor                   |
 * | GET    | /api/users/totp/status        | Enrolment state, never secret material     |
 *
 * Every handler requires a signed-in user and acts only on that user. The
 * authenticator secret leaves the server exactly once, in the setup response,
 * to the user who is enrolling. Nothing here logs a code or a secret.
 */

import QRCode from 'qrcode'
import { addDataAndFileToRequest, APIError, type Endpoint, type PayloadRequest } from 'payload'

import { buildTotpUri, generateRecoveryCodes, generateTotpSecret, TOTP_DIGITS, TOTP_PERIOD_SECONDS } from '@/utilities/totp/totp'
import { canEncryptTotpSecrets, decryptTotpSecret, encryptTotpSecret } from '@/utilities/totp/crypto'
import { totpIssuer, totpRequiredForEveryone } from '@/utilities/totp/config'
import {
  clearTotpForUser,
  confirmCredential,
  countUnusedRecoveryCodes,
  findCredential,
  savePendingSecret,
  replaceRecoveryCodes,
} from '@/utilities/totp/store'
import {
  TOTP_CODE_INVALID_MESSAGE,
  TOTP_CODE_REPLAYED_MESSAGE,
  TOTP_LOCKED_MESSAGE,
  TOTP_UNAVAILABLE_MESSAGE,
} from '@/utilities/totp/messages'
import { looksLikeRecoveryCode, verifyTotpCode } from '@/utilities/totp/totp'
import { verifyUserCode } from '@/utilities/totp/verify'

const noStore = { 'Cache-Control': 'private, no-store' }

const json = (body: Record<string, unknown>, status = 200): Response =>
  Response.json(body, { status, headers: noStore })

const fail = (message: string, status = 400): Response =>
  json({ errors: [{ message }] }, status)

const requireUser = (req: PayloadRequest) => {
  if (!req.user) {
    throw new APIError('Unauthorized', 401, null, true)
  }
  return req.user
}

/** Custom endpoints are not body-parsed for us; internal ones are. */
const readBody = async (req: PayloadRequest): Promise<Record<string, unknown>> => {
  if (req.data && typeof req.data === 'object') {
    return req.data as Record<string, unknown>
  }
  await addDataAndFileToRequest(req)
  return (req.data as Record<string, unknown> | undefined) ?? {}
}

const setupTotp: Endpoint['handler'] = async (req) => {
  const user = requireUser(req)
  const payload = req.payload

  if (!canEncryptTotpSecrets()) {
    return fail(TOTP_UNAVAILABLE_MESSAGE, 503)
  }

  const existing = await findCredential(payload, user.id)
  if (existing?.confirmedAt) {
    return fail('Two-factor authentication is already enabled for this user.', 409)
  }

  const secret = generateTotpSecret()
  await savePendingSecret({
    payload,
    userId: user.id,
    encryptedSecret: encryptTotpSecret(secret),
    existing,
  })

  const label = typeof user.email === 'string' ? user.email : String(user.id)
  const otpauthUri = buildTotpUri({ secret, label, issuer: totpIssuer() })

  let qrCodeDataUrl: string
  try {
    qrCodeDataUrl = await QRCode.toDataURL(otpauthUri, {
      errorCorrectionLevel: 'M',
      margin: 1,
      width: 256,
    })
  } catch {
    return fail('Could not render the enrolment QR code.', 500)
  }

  return json({
    otpauthUri,
    qrCodeDataUrl,
    manualKey: secret,
    digits: TOTP_DIGITS,
    period: TOTP_PERIOD_SECONDS,
  })
}

const confirmTotp: Endpoint['handler'] = async (req) => {
  const user = requireUser(req)
  const payload = req.payload
  const body = await readBody(req)
  const code = typeof body.code === 'string' ? body.code : ''

  const credential = await findCredential(payload, user.id)
  if (!credential) {
    return fail('Start the enrolment before confirming a code.', 400)
  }
  if (credential.confirmedAt) {
    return fail('Two-factor authentication is already enabled for this user.', 409)
  }

  let secret: string
  try {
    secret = decryptTotpSecret(credential.secret)
  } catch {
    return fail(TOTP_UNAVAILABLE_MESSAGE, 503)
  }

  const verification = verifyTotpCode({
    secret,
    token: code,
    lastUsedStep: credential.lastUsedStep ?? null,
  })

  if (!verification.valid) {
    return fail('That code did not match. Check the time on your device and try the current code.', 422)
  }

  await confirmCredential({ payload, credential })
  const recoveryCodes = await replaceRecoveryCodes({
    payload,
    userId: user.id,
    codes: generateRecoveryCodes(),
  })

  return json({ enabled: true, recoveryCodes })
}

/**
 * A management action needs a current **authenticator** code so a hijacked
 * session cannot rotate or remove the factor.
 *
 * A recovery code proves a way back into a session, not ownership of the
 * device, so it is accepted at login only. When one is submitted here it is
 * refused before verification, which also means the refusal does not burn the
 * user's remaining backup code; the `method` check below stays as a second
 * line of defence.
 */
const verifyManagementCode = async (req: PayloadRequest): Promise<Response | null> => {
  const user = requireUser(req)
  const body = await readBody(req)
  const code = typeof body.code === 'string' ? body.code : ''

  const credential = await findCredential(req.payload, user.id)
  if (!credential?.confirmedAt) {
    return fail('Two-factor authentication is not enabled for this user.', 400)
  }

  if (looksLikeRecoveryCode(code)) {
    return fail('Enter the current code from your authenticator app.', 400)
  }

  const result = await verifyUserCode({ payload: req.payload, credential, code })
  if (result.ok) {
    if (result.method !== 'authenticator') {
      return fail('Enter the current code from your authenticator app.', 400)
    }
    return null
  }

  if (result.reason === 'locked') {
    return fail(TOTP_LOCKED_MESSAGE, 401)
  }
  if (result.reason === 'invalid') {
    return fail(TOTP_CODE_INVALID_MESSAGE, 422)
  }
  if (result.reason === 'replayed') {
    return fail(TOTP_CODE_REPLAYED_MESSAGE, 422)
  }
  return fail(TOTP_UNAVAILABLE_MESSAGE, 503)
}

const regenerateRecoveryCodes: Endpoint['handler'] = async (req) => {
  const rejection = await verifyManagementCode(req)
  if (rejection) {
    return rejection
  }

  const user = requireUser(req)
  const recoveryCodes = await replaceRecoveryCodes({
    payload: req.payload,
    userId: user.id,
    codes: generateRecoveryCodes(),
  })

  return json({ recoveryCodes })
}

const disableTotp: Endpoint['handler'] = async (req) => {
  const rejection = await verifyManagementCode(req)
  if (rejection) {
    return rejection
  }

  const user = requireUser(req)
  await clearTotpForUser(req.payload, user.id)
  req.payload.logger.warn(`[totp] second factor disabled by user ${String(user.id)}`)

  return json({ enabled: false })
}

const totpStatus: Endpoint['handler'] = async (req) => {
  const user = requireUser(req)
  const credential = await findCredential(req.payload, user.id)
  const enabled = Boolean(credential?.confirmedAt)
  const recoveryCodesRemaining = enabled
    ? await countUnusedRecoveryCodes(req.payload, user.id)
    : 0

  return json({
    enabled,
    recoveryCodesRemaining,
    required: totpRequiredForEveryone(),
  })
}

export const totpEndpoints: Endpoint[] = [
  { path: '/totp/setup', method: 'post', handler: setupTotp },
  { path: '/totp/confirm', method: 'post', handler: confirmTotp },
  { path: '/totp/recovery-codes', method: 'post', handler: regenerateRecoveryCodes },
  { path: '/totp/disable', method: 'post', handler: disableTotp },
  { path: '/totp/status', method: 'get', handler: totpStatus },
]
