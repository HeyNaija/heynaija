import { expect, test } from '@playwright/test'
import { createInvite } from '../lib/cli.ts'
import { env, MARK } from '../lib/env.ts'
import { codeFor, mailMark, messagesAfter } from '../lib/mailpit.ts'
import { confirmAge, handleFor, newMember, signIn, signUp } from '../lib/members.ts'

test('joins with an invite, signs up with an emailed code and lands signed in @mobile', async ({ page, context }) => {
  const handle = handleFor('joiner')
  await signUp(page, handle, { welcome: 'stay' })
  // Signed in as the new member, who starts on the welcome flow; skipping it leads home.
  await expect(page.getByRole('heading', { level: 1, name: /Put a face to your name/ })).toBeVisible()
  await page.getByRole('button', { name: 'Skip setup' }).click()
  await page.waitForURL((url) => url.pathname === '/')
  // The age was in a cookie only for signing up.
  expect((await context.cookies()).map((c) => c.name)).not.toContain('hn_age')
  // The composer is there and the account menu names them.
  await expect(page.getByRole('textbox', { name: 'New post' })).toBeVisible()
  await page.getByLabel('Account menu').click()
  // Phones also have a Profile tab in the bottom bar; use the one in the open menu.
  await page.locator('details[open]').getByRole('link', { name: 'Profile' }).click()
  await expect(page).toHaveURL(new RegExp(`/u/${handle}$`))
})

test('refuses a wrong invite code', async ({ page }) => {
  await page.goto('/join')
  await page.getByLabel('Invite code').fill('HN-0000-0000-0000')
  await confirmAge(page)
  await page.getByRole('button', { name: 'Check invite code' }).click()
  // Next's route announcer is also an alert, so look for the message itself.
  await expect(page.getByText('That code is not valid')).toBeVisible()
  await expect(page).toHaveURL(/\/join/)
  // The box stays ticked, so only the code needs putting right.
  await expect(page.getByLabel('I am 18 or older')).toBeChecked()
})

test('without an invite, the sign-up page sends people to join first', async ({ page }) => {
  await page.goto('/signup')
  await expect(page).toHaveURL(/\/join/)
})

test('joining needs the "18 or older" box, and no date of birth @mobile', async ({ page }) => {
  await page.goto(`/join?code=${createInvite()}`)
  // Who may join is the API's to say: 18 during the beta.
  await expect(page.getByText('HeyNaija is open to people aged 18 and over.')).toBeVisible()
  await expect(page.getByText('We don’t ask for your date of birth or any ID.')).toBeVisible()
  await expect(page.getByLabel('Year')).toHaveCount(0)
  const box = page.getByLabel('I am 18 or older')
  await expect(box).not.toBeChecked()
  await page.getByRole('button', { name: 'Check invite code' }).click()
  // The box is required, so the browser keeps the form here.
  await expect(page).toHaveURL(/\/join/)
  expect(await box.evaluate((el: HTMLInputElement) => el.validity.valueMissing)).toBe(true)
})

test('the API refuses a signup that lost its age', async ({ page, context }) => {
  const handle = handleFor('underage')
  const email = `${handle}@${MARK.emailDomain}`
  await page.goto(`/join?code=${createInvite()}`)
  await confirmAge(page)
  await page.getByRole('button', { name: 'Check invite code' }).click()
  await page.waitForURL(/\/signup/)
  await page.getByLabel('Email address').fill(email)
  await page.getByLabel('Handle').fill(handle)
  const asked = new Date()
  await page.getByRole('button', { name: 'Email me a code' }).click()
  await page.getByLabel('Code from the email').fill(await codeFor(email, asked))

  // The box's cookie disappears just before the account would be saved: the
  // registration webhook refuses it, and no account is created.
  await context.clearCookies({ name: 'hn_age' })
  await page.getByRole('button', { name: 'Continue' }).click()
  await expect(page).toHaveURL(/\/join/)
  await expect(page.getByLabel('Account menu')).toHaveCount(0)
  const res = await fetch(`${env.kratosAdminUrl}/admin/identities?credentials_identifier=${encodeURIComponent(email)}`)
  expect(await res.json()).toEqual([])
})

test('signs out and back in with an emailed code', async ({ page }) => {
  const handle = handleFor('returner')
  const email = await signUp(page, handle)

  await page.getByLabel('Account menu').click()
  await page.getByRole('link', { name: 'Sign out' }).click()
  await expect(page.getByRole('link', { name: 'Sign in' }).first()).toBeVisible()
  await expect(page.getByLabel('Account menu')).toHaveCount(0)

  await signIn(page, email)
})

test('a wrong sign-in code is refused', async ({ page }) => {
  const handle = handleFor('mistyper')
  const email = await signUp(page, handle)
  await page.getByLabel('Account menu').click()
  await page.getByRole('link', { name: 'Sign out' }).click()

  await page.goto('/login')
  await page.getByLabel('Email address').fill(email)
  const asked = new Date()
  await page.getByRole('button', { name: 'Email me a code' }).click()
  const real = await codeFor(email, asked)
  await page.getByLabel('Code from the email').fill(real === '000000' ? '111111' : '000000')
  await page.getByRole('button', { name: 'Continue' }).click()
  await expect(page.getByRole('main').getByRole('alert').first()).toBeVisible()
  await expect(page.getByLabel('Account menu')).toHaveCount(0)
})

/** Asks Kratos to email `email` a sign-in code, as the apps do (an API flow: no cookies). */
async function askForCode(email: string) {
  const flow = (await (await fetch(`${env.kratosPublicUrl}/self-service/login/api`)).json()) as { id: string }
  const res = await fetch(`${env.kratosPublicUrl}/self-service/login?flow=${flow.id}`, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify({ method: 'code', identifier: email }),
  })
  const body = (await res.json()) as { state?: string }
  expect(body.state, `Kratos did not send a code to ${email}`).toBe('sent_email')
}

test('one inbox gets at most 5 codes an hour from one network, though Kratos says each was sent', async ({ browser }) => {
  // Signing up took one code; the API counts it (docs/adr/0035).
  const member = await newMember(browser, 'inbox')
  try {
    // Counted by id: the sign-up code can be under a second old here, inside
    // messagesFor's allowance for clock skew.
    const mark = await mailMark(member.email)
    for (let i = 0; i < 5; i++) await askForCode(member.email)
    await expect.poll(async () => (await messagesAfter(mark)).length, { timeout: 30_000 }).toBe(4)
    // The fifth sign-in code is not sent: Kratos hands it to the API within a second,
    // so after a few more seconds it would be here.
    await new Promise((resolve) => setTimeout(resolve, 5_000))
    expect(await messagesAfter(mark)).toHaveLength(4)
  } finally {
    await member.context.close()
  }
})

test('a refused sign-in says to wait a minute and that Google needs no code', async ({ page }) => {
  // nginx shows this page when one network sends too many sign-in forms; there is no
  // nginx in development, so the page is opened directly.
  await page.goto('/too-many-tries')
  await expect(page.getByRole('heading', { level: 1, name: 'Wait a minute, then try again' })).toBeVisible()
  await expect(page.getByText('Continue with Google', { exact: true })).toBeVisible()
  await page.getByRole('link', { name: 'Back to sign in' }).click()
  await page.waitForURL((url) => url.pathname === '/login')
})
