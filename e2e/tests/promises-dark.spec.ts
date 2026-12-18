import { expect, test } from '@playwright/test'
import { grantModerator } from '../lib/cli.ts'
import { newMember } from '../lib/members.ts'

// The Promise Book with its flag off, as in production until it opens (docs/adr/0048,
// docs/feature-flags.md). The flag is on in development, as in CI, so a site
// moderator keeps it to one member for the length of this file, and puts it back
// after. That takes the Promise Book from everyone else meanwhile, so this file
// runs in the `flags` project, after the other tests (lib/site-wide.ts).
test.describe.configure({ mode: 'serial' })

test('with the flag off its pages are a real 404, and only the moderator on the list has the desk', async ({ browser, page }) => {
  const admin = await newMember(browser, 'pb_admin')
  grantModerator(admin.handle)
  const other = await newMember(browser, 'pb_other_mod')
  grantModerator(other.handle)
  const flag = (body: object) => admin.page.request.put('/api/v1/admin/flags/promiseBook', { data: body })
  expect((await flag({ enabled: null, handles: [admin.handle] })).ok()).toBe(true)
  try {
    // Pages are public, so the list does not open them: they are for everyone or no one.
    for (const path of ['/promises', '/promises/yaradua', '/promises/military', '/about/promises']) {
      const res = await page.goto(path)
      // The proxy answers before the page streams: a real 404, not a 200 that says "Nothing here".
      expect(res?.status(), path).toBe(404)
      await expect(page.getByRole('heading', { name: 'Nothing here' })).toBeVisible()
      await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/)
    }
    const signal = await (await page.request.get('/api/v1/promise-book')).json()
    expect(signal).toEqual({ open: false, drafts: false, entries: [] })

    // The moderator on the list can post the first entries before the pages open.
    await admin.page.goto('/mod')
    await expect(admin.page.getByRole('heading', { name: 'Promise Book', exact: true })).toBeVisible()
    expect((await admin.page.request.get('/api/v1/moderation/promise-book')).status()).toBe(200)
    // Another site moderator has no Promise Book section, and the API is not there for them.
    await other.page.goto('/mod')
    await expect(other.page.getByRole('heading', { name: 'New community' })).toBeVisible()
    await expect(other.page.getByRole('heading', { name: 'Promise Book', exact: true })).toHaveCount(0)
    expect((await other.page.request.get('/api/v1/moderation/promise-book')).status()).toBe(404)
  } finally {
    expect((await flag({ enabled: null, handles: [] })).ok()).toBe(true)
    await Promise.all([admin.context.close(), other.context.close()])
  }
})
