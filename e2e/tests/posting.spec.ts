import { expect, test } from '@playwright/test'
import { seedPosts } from '../lib/db.ts'
import { confirmWith, newMember, post, replyBox } from '../lib/members.ts'

test('posts to everyone and the post shows in Latest', async ({ browser }) => {
  const { page, handle, context } = await newMember(browser, 'poster')
  const text = `Hello from ${handle}, first post`
  await post(page, text)

  // Other tests post at the same time, so it need not be first; it must be there.
  await page.reload()
  await expect(page.locator('.post-list article', { hasText: text })).toBeVisible()
  await context.close()
})

/**
 * A post past the 400 characters a list shows whole, with an opening and an ending to
 * look for. `tag` (a hashtag) gives the text a link of its own, which sits beside the
 * card's link rather than inside it.
 */
function longPost(handle: string, tag = '') {
  const opening = `Long post from ${handle}.`
  const ending = `The end of the long post from ${handle}.`
  const text = `${opening}${tag} ${'More than the old limit, said plainly. '.repeat(16)}${ending}`
  expect(text.length).toBeGreaterThan(400)
  expect(text.length).toBeLessThanOrEqual(1000)
  return { opening, ending, text }
}

test('Show more shows the rest of a long post in place, and the post still opens @mobile', async ({ browser }) => {
  const { page, handle, context } = await newMember(browser, 'longer')
  const { opening, ending, text } = longPost(handle)
  // A day old, so the long post is first on the profile with a long list under it.
  await seedPosts(handle, 40)
  await post(page, text, undefined, opening)

  await page.goto(`/u/${handle}`)
  const card = page.getByRole('main').locator('.post-list article', { hasText: opening })
  await expect(card).toBeVisible()
  // In the list: its start and Show more, not its end.
  await expect(card).not.toContainText(ending)
  const more = card.getByRole('button', { name: `Show more of this post by @${handle}` })
  await more.scrollIntoViewIfNeeded()
  const address = page.url()
  const scrolled = await page.evaluate(() => window.scrollY)
  const top = (await card.boundingBox())!.y

  await more.click()
  // All of it, in the same card: the page stays, and nothing above the card moved.
  await expect(card).toContainText(ending)
  await expect(more).toHaveCount(0)
  expect(page.url()).toBe(address)
  expect(await page.evaluate(() => window.scrollY)).toBe(scrolled)
  expect((await card.boundingBox())!.y).toBe(top)

  // Scrolled far away, where the browser stops drawing the card, and back: still whole.
  await page.getByRole('main').locator('.post-list article', { hasText: 'Seeded post 15' }).scrollIntoViewIfNeeded()
  expect(await card.evaluate((el) => el.getBoundingClientRect().bottom)).toBeLessThan(0)
  expect(await card.textContent()).toContain(ending)
  await card.scrollIntoViewIfNeeded()
  await expect(card).toContainText(ending)
  await expect(card.getByRole('button', { name: /Show more/ })).toHaveCount(0)

  // A tap on the text still opens the post.
  await card.getByText(ending).click()
  await expect(page).toHaveURL(/\/p\/[0-9a-f-]{36}$/)
  await expect(page.getByText(ending).first()).toBeVisible()

  // Back on the profile, it is still whole.
  await page.goBack()
  await expect(page).toHaveURL(new RegExp(`/u/${handle}$`))
  await expect(card).toContainText(ending)
  await expect(card.getByRole('button', { name: /Show more/ })).toHaveCount(0)
  await context.close()
})

test('Show more works from the keyboard, and is a link to the post until the page has loaded', async ({ browser }) => {
  const { page, handle, context } = await newMember(browser, 'keyed')
  const { opening, ending, text } = longPost(handle, ' #longread')
  await post(page, text, undefined, opening)

  await page.goto(`/u/${handle}`)
  const card = page.getByRole('main').locator('.post-list article', { hasText: opening })
  const id = (await card.locator('a.post-primary-link').getAttribute('href'))!.replace('/p/', '')
  expect(id).toMatch(/^[0-9a-f-]{36}$/)

  // Before the page's scripts run, or without them, it is the link it always was.
  const html = await (await page.request.get(`/u/${handle}`)).text()
  expect(html).toContain(`<a class="post-more" href="/p/${id}">Show more<span class="sr-only"> of this post by @${handle}</span></a>`)

  await expect(card.getByRole('link', { name: '#longread' })).toBeVisible()
  // Opened with Enter. It goes once used, so focus moves to the
  // text it opened, where a screen reader reads on, instead of falling to the page.
  const more = card.getByRole('button', { name: `Show more of this post by @${handle}` })
  await more.focus()
  await page.keyboard.press('Enter')
  await expect(card).toContainText(ending)
  await expect(more).toHaveCount(0)
  await expect(card.locator('p.post-long')).toBeFocused()
  // Tab carries on from the text, to the controls under it, not back to the top.
  await page.keyboard.press('Tab')
  expect(await card.evaluate((el) => el.contains(document.activeElement))).toBe(true)
  await context.close()
})

