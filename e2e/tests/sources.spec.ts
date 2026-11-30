import { expect, test } from '@playwright/test'

// Keke's sources (flag kekeSources, on in development): the documents Keke quotes, with a page for each
// section that Keke links to. What those pages must always do is pinned here: list the
// section, show its exact words, and say the copy is still being checked until a
// person has checked it. Once someone has (`checked` in the API's source file), the
// notice test below changes with it.
test('the Constitution is public, section by section, and says it is still being checked @mobile', async ({ page }) => {
  await page.goto('/sources/constitution')
  await expect(page.getByRole('heading', { level: 1, name: 'Constitution of the Federal Republic of Nigeria 1999' })).toBeVisible()
  const section = page.getByRole('link', { name: '134. Election: two or more Presidential candidates', exact: true })
  await expect(section).toHaveAttribute('href', '/sources/constitution/134')

  await section.click()
  await expect(page).toHaveURL(/\/sources\/constitution\/134$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Section 134: Election: two or more Presidential candidates' })).toBeVisible()
  const text = page.locator('#text')
  await expect(text).toContainText(
    '(1) A candidate for an election to the office of President shall be deemed to have been duly elected, where, there being only two candidates for the election -',
  )
  await expect(text).toContainText('(a) he has the majority of votes cast at the election; and')
  await expect(page.getByRole('note').first()).toContainText('This copy is still being checked.')
  await expect(page.getByRole('note').first()).toContainText('It is not legal advice.')
  await expect(page.locator('#changed-by')).toContainText('(Fourth Alteration No.9) Act 2017')
})

test('a section or a source that does not exist is not found', async ({ page }) => {
  await page.goto('/sources/constitution/999')
  await expect(page.getByRole('heading', { level: 1, name: 'Nothing here' })).toBeVisible()
  await page.goto('/sources/no-such-source')
  await expect(page.getByRole('heading', { level: 1, name: 'Nothing here' })).toBeVisible()
})
