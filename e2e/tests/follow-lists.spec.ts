import { expect, test } from '@playwright/test'
import { newMember } from '../lib/members.ts'

// The lists of people on a profile (docs/adr/0046). Who is left out, minors
// included, is tested in the API (members/follow-lists.test.ts, governance/minors.test.ts).

const follow = async (page: import('@playwright/test').Page, handle: string) =>
  expect((await page.request.put(`/api/v1/members/${handle}/follow`)).status()).toBe(204)

test('the counts on a profile open its lists, with rows and Follow buttons like X’s', async ({ browser }) => {
  const owner = await newMember(browser, 'listed')
  const friend = await newMember(browser, 'friend')
  const reader = await newMember(browser, 'reader')
  // The friend follows the owner first, then the reader; the owner follows the friend; the friend follows the reader.
  await follow(friend.page, owner.handle)
  await follow(reader.page, owner.handle)
  await follow(owner.page, friend.handle)
  await follow(friend.page, reader.handle)

  const page = reader.page
  await page.goto(`/u/${owner.handle}`)
  await page.getByRole('link', { name: '2 followers' }).click()
  await expect(page).toHaveURL(new RegExp(`/u/${owner.handle}/followers$`))
  await expect(page).toHaveTitle(`People following @${owner.handle} · HeyNaija`)
  await expect(page.getByRole('link', { name: 'Followers', exact: true })).toHaveAttribute('aria-current', 'page')

  // Newest follow first: the reader, then the friend. The reader's own row has no button.
  const rows = page.getByRole('list', { name: /^Followers:/ }).getByRole('listitem')
  await expect(rows).toHaveCount(2)
  await expect(rows.nth(0)).toContainText(`@${reader.handle}`)
  await expect(rows.nth(0).getByRole('button')).toHaveCount(0)
  const friendRow = rows.nth(1)
  await expect(friendRow).toContainText(`@${friend.handle}`)
  await expect(friendRow).toContainText('Follows you')

  // Following them works in place, and stays after a reload.
  const button = friendRow.getByRole('button', { name: `Follow @${friend.handle}` })
  await expect(button).toHaveAttribute('aria-pressed', 'false')
  await button.click()
  await expect(friendRow.getByRole('button', { name: `Following @${friend.handle}` })).toHaveAttribute('aria-pressed', 'true')
  await page.reload()
  await expect(page.getByRole('button', { name: `Following @${friend.handle}` })).toHaveAttribute('aria-pressed', 'true')

  // The owner follows the friend; the friend is now a follower the reader knows.
  await page.getByRole('link', { name: 'Following', exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`/u/${owner.handle}/following$`))
  await expect(page.getByRole('list', { name: /^Following:/ })).toContainText(`@${friend.handle}`)
  await page.getByRole('link', { name: 'Followers you know' }).click()
  const known = page.getByRole('list', { name: /^Followers you know:/ }).getByRole('listitem')
  await expect(known).toHaveCount(1)
  await expect(known).toContainText(`@${friend.handle}`)

  // On your own profile there is no Followers you know.
  await owner.page.goto(`/u/${owner.handle}/following`)
  await expect(owner.page.getByRole('link', { name: 'Followers you know' })).toHaveCount(0)
  await expect(owner.page.getByRole('button', { name: `Following @${friend.handle}` })).toBeVisible()

  for (const m of [owner, friend, reader]) await m.context.close()
})

test('a visitor sees the counts, and opening a list asks them to sign in; no list is in search', async ({ browser }) => {
  const owner = await newMember(browser, 'counted')
  const visitor = await browser.newContext({ baseURL: test.info().project.use.baseURL })
  const page = await visitor.newPage()
  await page.goto(`/u/${owner.handle}`)
  await page.getByRole('link', { name: '0 followers' }).click()
  await expect(page).not.toHaveURL(new RegExp(`/u/${owner.handle}/followers`))
  await expect(page.getByRole('heading', { name: /sign in/i })).toBeVisible()

  await owner.page.goto(`/u/${owner.handle}/followers`)
  await expect(owner.page.getByText('You have no followers yet')).toBeVisible()
  await expect(owner.page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/)

  await visitor.close()
  await owner.context.close()
})

test('behind your own block, the lists say how to see them again', async ({ browser }) => {
  const owner = await newMember(browser, 'blockee')
  const blocker = await newMember(browser, 'blocker')
  expect((await blocker.page.request.put(`/api/v1/members/${owner.handle}/block`)).status()).toBe(204)
  await blocker.page.goto(`/u/${owner.handle}/following`)
  await expect(blocker.page.getByText(`You blocked @${owner.handle}`)).toBeVisible()
  await expect(blocker.page.getByRole('link', { name: 'Go to their profile' })).toBeVisible()

  // To the member they blocked, the blocker does not exist.
  await owner.page.goto(`/u/${blocker.handle}/followers`)
  await expect(owner.page.getByRole('heading', { name: 'Nothing here' })).toBeVisible()

  await owner.context.close()
  await blocker.context.close()
})
