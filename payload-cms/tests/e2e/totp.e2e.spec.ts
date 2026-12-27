import { expect, test, type Page } from '@playwright/test'
import { Secret, TOTP } from 'otpauth'

import { login } from '../helpers/login'
import { seedTotpTestUser, cleanupTotpTestUser, totpTestUser } from '../helpers/seedTotpUser'

/**
 * Enrolment then login with the second factor, through the real admin.
 *
 * It runs against the built app like the rest of the suite. The test computes
 * the authenticator code itself from the manual key the setup screen shows, so
 * nothing about the flow is mocked: the QR, the confirmation, the one-time
 * recovery codes and the code field on the login page are all exercised.
 */

const currentCode = (secret: string) =>
  TOTP.generate({
    digits: 6,
    period: 30,
    secret: Secret.fromBase32(secret),
  })

const signInWithPassword = async (page: Page) => {
  await page.goto('/admin/login')
  await page.fill('#field-email', totpTestUser.email)
  await page.fill('#field-password', totpTestUser.password)
  await page.click('button[type="submit"]')
}

test.describe('Admin two-factor authentication', () => {
  let page: Page

  test.beforeAll(async ({ browser }) => {
    await seedTotpTestUser()

    // The login endpoint has a per-address budget (ten attempts per ten
    // minutes, shared by both Playwright projects). Give this spec its own
    // TEST-NET address, the same way the limiter distinguishes real clients, so
    // it neither consumes the other specs' budget nor inherits theirs.
    const context = await browser.newContext({
      extraHTTPHeaders: { 'x-forwarded-for': '198.51.100.77' },
    })
    page = await context.newPage()
  })

  test.afterAll(async () => {
    await cleanupTotpTestUser()
  })

  test('enrols an authenticator, shows recovery codes once, and requires the code at login', async () => {
    await login({ page, user: totpTestUser })

    await page.goto('/admin/totp')
    await expect(page.getByTestId('totp-setup')).toBeVisible()
    await page.getByTestId('totp-setup').click()

    await expect(page.getByTestId('totp-qr')).toBeVisible()
    const manualKey = (await page.getByTestId('totp-manual-key').textContent())?.trim() ?? ''
    expect(manualKey.length).toBeGreaterThan(15)

    await page.getByTestId('totp-confirm-code').fill(currentCode(manualKey))
    await page.getByTestId('totp-confirm').click()

    const recoveryCodes = page.getByTestId('totp-recovery-codes').locator('li')
    await expect(recoveryCodes).toHaveCount(10)
    const firstRecoveryCode = (await recoveryCodes.first().textContent())?.trim() ?? ''
    expect(firstRecoveryCode).toMatch(/^[A-Z2-9]{4}(-[A-Z2-9]{4}){3}$/)

    await page.getByTestId('totp-recovery-done').click()
    await expect(page.getByTestId('totp-status')).toContainText('Two-factor authentication is on')

    // A password-only login is refused and the form reveals the code field,
    // keeping the credentials that were already typed.
    await page.context().clearCookies()
    await signInWithPassword(page)
    await expect(page.locator('#field-totp')).toBeVisible()

    await page.fill('#field-totp', currentCode(manualKey))
    await page.click('button[type="submit"]')
    await page.waitForURL('**/admin')
    await expect(page.locator('span[title="Dashboard"]').first()).toBeVisible()

    // The recovery-code login path is covered by tests/int/totp-login.int.spec.ts;
    // this spec keeps to three login POSTs so it never eats the per-address
    // budget the rest of the suite shares.
  })
})