test('posts into a community it joined', async ({ browser }) => {
  const { page, handle, context } = await newMember(browser, 'local')
  await page.goto('/c/lagos')
  // The rail lists communities with Join buttons too; this one is the page's own.
  const main = page.getByRole('main')
  await main.getByRole('button', { name: 'Join', exact: true }).click()
  await expect(main.getByRole('button', { name: 'Joined' })).toBeVisible()

  const text = `Traffic report from ${handle}`
  const article = await post(page, text, 'Lagos')
  await expect(article.getByRole('link', { name: 'Lagos' })).toBeVisible()

  await page.goto('/c/lagos')
  await expect(page.locator('article', { hasText: text })).toBeVisible()
  await context.close()
})

test('replies in a thread', async ({ browser }) => {
  const { page, handle, context } = await newMember(browser, 'replier')
  const article = await post(page, `Question from ${handle}`)
  await article.locator('time').click()
  await expect(page).toHaveURL(/\/p\//)

  const reply = `Answer from ${handle}`
  await (await replyBox(page)).fill(reply)
  await page.getByRole('button', { name: 'Reply', exact: true }).click()
  await expect(page.locator('article', { hasText: reply })).toBeVisible()
  await page.reload()
  await expect(page.locator('article', { hasText: reply })).toBeVisible()
  await context.close()
})

test('a like changes at once and survives a reload', async ({ browser }) => {
  const { page, handle, context } = await newMember(browser, 'liker')
  const article = await post(page, `Like me, says ${handle}`)
  const like = article.getByRole('button', { name: /^Like \(0 likes\)$/ })
  await like.click()
  await expect(article.getByRole('button', { name: /^Unlike \(1 like\)$/ })).toHaveAttribute('aria-pressed', 'true')

  await page.reload()
  const again = page.locator('article', { hasText: `Like me, says ${handle}` })
  await expect(again.getByRole('button', { name: /^Unlike \(1 like\)$/ })).toBeVisible()
  await again.getByRole('button', { name: /^Unlike/ }).click()
  await expect(again.getByRole('button', { name: /^Like \(0 likes\)$/ })).toBeVisible()
  await context.close()
})

test('a bookmarked post appears under Bookmarks', async ({ browser }) => {
  const { page, handle, context } = await newMember(browser, 'keeper')
  const text = `Worth keeping, by ${handle}`
  const article = await post(page, text)
  await article.getByRole('button', { name: 'Bookmark', exact: true }).click()
  await expect(article.getByRole('button', { name: 'Remove bookmark' })).toBeVisible()

  await page.goto('/bookmarks')
  await expect(page.locator('article', { hasText: text })).toBeVisible()
  await context.close()
})

test('deletes its own post after confirming', async ({ browser }) => {
  const { page, handle, context } = await newMember(browser, 'deleter')
  const text = `Posted by mistake, ${handle}`
  const article = await post(page, text)
  await article.getByLabel('Post options').click()
  await article.getByRole('button', { name: 'Delete post' }).click()
  await confirmWith(page, 'Delete post')
  await expect(page.locator('article', { hasText: text })).toHaveCount(0)
  await context.close()
})

test('the + button opens the composer with the keyboard ready @mobile', async ({ browser }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile', 'the + button is in the phone layout')
  const { page, context } = await newMember(browser, 'thumb')
  await page.goto('/')
  await page.mouse.wheel(0, 3000)
  await page.getByRole('link', { name: 'New post' }).click()
  await expect(page.getByRole('textbox', { name: 'New post' })).toBeFocused()
  await context.close()
})
