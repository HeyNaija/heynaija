import { expect, test } from '@playwright/test'

// Keke's sources (flags kekeSources, kekeElectoralAct and kekeHistory, on in development): the documents Keke quotes, with a page for each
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

test('the Electoral Act 2026 is public, section by section, and says it is still being checked', async ({ page }) => {
  await page.goto('/sources/electoral-act-2026')
  await page.getByRole('link', { name: '60. Counting of votes and forms', exact: true }).click()
  await expect(page).toHaveURL(/\/sources\/electoral-act-2026\/60$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Section 60: Counting of votes and forms' })).toBeVisible()
  await expect(page.locator('#text')).toContainText('electronically transmit the results from each polling unit to IREV portal')
  await expect(page.getByRole('note').first()).toContainText('This copy is still being checked.')
})

test('a history says whose account it is, and what Keke does not answer from it @mobile', async ({ page }) => {
  await page.goto('/sources/country-study')
  await expect(page.getByRole('heading', { level: 1, name: 'Nigeria: A Country Study' })).toBeVisible()
  await page.getByRole('link', { name: 'Civil War', exact: true }).click()
  await expect(page).toHaveURL(/\/sources\/country-study\/civil-war$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Civil War' })).toBeVisible()
  const notice = page.getByRole('note').first()
  await expect(notice).toContainText('one account of Nigeria’s past: a 1991 study by the US Library of Congress')
  await expect(notice).not.toContainText('legal advice')
  await expect(page.locator('#text')).toContainText('Ojukwu answered the federal decree with the proclamation of the independent Republic of Biafra')
  // The study's own mistakes are listed, each with what is right and where we read it.
  await notice.getByRole('link', { name: 'See the mistakes we know of' }).click()
  const mistakes = page.locator('#left-out')
  await expect(mistakes).toBeInViewport()
  await expect(mistakes).toContainText('Haiti recognised Biafra too.')
  // The contents page, kept hidden behind this one, has a part of the same name.
  await expect(page.getByRole('region', { name: 'About this copy' })).toContainText('Questions about who was right or to blame')
})

test('a section or a source that does not exist is not found', async ({ page }) => {
  await page.goto('/sources/constitution/999')
  await expect(page.getByRole('heading', { level: 1, name: 'Nothing here' })).toBeVisible()
  await page.goto('/sources/no-such-source')
  await expect(page.getByRole('heading', { level: 1, name: 'Nothing here' })).toBeVisible()
})
