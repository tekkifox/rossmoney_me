import type { AdminViewServerProps } from 'payload'

import React from 'react'

import { TotpSettingsPanel } from './TotpSettingsPanel'

/**
 * The account-side screen for the second factor, at `/admin/totp`.
 *
 * The panel is a client component because the QR, the one-time recovery codes
 * and the code confirmation all happen after the page is already open. The
 * interactive work is in `TotpSettingsPanel`; this wrapper only resolves the
 * API prefix from the Payload config.
 */
export function TotpSettingsView({ initPageResult }: AdminViewServerProps) {
  const { config } = initPageResult.req.payload
  const apiBase = `${config.routes.api}/${config.admin.user}`

  return (
    <div className="gutter--left gutter--right">
      <h1>Two-factor authentication</h1>
      <p>
        Add an authenticator app as a second step after your password. The code is required
        whenever you sign in to this admin panel.
      </p>
      <TotpSettingsPanel apiBase={apiBase} />
    </div>
  )
}
