'use client'

import { useConfig } from '@payloadcms/ui'
import Link from 'next/link'
import { formatAdminURL } from 'payload/shared'
import React from 'react'

/** Sidebar entry for the second-factor screen at `/admin/totp`. */
export const TotpNavLink = () => {
  const { config } = useConfig()
  const href = formatAdminURL({ adminRoute: config.routes.admin, path: '/totp' })

  return (
    <Link className="nav__link" href={href}>
      Two-factor authentication
    </Link>
  )
}
