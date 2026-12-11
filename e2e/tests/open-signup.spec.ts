import { expect, test } from '@playwright/test'
import { createInvite, grantModerator } from '../lib/cli.ts'
import { MARK } from '../lib/env.ts'
import { codeFor } from '../lib/mailpit.ts'
import { confirmAge, handleFor, newMember } from '../lib/members.ts'

// Joining with the `inviteOnly` flag off (docs/adr/0033, docs/feature-flags.md).
// The flag is on in development, as in CI, so a site moderator turns it off for
// each test and puts it back after. That lets anyone join while it runs, so this
// file runs in the `flags` project, after the other tests (lib/site-wide.ts).
test.describe.configure({ mode: 'serial' })

test('with invite-only off, someone joins with no code, signs up with an emailed code and lands signed in', async ({ browser }) => {
  const admin = await newMember(browser, 'open_admin')
  grantModerator(admin.handle)
  const flag = (body: object) => admin.page.request.put('/api/v1/admin/flags/inviteOnly', { data: body })
  const context = await browser.newContext()
  const page = await context.newPage()
  // The flag is read through the same API process the admin writes through, and
  // the one Kratos's sign-up webhooks call, so the change is seen at once.
  expect((await flag({ enabled: false })).ok()).toBe(true)
  try {
    await page.goto('/join')
    await expect(page.getByText('HeyNaija is open to people aged 18 and over.')).toBeVisible()
    await expect(page.getByText('joining needs an invite code')).toHaveCount(0)
    await expect(page.getByLabel('Invite code')).toHaveCount(0)
    await confirmAge(page)
    await page.getByRole('button', { name: 'Continue' }).click()
    // No invite cookie, and the sign-up page does not send them back to /join.
    await page.waitForURL(/\/signup/)
    expect((await context.cookies()).map((c) => c.name)).not.toContain('hn_invite')

    const handle = handleFor('open')
    const email = `${handle}@${MARK.emailDomain}`
    await page.getByLabel('Email address').fill(email)
    await page.getByLabel('Handle').fill(handle)
    const asked = new Date()
    await page.getByRole('button', { name: 'Email me a code' }).click()
    await page.getByLabel('Code from the email').fill(await codeFor(email, asked))
    await page.getByRole('button', { name: 'Continue' }).click()
    // A member, not an account the API turns away: the welcome flow, then home.
    await page.waitForURL((url) => url.pathname === '/welcome')
    await page.getByRole('button', { name: 'Skip setup' }).click()
    await page.waitForURL((url) => url.pathname === '/')
    await expect(page.getByRole('textbox', { name: 'New post' })).toBeVisible()
    // The age was recorded, as for anyone who joins: the "18 or older" box.
    const me = (await (await page.request.get('/api/v1/me')).json()) as { handle: string; sensitive: { adult: boolean } }
    expect(me.handle).toBe(handle)
    expect(me.sensitive.adult).toBe(true)
  } finally {
    expect((await flag({ enabled: null })).ok()).toBe(true)
    await context.close()
    await admin.context.close()
  }
})

test('with invite-only off, an invite link still works and asks for no code; back on, /join asks for one again', async ({ browser }) => {
  const admin = await newMember(browser, 'open_admin2')
  grantModerator(admin.handle)
  const flag = (body: object) => admin.page.request.put('/api/v1/admin/flags/inviteOnly', { data: body })
  const context = await browser.newContext()
  const page = await context.newPage()
  expect((await flag({ enabled: false })).ok()).toBe(true)
  try {
    await page.goto(`/join?code=${createInvite()}`)
    await expect(page.getByLabel('Invite code')).toHaveCount(0)
    await confirmAge(page)
    await page.getByRole('button', { name: 'Continue' }).click()
    await page.waitForURL(/\/signup/)
    // The code goes along unchecked, so the API can record where they came from.
    expect((await context.cookies()).map((c) => c.name)).toContain('hn_invite')
  } finally {
    expect((await flag({ enabled: null })).ok()).toBe(true)
  }
  await context.clearCookies()
  await page.goto('/join')
  await expect(page.getByLabel('Invite code')).toBeVisible()
  await expect(page.getByText('During the beta, joining needs an invite code.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Check invite code' })).toBeVisible()
  await context.close()
  await admin.context.close()
})
