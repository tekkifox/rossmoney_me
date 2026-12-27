import type { AdminViewServerProps } from 'payload'

import { getSafeRedirect } from 'payload/shared'
import { redirect } from 'next/navigation'
import React from 'react'
import { RenderServerComponent } from '@payloadcms/ui/elements/RenderServerComponent'

import { TotpLoginForm } from './TotpLoginForm'

/**
 * Replaces Payload's login view (configured as `admin.components.views.login`).
 *
 * The stock form sends only email and password, with no way to attach a second
 * factor. This view keeps the same routes, cookie and error behaviour but posts
 * to `/api/users/login` itself, so the code can travel in the same request and
 * `users.hooks.beforeLogin` can refuse the login before a token exists.
 *
 * The element ids (`field-email`, `field-password`, submit button) are the ones
 * Payload's own form uses: the Playwright helpers and the existing smoke suite
 * target them.
 */
export function TotpLoginView({ initPageResult, params, searchParams }: AdminViewServerProps) {
  const { req, permissions, locale } = initPageResult
  const user = req.user
  const payload = req.payload
  const config = payload.config

  const adminRoute = config.routes.admin
  const redirectParam = Array.isArray(searchParams?.redirect)
    ? searchParams.redirect[0]
    : searchParams?.redirect
  const redirectTo = getSafeRedirect({
    fallbackTo: adminRoute,
    redirectTo: typeof redirectParam === 'string' ? redirectParam : '',
  })

  if (user) {
    redirect(redirectTo)
  }

  const loginAction = `${config.routes.api}/${config.admin.user}/login`
  const forgotHref = `${adminRoute}${config.admin.routes.forgot}`
  const brand =
    typeof config.admin.meta?.title === 'string' && config.admin.meta.title.trim() !== ''
      ? config.admin.meta.title
      : 'Admin'

  return (
    <React.Fragment>
      <div className="login__brand">
        <p className="login__brand__label">{brand}</p>
      </div>
      {RenderServerComponent({
        Component: config.admin.components.beforeLogin,
        importMap: payload.importMap,
        serverProps: {
          i18n: req.i18n,
          locale,
          params,
          payload,
          permissions,
          searchParams: searchParams ?? {},
          user,
        },
      })}
      <TotpLoginForm action={loginAction} forgotHref={forgotHref} redirectTo={redirectTo} />
    </React.Fragment>
  )
}
