import { expect, type Page, test } from '@playwright/test'
import { pool } from '../lib/db.ts'
import { newMember, post, replyBox } from '../lib/members.ts'

// Editing a post (docs/adr/0059): its author can change its words for 60 minutes.

const idOf = async (page: Page, text: string) =>
  (await page.locator('article', { hasText: text }).first().getAttribute('id'))!.replace('post-', '')

/** The post's card on the page in view: the page before it stays in the document, hidden, with a card of its own. */
const cardOf = (page: Page, id: string) => page.locator(`#post-${id}`).filter({ visible: true })

const box = (page: Page) => page.getByRole('textbox', { name: 'Your post' })
const save = (page: Page) => page.getByRole('button', { name: 'Save', exact: true })

test('a post can be edited, and everyone sees that it was and what it said before @mobile', async ({ browser }) => {
  const { page, handle, context } = await newMember(browser, 'editor')
  const visitor = await browser.newContext()
  try {
    const typo = `Good mornin from ${handle} #traffic`
    const fixed = `Good morning from ${handle} #commute`
    const article = await post(page, typo)
    const id = await idOf(page, typo)
    await expect(article.getByText('Edited')).toHaveCount(0)

    await article.getByLabel('Post options').click()
    await article.getByRole('link', { name: 'Edit post' }).click()
    await page.waitForURL((url) => url.pathname === `/p/${id}/edit`)
    await expect(page.getByText(/You can edit this post until \d+:\d\d [ap]m\. You have 5 edits left\./)).toBeVisible()
    // It opens on the post's words, with the caret after them and nothing to save yet.
    await expect(box(page)).toHaveValue(typo)
    await expect(box(page)).toBeFocused()
    expect(await box(page).evaluate((el: HTMLTextAreaElement) => el.selectionStart)).toBe(typo.length)
    await expect(save(page)).toBeDisabled()
    // Only what an edit can change is offered.
    for (const name of [/Add images/, 'Poll']) await expect(page.getByRole('button', { name })).toHaveCount(0)

    await box(page).fill(fixed)
    await save(page).click()
    await page.waitForURL((url) => url.pathname === `/p/${id}`)
    await expect(page.getByRole('region', { name: 'Notifications' }).getByText('Your post has been edited')).toBeVisible()
    const edited = cardOf(page, id)
    await expect(edited).toContainText(fixed)
    await expect(edited.getByRole('link', { name: 'Edited' })).toBeVisible()

    // Going back to the feed shows the new words too.
    await page.goto('/')
    await expect(cardOf(page, id)).toContainText(fixed)

    // A visitor sees the mark and reads what it said.
    const reader = await visitor.newPage()
    await reader.goto(`/p/${id}`)
    await cardOf(reader, id).getByRole('link', { name: 'Edited' }).click()
    await reader.waitForURL((url) => url.pathname === `/p/${id}/history`)
    const versions = reader.getByRole('list', { name: 'Versions, newest first' }).getByRole('listitem')
    await expect(versions).toHaveCount(2)
    await expect(versions.nth(0)).toContainText('Now')
    await expect(versions.nth(0)).toContainText(fixed)
    await expect(versions.nth(1)).toContainText('As first posted')
    await expect(versions.nth(1)).toContainText(typo)
  } finally {
    await context.close()
    await visitor.close()
  }
})

test('an edit keeps the links behind the words it leaves alone', async ({ browser }) => {
  const { page, handle, context } = await newMember(browser, 'linker')
  try {
    await page.goto('/')
    const composer = page.getByRole('textbox', { name: 'New post' })
    await composer.click()
    await composer.fill(`By ${handle}: read `)
    await page.getByRole('button', { name: 'Link', exact: true }).click()
    await page.getByLabel('Words', { exact: true }).fill('this report')
    await page.getByLabel('Link', { exact: true }).last().fill('https://example.com/report')
    await page.getByRole('button', { name: 'Add', exact: true }).click()
    await page.getByRole('button', { name: 'Post', exact: true }).click()
    const article = page.locator('article', { hasText: `By ${handle}` }).first()
    await expect(article.getByRole('link', { name: /this report/ })).toHaveAttribute('href', 'https://example.com/report')
    const id = await idOf(page, `By ${handle}`)

    await page.goto(`/p/${id}/edit`)
    await expect(save(page)).toBeDisabled()
    // Words typed in front of the link move it along.
    await box(page).click()
    await box(page).press('ControlOrMeta+ArrowUp')
    await box(page).pressSequentially('Today. ')
    await save(page).click()
    await page.waitForURL((url) => url.pathname === `/p/${id}`)
    const edited = cardOf(page, id)
    await expect(edited).toContainText(`By ${handle}: read this report`)
    await expect(edited).toContainText('Today. ')
    await expect(edited.getByRole('link', { name: /this report/ })).toHaveAttribute('href', 'https://example.com/report')
  } finally {
    await context.close()
  }
})

test('there is no Edit on a reply, on someone else’s post, or after the hour', async ({ browser }) => {
  const { page, handle, context } = await newMember(browser, 'late')
  const other = await newMember(browser, 'other')
  try {
    const text = `Too late to change, by ${handle}`
    await post(page, text)
    const id = await idOf(page, text)

    await page.goto(`/p/${id}`)
    const reply = `My own reply, by ${handle}`
    const answer = await replyBox(page, id)
    await answer.fill(reply)
    await answer.locator('xpath=ancestor::form').getByRole('button', { name: 'Reply', exact: true }).click()
    const replied = page.locator('article', { hasText: reply }).first()
    await replied.getByLabel('Post options').click()
    await expect(replied.getByRole('button', { name: 'Delete post' })).toBeVisible()
    await expect(replied.getByRole('link', { name: 'Edit post' })).toHaveCount(0)

    await other.page.goto(`/p/${id}/edit`)
    await expect(other.page.getByRole('heading', { name: 'Nothing here' })).toBeVisible()

    await pool().query(`update posts set created_at = now() - interval '61 minutes' where id = $1`, [id])
    await page.goto(`/p/${id}`)
    const mine = cardOf(page, id)
    await mine.getByLabel('Post options').click()
    await expect(mine.getByRole('button', { name: 'Delete post' })).toBeVisible()
    await expect(mine.getByRole('link', { name: 'Edit post' })).toHaveCount(0)
    await page.goto(`/p/${id}/edit`)
    await expect(page.getByRole('heading', { name: 'This post can’t be edited' })).toBeVisible()
  } finally {
    await context.close()
    await other.context.close()
  }
})
