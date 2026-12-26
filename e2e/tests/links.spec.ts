import { expect, test } from '@playwright/test'
import { seedLinkPreview, seedXPostPreview } from '../lib/db.ts'
import { expectNoHorizontalScroll } from '../lib/layout.ts'
import { newMember, post } from '../lib/members.ts'

test('a web address in a post is a link, and the rest of the post still opens it @mobile', async ({ browser }) => {
  const { page, handle, context } = await newMember(browser, 'linker')
  const address = 'https://links.e2e.test/story?a=1'
  const text = `Worth a read (${address}), says ${handle}.`
  const article = await post(page, text, undefined, `says ${handle}`)

  // The brackets and the comma are the sentence's, not the address's.
  const link = article.locator('a.post-link')
  await expect(link).toHaveAttribute('href', address)
  await expect(link).toHaveAttribute('target', '_blank')
  await expect(link).toHaveAttribute('rel', /nofollow/)
  await expect(link).toHaveAttribute('rel', /noopener/)
  await expect(link.locator('[aria-hidden="true"]')).toHaveText('links.e2e.test/story?a=1')
  await expect(article).toContainText('Worth a read (')
  await expect(article).toContainText(`), says ${handle}.`)

  // The text beside the address opens the post, as in any other post.
  await article.getByText('Worth a read').click()
  await expect(page).toHaveURL(/\/p\/[0-9a-f-]{36}/)
  await expect(page.locator('article').first().locator('a.post-link')).toBeVisible()
  await context.close()
})

test('a long address is shortened on screen and read out in full @mobile', async ({ browser }) => {
  const { page, handle, context } = await newMember(browser, 'longlink')
  const address = `https://www.links.e2e.test/${'a-very-long-section/'.repeat(5)}end`
  const article = await post(page, `see ${address} from ${handle}`, undefined, `from ${handle}`)
  const link = article.locator('a.post-link')
  await expect(link.locator('[aria-hidden="true"]')).toHaveText(/^links\.e2e\.test\/a-very-long-sect…$/)
  await expect(link.locator('.sr-only')).toHaveText(address)
  await expect(link).toHaveAttribute('href', address)
  await expectNoHorizontalScroll(article)
  await context.close()
})

