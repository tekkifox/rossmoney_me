'use client'

import React from 'react'

import {
  TOTP_CODE_INVALID_MESSAGE,
  TOTP_CODE_REQUIRED_MESSAGE,
  TOTP_ENROLMENT_REQUIRED_MESSAGE,
  TOTP_LOCKED_MESSAGE,
  TOTP_UNAVAILABLE_MESSAGE,
} from '@/utilities/totp/messages'

type LoginResponse = {
  errors?: Array<{ message?: string }>
  message?: string
}

const friendlyMessage = (message: string | undefined): string => {
  switch (message) {
    case TOTP_CODE_REQUIRED_MESSAGE:
      return 'Enter the 6-digit code from your authenticator app.'
    case TOTP_CODE_INVALID_MESSAGE:
      return 'That code was not accepted. Check your device clock and try the current code.'
    case TOTP_ENROLMENT_REQUIRED_MESSAGE:
      return 'Two-factor authentication is required for this account. Ask the operator for the break-glass switch to enrol.'
    case TOTP_LOCKED_MESSAGE:
      return 'Too many failed codes. Try again later.'
    case TOTP_UNAVAILABLE_MESSAGE:
      return 'Authenticator verification is unavailable. Ask the operator to check the server log.'
    default:
      return message && message.trim() !== '' ? message : 'Login failed.'
  }
}

/**
 * The admin login form, with an authenticator field that appears only when the
 * server says a code is needed.
 *
 * The first submit is a normal email/password login. A user with a second
 * factor gets `TOTP code required` before any token is issued; the form keeps
 * the typed credentials and reveals the code input, then resubmits the whole
 * thing. A user without one never sees the field.
 */
export const TotpLoginForm = ({
  action,
  forgotHref,
  redirectTo,
}: {
  action: string
  forgotHref: string
  redirectTo: string
}) => {
  const [email, setEmail] = React.useState('')
  const [password, setPassword] = React.useState('')
  const [code, setCode] = React.useState('')
  const [showCode, setShowCode] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [notice, setNotice] = React.useState<string | null>(null)
  const [busy, setBusy] = React.useState(false)

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (busy) {
      return
    }

    setBusy(true)
    setError(null)

    try {
      const body: Record<string, string> = { email, password }
      if (showCode && code.trim() !== '') {
        body.totp = code.trim()
      }

      const response = await fetch(action, {
        body: JSON.stringify(body),
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        method: 'POST',
      })

      const data = (await response.json().catch(() => null)) as LoginResponse | null

      if (response.ok) {
        // A full navigation makes the server component pick up the session
        // cookie Payload just set.
        window.location.assign(redirectTo)
        return
      }

      const serverMessage = data?.errors?.[0]?.message ?? data?.message

      if (serverMessage === TOTP_CODE_REQUIRED_MESSAGE) {
        setShowCode(true)
        setNotice('Enter the 6-digit code from your authenticator app.')
        return
      }

      if (serverMessage === TOTP_CODE_INVALID_MESSAGE) {
        setShowCode(true)
        setCode('')
      }

      setError(friendlyMessage(serverMessage))
    } catch {
      setError('Could not reach the server. Try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form action={action} className="login__form" method="post" onSubmit={submit}>
      <div className="login__form__inputWrap">
        <div className="field-type text">
          <label className="field-label" htmlFor="field-email">
            Email
          </label>
          <div className="field-type__wrap">
            <input
              autoComplete="username"
              id="field-email"
              name="email"
              onChange={(event) => setEmail(event.target.value)}
              required
              type="email"
              value={email}
            />
          </div>
        </div>
        <div className="field-type text">
          <label className="field-label" htmlFor="field-password">
            Password
          </label>
          <div className="field-type__wrap">
            <input
              autoComplete="current-password"
              id="field-password"
              name="password"
              onChange={(event) => setPassword(event.target.value)}
              required
              type="password"
              value={password}
            />
          </div>
        </div>
        {showCode ? (
          <div className="field-type text">
            <label className="field-label" htmlFor="field-totp">
              Authenticator code
            </label>
            <div className="field-type__wrap">
              <input
                autoComplete="one-time-code"
                id="field-totp"
                inputMode="numeric"
                name="totp"
                onChange={(event) => setCode(event.target.value)}
                pattern="[0-9]{6}"
                placeholder="123456"
                required
                type="text"
                value={code}
              />
            </div>
          </div>
        ) : null}
        {notice ? <p className="field-description">{notice}</p> : null}
        {error ? (
          <p className="field-error" role="alert">
            {error}
          </p>
        ) : null}
      </div>
      <div className="login__form__actions">
        <a className="login__form__forgot" href={forgotHref}>
          Forgot password?
        </a>
        <button className="btn btn--style-primary btn--size-large" disabled={busy} type="submit">
          {busy ? 'Signing in…' : 'Login'}
        </button>
      </div>
    </form>
  )
}
