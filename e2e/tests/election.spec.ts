import { expect, test } from '@playwright/test'

// The 2027 election guide (flag electionGuide, on in development). Keke answers from this
// page, so what it must always say is pinned here: the two dates, where they come from,
// and that INEC, not HeyNaija, is the authority.
test('the election guide is public, gives the two dates and sends people to INEC @mobile', async ({ page }) => {
  await page.goto('/election')
  await expect(page.getByRole('heading', { level: 1, name: '2027 general elections: a guide' })).toBeVisible()
  await expect(page.getByText(/^Checked on \d+ \w+ \d{4}$/)).toBeVisible()
  await expect(page.getByRole('note')).toContainText('If this page and INEC disagree, INEC is right.')

  const dates = page.locator('#dates')
  await expect(dates).toContainText('Saturday 16 January 2027: the election of the President and the National Assembly.')
  await expect(dates).toContainText('Saturday 6 February 2027: the election of state governors and the State Houses of Assembly.')
  await expect(dates.getByRole('link', { name: 'INEC’s election calendar' })).toHaveAttribute('href', 'https://www.inecnigeria.org/elections/calendar')

  // Links out open in a new tab, and go to INEC's own tools rather than a copy of them.
  const unit = page.locator('#polling-unit').getByRole('link', { name: 'INEC’s Polling Unit Locator' })
  await expect(unit).toHaveAttribute('href', 'https://cvr.inecnigeria.org/pu')
  await expect(unit).toHaveAttribute('target', '_blank')
  await expect(page.locator('#results').getByRole('link', { name: 'inecelectionresults.ng' })).toHaveAttribute('href', 'https://inecelectionresults.ng/')
  await expect(page.locator('#results')).toContainText('HeyNaija does not count votes and will not name a winner before INEC does.')

  // Keke lists the guide among the pages it answers from.
  await page.goto('/about/keke')
  await expect(page.locator('#pages').getByRole('link', { name: '2027 general elections: a guide' })).toHaveAttribute('href', '/election')
})

// Rule 7 (elections) is on the rules page, which Keke also answers from, and the guide sends
// people to it and to the report reason that goes with it.
test('the rules say what is not allowed around elections, and the guide points to them @mobile', async ({ page }) => {
  await page.goto('/rules')
  const rules = page.locator('#rules ol > li')
  await expect(rules).toHaveCount(7)
  const elections = rules.nth(6)
  await expect(elections.locator('strong').first()).toHaveText('Elections.')
  await expect(elections).toContainText('Do not post a result as final before INEC declares it.')
  await expect(elections).toContainText('(Electoral Act 2026, section 100)')

  await page.goto('/election')
  const checking = page.locator('#checking')
  await expect(checking).toContainText('choose False election information')
  await expect(checking.getByRole('link', { name: 'the rules' })).toHaveAttribute('href', '/rules#rules')
})