test('a post whose page has been read shows a card for it, which opens the page in a new tab @mobile', async ({ browser }) => {
  const { page, handle, context } = await newMember(browser, 'carder')
  const address = `https://links.e2e.test/card-${Date.now()}/story`
  await seedLinkPreview(address, { title: 'Lagos clears its drains', description: 'Residents say the rains will tell. '.repeat(8) })

  const article = await post(page, `Good news ${address} from ${handle}`, undefined, `Good news`)
  const card = article.getByRole('link', { name: /Lagos clears its drains/ })
  await expect(card).toBeVisible()
  await expect(card).toHaveAttribute('href', address)
  await expect(card).toHaveAttribute('target', '_blank')
  await expect(card).toContainText('links.e2e.test') // the real host, in the card itself
  await expect(card).toContainText('opens in a new tab')
  await expect(card.locator('.link-card-text')).toBeVisible()
  await expectNoHorizontalScroll(card)
  // A long description is cut, not allowed to stretch the card.
  expect((await card.boundingBox())!.height).toBeLessThan(200)

  // The card is on the post's own page too, and the post is not duplicated into the page's link.
  await article.getByText('Good news').click()
  await expect(page).toHaveURL(/\/p\//)
  await expect(page.getByRole('link', { name: /Lagos clears its drains/ })).toBeVisible()
  await context.close()
})

test('a post on X is read here: its author, day and all its words, and the card opens it on X @mobile', async ({ browser }) => {
  const { page, handle, context } = await newMember(browser, 'xcard')
  const address = `https://x.com/e2e/status/${Date.now()}?s=46`
  await seedXPostPreview(address, { name: 'Lagos Trains', handle: '@lagostrains', words: 'The Red Line runs late tonight.\n\nLast train: 11 pm.', hasMedia: true })

  const article = await post(page, `Good news ${address} from ${handle}`, undefined, 'Good news')
  const card = article.getByRole('link', { name: /Lagos Trains/ })
  await expect(card).toBeVisible()
  await expect(card).toHaveAttribute('href', address)
  await expect(card).toHaveAttribute('target', '_blank')
  await expect(card).toHaveAttribute('rel', /noreferrer/)
  await expect(card).toContainText('@lagostrains')
  await expect(card.locator('time')).toHaveText('13 Oct 2024')
  // Its line breaks are kept.
  expect(await card.locator('.link-card-words').innerText()).toBe('The Red Line runs late tonight.\n\nLast train: 11 pm.')
  await expect(card).toContainText('See the picture or video on X')
  await expect(card).toContainText('opens in a new tab')
  await expectNoHorizontalScroll(card)
  await context.close()
})

test('an address nobody has read yet shows no card, only the link', async ({ browser }) => {
  const { page, handle, context } = await newMember(browser, 'nocard')
  // The API refuses to read pages from this machine, so this one stays unread.
  const article = await post(page, `no preview for https://links.e2e.test/unread-${Date.now()} from ${handle}`, undefined, `no preview for`)
  await expect(article.locator('a.post-link')).toBeVisible()
  await expect(article.locator('.link-card')).toHaveCount(0)
  await context.close()
})

test('words chosen in the box, or written in the Link panel, become a link to the address, which shows on hover', async ({ browser }) => {
  const { page, handle, context } = await newMember(browser, 'wordlink')
  await page.goto('/')
  const box = page.getByRole('textbox', { name: 'New post' })
  await box.click()
  // A line break before the links: the form sends it as "\r\n", and the links must still sit on their words.
  await box.fill(`Hello\nRead this article from ${handle}`)

  // Words already in the box: choose them, then Link. The panel offers them, and Add leaves the text as it was.
  await box.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(11, 23))
  await page.getByRole('button', { name: 'Link', exact: true }).click()
  await expect(page.getByLabel('Words')).toHaveValue('this article')
  await page.getByRole('textbox', { name: 'Link', exact: true }).fill('links.e2e.test/article')
  await page.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(box).toHaveValue(`Hello\nRead this article from ${handle}`)

  // New words, written in the panel, go in at the caret.
  await box.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(el.value.length, el.value.length))
  await page.getByRole('button', { name: 'Link', exact: true }).click()
  await page.getByLabel('Words').fill('and this one')
  await page.getByRole('textbox', { name: 'Link', exact: true }).fill('https://www.other.e2e.test/x')
  await page.getByRole('textbox', { name: 'Link', exact: true }).press('Enter')
  await expect(box).toHaveValue(`Hello\nRead this article from ${handle} and this one`)

  // Words that read as an address are refused.
  await page.getByRole('button', { name: 'Link', exact: true }).click()
  await page.getByLabel('Words').fill('paypal.com')
  await page.getByRole('textbox', { name: 'Link', exact: true }).fill('https://evil.e2e.test/')
  await page.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(page.getByRole('alert').filter({ hasText: 'cannot be a web address' })).toBeVisible()
  await page.getByRole('textbox', { name: 'Link', exact: true }).press('Escape')

  await page.getByRole('button', { name: 'Post', exact: true }).click()
  const article = page.locator('article', { hasText: `from ${handle}` }).first()
  const first = article.locator('a.post-link', { hasText: 'this article' })
  // The words, then the site they open, on screen for everyone; the full address shows on hover.
  await expect(first.locator('.post-link-site')).toHaveText(' (links.e2e.test)')
  await expect(first.locator('.post-link-site')).toBeVisible()
  await expect(first).toHaveAccessibleName('this article (links.e2e.test)')
  await expect(first).toHaveAttribute('title', 'https://links.e2e.test/article')
  await expect(first).toHaveAttribute('href', 'https://links.e2e.test/article')
  await expect(first).toHaveAttribute('target', '_blank')
  const second = article.locator('a.post-link', { hasText: 'and this one' })
  await expect(second).toHaveAccessibleName('and this one (other.e2e.test)')
  await expect(second).toHaveAttribute('href', 'https://www.other.e2e.test/x')
  await context.close()
})
