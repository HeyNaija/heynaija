import { expect, type Page, test } from '@playwright/test'
import { grantModerator } from '../lib/cli.ts'
import { confirmWith, newMember } from '../lib/members.ts'

// The Promise Book (docs/adr/0048): a shelf of leader pages from one data file,
// and stories posted as @promisebook by site moderators from /mod. The flag is on
// in development, as in CI, and drafts not yet checked show outside production,
// marked as drafts. promises-dark.spec.ts covers the flag off.

const promiseBook = (page: Page) => page.locator('section[aria-labelledby="promise-book-title"]')

test('the shelf leads to a leader’s page, the military table and the method page, each marked as a draft', async ({ page }) => {
  const shelf = await page.goto('/promises')
  expect(shelf?.status()).toBe(200)
  await expect(page.getByRole('heading', { level: 1, name: 'The Promise Book' })).toBeVisible()
  await page.getByRole('link', { name: 'Umaru Musa Yar’Adua' }).click()

  await page.waitForURL('**/promises/yaradua')
  await expect(page.getByRole('heading', { level: 1, name: 'Umaru Musa Yar’Adua' })).toBeVisible()
  await expect(page.getByText('Draft, not checked.').first()).toBeVisible()
  // Every leader page has the same parts, in the same order.
  await expect(page.locator('.policy-section h2:visible')).toHaveText([
    'Documents used',
    'How entries were chosen',
    'Entries',
    'What trackers say',
    'Said to be promised, but sources say not',
    'What we could not find',
    'Last checked',
  ])
  const entries = page.locator('ol.promise-entries > li')
  await expect(entries.first()).toContainText('Promise: a panel to reform the electoral process')
  await expect(entries.first()).toContainText('Promised on 29 May 2007')
  await expect(entries.first()).toContainText('Not posted yet.')
  await expect(page.getByText('Not checked yet. Two people check every link and every quote before a page goes up.')).toBeVisible()
  // Not to search engines until two people have checked it.
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/)
  await page.getByRole('link', { name: 'what counts as a promise' }).click()

  await page.waitForURL('**/about/promises#rule')
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  await expect(page.locator('#rule')).toBeVisible()
  await expect(page.locator('#corrections')).toBeVisible()

  await page.goto('/promises/military')
  const rulers = page.locator('.promise-rulers > li')
  await expect(rulers).toHaveCount(6)
  await expect(rulers.first().getByRole('heading', { level: 3 })).toContainText('Yakubu Gowon')
  await expect(rulers.last().getByRole('heading', { level: 3 })).toContainText('Abdulsalami Abubakar')
  await expect(rulers.first().getByRole('definition')).toHaveCount(3)
  await expect(page.getByText('Draft, not checked.').first()).toBeVisible()
})

test('no page answers for the sitting President or any other address under the shelf', async ({ page }) => {
  for (const path of ['/promises/tinubu', '/promises/nobody', '/promises/yaradua/more']) {
    const res = await page.goto(path)
    // The proxy answers before the page streams, so this is a real 404.
    expect(res?.status(), path).toBe(404)
    await expect(page.getByRole('heading', { name: 'Nothing here' })).toBeVisible()
  }
})

test('a site moderator posts an entry as @promisebook, adds an update and closes replies, and the log says who', async ({ browser }) => {
  const mod = await newMember(browser, 'pb_mod')
  grantModerator(mod.handle)
  const reader = await newMember(browser, 'pb_reader')
  try {
    const label = `Promise: a test entry from @${mod.handle}`
    const text = `${label}\n\n“We will test it.”\n\n17 December 2026, a test.\n\nSource: https://links.e2e.test/promise-book/source`
    await mod.page.goto('/mod')
    const desk = promiseBook(mod.page)
    await expect(desk.getByRole('heading', { name: 'New entry' })).toBeVisible()
    await desk.getByLabel('The entry').fill(text)
    // The preview shows it as @promisebook, with the badge, and links the source.
    await expect(desk.locator('.post-card')).toContainText('@promisebook')
    await expect(desk.locator('.post-card').getByRole('link', { name: /links\.e2e\.test/ })).toBeVisible()
    await desk.getByRole('button', { name: 'Post entry' }).click()
    await expect(desk.getByText('Posted.')).toBeVisible()
    const entryHref = await desk.getByRole('link', { name: 'Open it' }).getAttribute('href')
    expect(entryHref).toMatch(/^\/p\/[0-9a-f-]{36}$/)

    // The entry is a post by Promise Book, whose badge says people write it.
    await reader.page.goto(entryHref!)
    const entry = reader.page.locator('article', { hasText: label }).first()
    await expect(entry).toContainText('@promisebook')
    await entry.getByRole('button', { name: 'Official HeyNaija account' }).click()
    await expect(reader.page.getByText('Official: written by HeyNaija’s moderators.').first()).toBeVisible()
    await reader.page.keyboard.press('Escape')

    // An update, to the entry chosen from the list.
    await mod.page.goto('/mod')
    const option = await desk.locator('option', { hasText: label }).getAttribute('value')
    await desk.getByLabel('Entry', { exact: true }).selectOption(option!)
    const update = `Vanguard reported in March 2010 that a test update was posted, for @${mod.handle}.`
    await desk.getByLabel('The update').fill(update)
    await desk.getByRole('button', { name: 'Add update' }).click()
    await expect(desk.getByText('Update added.')).toBeVisible()
    await reader.page.goto(entryHref!)
    await expect(reader.page.locator('.story-spine article', { hasText: update })).toBeVisible()

    // Close replies on every Promise Book post: the reader can no longer reply.
    await mod.page.goto('/mod')
    await desk.getByRole('button', { name: 'Close replies' }).click()
    await confirmWith(mod.page, 'Close replies')
    await expect(desk.getByRole('status').filter({ hasText: 'Replies are open on 0 posts' })).toBeVisible()
    await reader.page.goto(entryHref!)
    await expect(reader.page.locator('article', { hasText: label }).first().locator('.reply-audience-note')).toHaveText('Only people mentioned can reply')

    // Open them again, and every step is in the log under the moderator's name.
    await mod.page.goto('/mod')
    await desk.getByRole('button', { name: 'Open replies' }).click()
    await confirmWith(mod.page, 'Open replies')
    await expect(desk.getByRole('status').filter({ hasText: 'and closed on 0.' })).toBeVisible()
    await mod.page.reload()
    for (const done of ['posted a Promise Book entry', 'added an update to a Promise Book entry', 'closed replies on every Promise Book post', 'opened replies on every Promise Book post']) {
      await expect(mod.page.locator('li', { hasText: `@${mod.handle} ${done}` }).first()).toBeVisible()
    }
  } finally {
    // Leave every Promise Book post open, whatever happened above.
    await mod.page.request.put('/api/v1/moderation/promise-book/replies', { data: { open: true } })
    await Promise.all([mod.context.close(), reader.context.close()])
  }
})

test('a member who is not a moderator has no Promise Book on /mod, and cannot post as it', async ({ browser }) => {
  const { page, context } = await newMember(browser, 'pb_member')
  try {
    expect((await page.request.post('/api/v1/moderation/promise-book/entries', { data: { text: 'Promise: nothing\nhttps://a.ng' } })).status()).toBe(403)
    expect((await page.request.put('/api/v1/moderation/promise-book/replies', { data: { open: false } })).status()).toBe(403)
    expect((await page.request.get('/api/v1/moderation/promise-book')).status()).toBe(403)
  } finally {
    await context.close()
  }
})
