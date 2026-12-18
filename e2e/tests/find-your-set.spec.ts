import { expect, test } from '@playwright/test'
import { newMember } from '../lib/members.ts'

// Find your set, step 1 (docs/adr/0050): search by place, add a school that is not
// there, be offered it before adding it twice, add it with your years, and see the
// counts. The `findYourSet` flag is on in development.

test('a school is searched for by place, added once, found by the next member and counted', async ({ browser }) => {
  test.setTimeout(120_000)
  // A word no other run's school has, so this run's school is the one found.
  const tag = `Zq${Date.now().toString(36)}`
  const name = `Adventist ${tag} Grammar School`
  const ada = await newMember(browser, 'fys1')
  const bayo = await newMember(browser, 'fys2')

  // Ada searches Osun for it: not there yet, so she adds it from the search.
  const page = ada.page
  // The account menu opens it (the sidebar has no room).
  await page.getByLabel('Account menu', { exact: true }).click()
  await page.locator('.account-menu-panel').getByRole('link', { name: 'Find your set' }).click()
  await page.waitForURL((url) => url.pathname === '/schools')
  await expect(page.getByRole('heading', { name: 'Find your school' })).toBeVisible()
  await page.getByRole('combobox', { name: 'State', exact: true }).selectOption({ label: 'Osun' })
  await page.getByRole('textbox', { name: /^Name/ }).fill(`Adventist ${tag}`)
  await page.getByRole('button', { name: 'Search' }).click()
  await expect(page.getByText('No school matches')).toBeVisible()
  await page.getByRole('link', { name: 'Add your school' }).click()

  await page.waitForURL((url) => url.pathname === '/schools/new')
  // The place and name searched for are filled in.
  await expect(page.getByRole('combobox', { name: 'State', exact: true })).toHaveValue('osun')
  await expect(page.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue(`Adventist ${tag}`)
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill(name)
  await page.getByRole('combobox', { name: /^LGA/ }).selectOption({ label: 'Ife Central' })
  await page.getByRole('textbox', { name: 'Town or area', exact: true }).fill('Eleyi')
  await page.getByRole('radio', { name: 'Yes, it is still open' }).check()
  await page.getByRole('spinbutton', { name: 'Started' }).fill('2003')
  await page.getByRole('spinbutton', { name: 'Finished' }).fill('2009')
  // Private until she chooses otherwise.
  await expect(page.getByRole('radio', { name: /^Only me/ })).toBeChecked()
  await page.getByRole('radio', { name: /^My years/ }).check()
  await page.getByRole('button', { name: 'Add this school' }).click()

  await page.waitForURL((url) => url.pathname.startsWith('/schools/') && url.pathname !== '/schools/new')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(name)
  await expect(page.getByText('Added to your schools.')).toBeVisible()
  await expect(page.getByText('Eleyi, Ife Central, Osun').first()).toBeVisible()
  await expect(page.getByText('No one else has added it yet.')).toBeVisible()
  const address = new URL(page.url()).pathname

  // Bayo tries to add it again with short forms: he is offered Ada's school first.
  const his = bayo.page
  await his.goto('/schools/new')
  await his.getByRole('textbox', { name: 'Name', exact: true }).fill(`Adventist ${tag} Gram. Sch.`)
  await his.getByRole('combobox', { name: 'State', exact: true }).selectOption({ label: 'Osun' })
  await his.getByRole('combobox', { name: /^LGA/ }).selectOption({ label: 'Ife Central' })
  await his.getByRole('textbox', { name: 'Town or area', exact: true }).fill('Eleyi')
  await his.getByRole('spinbutton', { name: 'Started' }).fill('2004')
  await his.getByRole('spinbutton', { name: 'Finished' }).fill('2010')
  await his.getByRole('button', { name: 'Add this school' }).click()
  const offered = his.getByRole('region', { name: 'Is it one of these?' })
  await expect(offered).toBeVisible()
  await expect(offered.getByRole('button', { name: 'No, mine is a different school' })).toBeVisible()
  const ours = offered.getByRole('link', { name })
  await expect(ours).toBeVisible()
  // Ada is counted, but never named.
  await expect(offered).toContainText('A few people added it')

  // It is his: he opens it and adds his years there.
  await ours.click()
  await his.waitForURL((url) => url.pathname === address)
  await expect(his.getByRole('heading', { name: 'Were you here?' })).toBeVisible()
  await his.getByRole('spinbutton', { name: 'Started' }).fill('2004')
  await his.getByRole('spinbutton', { name: 'Finished' }).fill('2010')
  await his.getByRole('button', { name: 'Add to my schools' }).click()
  await expect(his.getByText('Added to your schools.')).toBeVisible()
  await expect(his.getByRole('heading', { name: 'Your years here' })).toBeVisible()
  await expect(his.getByText('A few people besides you have added it.')).toBeVisible()

  // His schools: nobody else finished in 2010, and Ada was there in his years.
  await his.goto('/schools')
  const yours = his.getByRole('region', { name: 'Your schools' })
  await expect(yours.getByRole('link', { name })).toBeVisible()
  await expect(yours).toContainText('Your 2010 set:No one yet')
  await expect(yours).toContainText('Around your years:A few people')

  // Settings lists it with who can find him, which he left as "Only me".
  await his.goto('/settings')
  const settings = his.getByRole('region', { name: 'Schools' })
  await expect(settings).toContainText(name)
  await expect(settings).toContainText('2004–2010 · Who can find you: Only me')

  // Removing it takes it off his list only.
  await his.goto(address)
  await his.getByRole('button', { name: 'Remove from my schools' }).click()
  await his.waitForURL((url) => url.pathname === '/schools')
  await expect(his.getByText('Removed from your schools.')).toBeVisible()
  await expect(his.getByRole('region', { name: 'Your schools' })).toHaveCount(0)
  await page.reload()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(name)
  await expect(page.getByText('No one else has added it yet.')).toBeVisible()

  await ada.context.close()
  await bayo.context.close()
})
