import { expect, type Page, test } from '@playwright/test'
import { newMember } from '../lib/members.ts'

// Scheduled Gists (docs/adr/0017, "Scheduling"). Like gists.spec.ts, this needs Gists
// switched on, which needs the API configured for LiveKit, so CI skips it. To run it:
//
//   pnpm infra:livekit
//   pnpm dev:api, with the LIVEKIT_* settings `pnpm infra:env` put in .env
//   E2E_GISTS=1 pnpm e2e gists-scheduled
//
// It needs the gists, gistScheduling and gistReplies flags on for everyone (development has them).
test.skip(!process.env.E2E_GISTS, 'needs LiveKit and the API configured for it; see docs/e2e.md')

/** A Lagos datetime-local value `minutes` from now, rounded up to the minute: forms ask for Lagos time. */
function lagosIn(minutes: number): string {
  const at = Math.ceil((Date.now() + minutes * 60_000) / 60_000) * 60_000
  return new Date(at + 3_600_000).toISOString().slice(0, 16)
}

async function schedule(page: Page, title: string, minutes: number) {
  await page.goto('/gists/new')
  await page.getByLabel('Gist title').fill(title)
  await page.getByRole('radio', { name: 'Later' }).check()
  await page.getByLabel('Starts (Lagos time)').fill(lagosIn(minutes))
  await page.getByRole('button', { name: 'Schedule Gist' }).click()
  await page.waitForURL(/\/gists\/[0-9a-f-]{36}$/)
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible()
  // "Starts Fri, 8 Jan, 7:00 pm". Next keeps Start a Gist mounted and hidden, with its own "Starts (Lagos time)".
  await expect(page.getByText(/^Starts \w{3}, \d{1,2} \w{3}, /)).toBeVisible()
  return page.url()
}

test('a member asks for a reminder, and is told when the time moves and when it is cancelled', async ({ browser }) => {
  const host = await newMember(browser, 'sched_host')
  const ear = await newMember(browser, 'sched_ear')
  const title = `Results explained ${host.handle.slice(-6)}`

  const url = await schedule(host.page, title, 120)
  // Two hours ahead: too early to start.
  await expect(host.page.getByText('Nobody has asked for a reminder yet.')).toBeVisible()
  await expect(host.page.getByRole('button', { name: 'Start now' })).toHaveCount(0)
  await expect(host.page.getByText(/^You can start it from /)).toBeVisible()

  // Coming up on Home lists it, with Remind me.
  await ear.page.goto('/')
  const coming = ear.page.getByRole('region', { name: 'Coming up' })
  await expect(coming.getByRole('link', { name: new RegExp(title) })).toBeVisible()
  await coming.getByRole('button', { name: `Remind me: ${title}` }).click()
  await expect(coming.getByRole('button', { name: `Reminder set: ${title}` })).toHaveAttribute('aria-pressed', 'true')

  // Its page says so too; there is no Join before it starts.
  await ear.page.goto(url)
  await expect(ear.page.getByRole('button', { name: 'Reminder set' })).toHaveAttribute('aria-pressed', 'true')
  await expect(ear.page.getByRole('button', { name: 'Join the Gist' })).toHaveCount(0)

  // The host sees the count, and moves the time.
  await host.page.reload()
  await expect(host.page.getByText('1 member wants a reminder.')).toBeVisible()
  await host.page.getByRole('button', { name: 'Change time' }).click()
  const sheet = host.page.getByRole('dialog', { name: 'Change time' })
  await sheet.getByLabel('Starts (Lagos time)').fill(lagosIn(180))
  await sheet.getByRole('button', { name: 'Save time' }).click()
  await expect(sheet).toBeHidden()

  await ear.page.goto('/notifications')
  const moved = ear.page.locator('.notification-row', { hasText: `moved their Gist to` })
  await expect(moved).toContainText(title)

  // The host cancels it: those waiting are told, and its page says it did not take place.
  await host.page.getByRole('button', { name: 'Cancel Gist' }).click()
  await host.page.getByRole('dialog', { name: 'Cancel Gist' }).getByRole('button', { name: 'Cancel Gist', exact: true }).click()
  await expect(host.page.getByRole('heading', { name: 'This Gist did not take place' })).toBeVisible()

  await ear.page.goto('/notifications')
  const cancelled = ear.page.locator('.notification-row', { hasText: 'cancelled their Gist' })
  await expect(cancelled).toContainText(title)
  await cancelled.click()
  await ear.page.waitForURL(url)
  await expect(ear.page.getByRole('heading', { name: 'This Gist did not take place' })).toBeVisible()

  await host.context.close()
  await ear.context.close()
})

test('the host starts it from 15 minutes before, and those waiting are told it has started', async ({ browser }) => {
  const host = await newMember(browser, 'start_host')
  const ear = await newMember(browser, 'start_ear')
  const title = `How results are counted ${host.handle.slice(-6)}`

  // 11 minutes ahead: inside the 15 minutes, so Start now is there at once.
  const url = await schedule(host.page, title, 11)

  await ear.page.goto(url)
  await ear.page.getByRole('button', { name: 'Remind me' }).click()
  await expect(ear.page.getByRole('button', { name: 'Reminder set' })).toHaveAttribute('aria-pressed', 'true')

  await host.page.getByRole('button', { name: 'Start now' }).click()
  // Live now: the room, with Join, in place of the scheduled page.
  await expect(host.page.getByRole('button', { name: 'Join the Gist' })).toBeVisible()
  await expect(host.page.getByRole('button', { name: 'Start now' })).toHaveCount(0)

  await ear.page.goto('/notifications')
  const started = ear.page.locator('.notification-row', { hasText: 'Gist has started' })
  await expect(started).toContainText(title)
  await expect(started).toContainText('Join the Gist')
  await started.click()
  await ear.page.waitForURL(url)
  await expect(ear.page.getByRole('button', { name: 'Join the Gist' })).toBeVisible()

  // It is on Live now, and no longer Coming up.
  await ear.page.goto('/')
  await expect(ear.page.getByRole('region', { name: 'Live now' }).getByRole('link', { name: new RegExp(title) })).toBeVisible()
  await expect(ear.page.getByRole('region', { name: 'Coming up' }).getByRole('link', { name: new RegExp(title) })).toHaveCount(0)

  // The host ends it, so the next run's host is not "already hosting".
  await host.page.request.post(`/api/v1/gists/${url.split('/').pop()}/end`)
  await host.context.close()
  await ear.context.close()
})
