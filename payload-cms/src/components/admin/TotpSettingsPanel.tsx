'use client'

import React from 'react'

type TotpStatus = {
  enabled: boolean
  recoveryCodesRemaining: number
  required: boolean
}

type SetupResponse = {
  otpauthUri: string
  qrCodeDataUrl: string
  manualKey: string
  digits: number
  period: number
}

type ApiResponse = {
  errors?: Array<{ message?: string }>
  message?: string
}

type Phase = 'loading' | 'off' | 'enrolling' | 'recovery' | 'enabled' | 'failed'

const messageOf = (data: ApiResponse | null): string =>
  data?.errors?.[0]?.message ?? data?.message ?? 'Something went wrong. Try again.'

/**
 * Enrolment and recovery-code management.
 *
 * The authenticator secret is shown once, as a QR image and a manual key, and
 * is kept in memory only while the confirmation step is open. The recovery
 * codes are likewise shown once: after the user acknowledges them they are gone
 * from the page and only hashes remain on the server.
 */
export const TotpSettingsPanel = ({ apiBase }: { apiBase: string }) => {
  const [phase, setPhase] = React.useState<Phase>('loading')
  const [status, setStatus] = React.useState<TotpStatus | null>(null)
  const [setup, setSetup] = React.useState<SetupResponse | null>(null)
  const [recoveryCodes, setRecoveryCodes] = React.useState<string[]>([])
  const [code, setCode] = React.useState('')
  const [manageCode, setManageCode] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)

  const call = React.useCallback(
    async (
      path: string,
      body?: Record<string, unknown>,
    ): Promise<{ ok: boolean; data: ApiResponse & Record<string, unknown> }> => {
      const response = await fetch(`${apiBase}/totp${path}`, {
        body: body ? JSON.stringify(body) : undefined,
        credentials: 'same-origin',
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        method: body ? 'POST' : 'GET',
      })

      const data = (await response.json().catch(() => null)) as
        | (ApiResponse & Record<string, unknown>)
        | null

      return { ok: response.ok, data: data ?? {} }
    },
    [apiBase],
  )

  const loadStatus = React.useCallback(async () => {
    setError(null)
    try {
      const { ok, data } = await call('/status')
      if (!ok) {
        setPhase('failed')
        setError(messageOf(data))
        return
      }
      const next = data as unknown as TotpStatus
      setStatus(next)
      setPhase(next.enabled ? 'enabled' : 'off')
    } catch {
      setPhase('failed')
      setError('Could not reach the server.')
    }
  }, [call])

  React.useEffect(() => {
    let cancelled = false

    const load = async () => {
      try {
        const { ok, data } = await call('/status')
        if (cancelled) {
          return
        }
        if (!ok) {
          setPhase('failed')
          setError(messageOf(data))
          return
        }
        const next = data as unknown as TotpStatus
        setStatus(next)
        setPhase(next.enabled ? 'enabled' : 'off')
      } catch {
        if (!cancelled) {
          setPhase('failed')
          setError('Could not reach the server.')
        }
      }
    }

    void load()

    return () => {
      cancelled = true
    }
  }, [call])

  const startSetup = async () => {
    setBusy(true)
    setError(null)
    try {
      const { ok, data } = await call('/setup', {})
      if (!ok) {
        setError(messageOf(data))
        return
      }
      setSetup(data as unknown as SetupResponse)
      setCode('')
      setPhase('enrolling')
    } catch {
      setError('Could not reach the server.')
    } finally {
      setBusy(false)
    }
  }

  const confirmSetup = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const { ok, data } = await call('/confirm', { code: code.trim() })
      if (!ok) {
        setError(messageOf(data))
        return
      }
      setRecoveryCodes(Array.isArray(data.recoveryCodes) ? (data.recoveryCodes as string[]) : [])
      setSetup(null)
      setCode('')
      setPhase('recovery')
    } catch {
      setError('Could not reach the server.')
    } finally {
      setBusy(false)
    }
  }

  const regenerate = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const { ok, data } = await call('/recovery-codes', { code: manageCode.trim() })
      if (!ok) {
        setError(messageOf(data))
        return
      }
      setRecoveryCodes(Array.isArray(data.recoveryCodes) ? (data.recoveryCodes as string[]) : [])
      setManageCode('')
      setPhase('recovery')
    } catch {
      setError('Could not reach the server.')
    } finally {
      setBusy(false)
    }
  }

  const disable = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const { ok, data } = await call('/disable', { code: manageCode.trim() })
      if (!ok) {
        setError(messageOf(data))
        return
      }
      setManageCode('')
      await loadStatus()
    } catch {
      setError('Could not reach the server.')
    } finally {
      setBusy(false)
    }
  }

  if (phase === 'loading') {
    return <p>Checking your authenticator…</p>
  }

  if (phase === 'failed') {
    return <p role="alert">{error ?? 'Could not load the authenticator state.'}</p>
  }

  return (
    <div>
      {status?.required && !status.enabled ? (
        <output>
          The operator requires two-factor authentication. Sign in with the break-glass switch,
          enrol here, then unset it.
        </output>
      ) : null}

      {phase === 'off' ? (
        <div>
          <p data-testid="totp-status">No authenticator app is configured for your account.</p>
          <button
            className="btn btn--style-primary"
            data-testid="totp-setup"
            disabled={busy}
            onClick={startSetup}
            type="button"
          >
            Set up authenticator
          </button>
        </div>
      ) : null}

      {phase === 'enrolling' && setup ? (
        <div>
          <p>
            Scan the code with your authenticator app, or type the key. Then enter the current
            6-digit code to turn it on.
          </p>
          {/* The QR is generated on the server and sent as a data URL; the CSP
              allows `data:` images on the admin (see contentSecurityPolicy.ts). */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            alt="Authenticator QR code"
            data-testid="totp-qr"
            height={256}
            src={setup.qrCodeDataUrl}
            width={256}
          />
          <p>
            Manual key:{' '}
            <code data-testid="totp-manual-key" style={{ userSelect: 'all' }}>
              {setup.manualKey}
            </code>
          </p>
          <form onSubmit={confirmSetup}>
            <div className="field-type text">
              <label className="field-label" htmlFor="totp-confirm-code">
                Code from the app
              </label>
              <div className="field-type__wrap">
                <input
                  autoComplete="one-time-code"
                  data-testid="totp-confirm-code"
                  id="totp-confirm-code"
                  inputMode="numeric"
                  onChange={(event) => setCode(event.target.value)}
                  pattern="[0-9]{6}"
                  required
                  type="text"
                  value={code}
                />
              </div>
            </div>
            <button
              className="btn btn--style-primary"
              data-testid="totp-confirm"
              disabled={busy}
              type="submit"
            >
              Turn on two-factor authentication
            </button>
          </form>
        </div>
      ) : null}

      {phase === 'recovery' ? (
        <div>
          <p>
            Save these recovery codes now. Each works once and they will not be shown again.
          </p>
          <ul data-testid="totp-recovery-codes" style={{ fontFamily: 'monospace' }}>
            {recoveryCodes.map((recoveryCode) => (
              <li key={recoveryCode}>{recoveryCode}</li>
            ))}
          </ul>
          <button
            className="btn btn--style-primary"
            data-testid="totp-recovery-done"
            onClick={() => {
              setRecoveryCodes([])
              void loadStatus()
            }}
            type="button"
          >
            I have saved these codes
          </button>
        </div>
      ) : null}

      {phase === 'enabled' ? (
        <div>
          <p data-testid="totp-status">
            Two-factor authentication is on. Recovery codes remaining:{' '}
            {status?.recoveryCodesRemaining ?? 0}.
          </p>
          <p>
            Replacing the recovery codes or turning the factor off needs the current code from your
            authenticator app. Recovery codes only sign you in and cannot do either. If you have
            lost your authenticator, sign in with a recovery code, then ask the operator to run{' '}
            <code>clear:totp</code> or enable the break-glass switch.
          </p>

          <form onSubmit={regenerate}>
            <div className="field-type text">
              <label className="field-label" htmlFor="totp-regenerate-code">
                Current code from your authenticator app to replace the recovery codes
              </label>
              <div className="field-type__wrap">
                <input
                  autoComplete="one-time-code"
                  data-testid="totp-regenerate-code"
                  id="totp-regenerate-code"
                  inputMode="numeric"
                  onChange={(event) => setManageCode(event.target.value)}
                  required
                  type="text"
                  value={manageCode}
                />
              </div>
            </div>
            <button
              className="btn btn--style-secondary"
              data-testid="totp-regenerate"
              disabled={busy}
              type="submit"
            >
              Regenerate recovery codes
            </button>
          </form>

          <form onSubmit={disable} style={{ marginTop: '1rem' }}>
            <div className="field-type text">
              <label className="field-label" htmlFor="totp-disable-code">
                Current code from your authenticator app to turn two-factor authentication off
              </label>
              <div className="field-type__wrap">
                <input
                  autoComplete="one-time-code"
                  data-testid="totp-disable-code"
                  id="totp-disable-code"
                  inputMode="numeric"
                  onChange={(event) => setManageCode(event.target.value)}
                  required
                  type="text"
                  value={manageCode}
                />
              </div>
            </div>
            <button
              className="btn btn--style-secondary"
              data-testid="totp-disable"
              disabled={busy}
              type="submit"
            >
              Turn off two-factor authentication
            </button>
          </form>
        </div>
      ) : null}

      {error ? (
        <p className="field-error" data-testid="totp-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  )
}
