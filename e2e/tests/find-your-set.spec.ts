import { expect, test } from '@playwright/test'
import { newMember } from '../lib/members.ts'

// Find your set (docs/adr/0050, 0051). Step 1: search by place, add a school that is
// not there, be offered it before adding it twice, add it with your years, and see
// the counts. Step 2: the people from your years. The `findYourSet` flag is on in
// development.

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
  await expect(yours.getByRole('link', { name, exact: true })).toBeVisible()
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

// Step 2 (docs/adr/0051): the people from your set and your years, who see you as
// you see them; following one, which tells them where you are from; "I don't know
// this person"; and Only me, which sees nobody until it lets its years in.
test('your set sees each other, a follow says where from, and Only me sees nobody until it lets its years find it', async ({ browser }) => {
  test.setTimeout(120_000)
  const tag = `Zp${Date.now().toString(36)}`
  const name = `Baptist ${tag} High School`
  const ada = await newMember(browser, 'fyp1')
  const bayo = await newMember(browser, 'fyp2')
  const chidi = await newMember(browser, 'fyp3')

  // Ada adds the school, letting her years find her; Bayo finished with her; Chidi, a year
  // behind, keeps Only me.
  const added = await ada.page.request.post('/api/v1/schools', {
    data: {
      kind: 'secondary_school',
      name,
      place: { country: 'NG', state: 'oyo', lga: 'ibadan-north', town: 'Bodija' },
      entry: { startYear: 2003, endYear: 2009, findable: 'years' },
      confirmNew: true,
    },
  })
  expect(added.status()).toBe(201)
  const { slug } = (await added.json()) as { slug: string }
  const address = `/schools/${slug}`
  const join = async (page: typeof ada.page, startYear: number, endYear: number, findable: string) =>
    expect((await page.request.put(`/api/v1/me/schools/${slug}`, { data: { startYear, endYear, findable } })).status()).toBe(200)
  await join(bayo.page, 2004, 2009, 'years')
  await join(chidi.page, 2005, 2010, 'only_me')

  // Ada sees Bayo in her set, and follows him from there.
  const page = ada.page
  await page.goto('/schools')
  await page.getByRole('region', { name: 'Your schools' }).getByRole('link', { name: `See who’s here at ${name}` }).click()
  await page.waitForURL((url) => url.pathname === address)
  const here = page.getByRole('region', { name: 'Who’s here' })
  const set = here.getByRole('list', { name: 'Your 2009 set' })
  await expect(set.getByRole('button', { name: `Follow @${bayo.handle}` })).toBeVisible()
  await expect(set).toContainText('2004–2009')
  // Chidi chose Only me: nowhere in her lists.
  await expect(here).not.toContainText(chidi.handle)
  await set.getByRole('button', { name: `Follow @${bayo.handle}` }).click()
  await expect(set.getByRole('button', { name: `Following @${bayo.handle}` })).toBeVisible()

  // Bayo is told she is from his set.
  const his = bayo.page
  await his.goto('/notifications')
  const told = his.locator('.notification-row').filter({ hasText: 'followed you' }).first()
  await expect(told).toContainText(`From your 2009 set at ${name}`)

  // He does not know her: she leaves his lists, and Undo brings her back.
  await his.goto(address)
  const hisSet = his.getByRole('region', { name: 'Who’s here' }).getByRole('list', { name: 'Your 2009 set' })
  await hisSet.getByRole('button', { name: `I don’t know this person (@${ada.handle})` }).click()
  await expect(his.getByText(`@${ada.handle} is hidden from your lists at this school. Nobody is told.`)).toBeVisible()
  await expect(his.getByRole('region', { name: 'Who’s here' })).toContainText('Nobody from your 2009 set can be shown yet.')
  await his.getByRole('button', { name: 'Undo' }).click()
  await expect(his.getByText('They show in your lists here again.')).toBeVisible()
  await expect(
    his.getByRole('region', { name: 'Who’s here' }).getByRole('list', { name: 'Your 2009 set' }).getByRole('button', { name: `I don’t know this person (@${ada.handle})` }),
  ).toBeVisible()

  // Chidi sees how many, never who, until he lets his years find him. A list's own page
  // sends him back to the school.
  const c = chidi.page
  await c.goto(`${address}/people/years`)
  await c.waitForURL((url) => url.pathname === address)
  const his2 = c.getByRole('region', { name: 'Who’s here' })
  await expect(his2).toContainText('A few people from around your years added this school.')
  await expect(his2).not.toContainText(ada.handle)
  await his2.getByRole('button', { name: 'Let my years find me' }).click()
  await expect(c.getByText('Your years can find you here now')).toBeVisible()
  const around = c.getByRole('region', { name: 'Who’s here' }).getByRole('list', { name: 'Around your years' })
  await expect(around.getByRole('button', { name: `I don’t know this person (@${ada.handle})` })).toBeVisible()
  await expect(around.getByRole('button', { name: `I don’t know this person (@${bayo.handle})` })).toBeVisible()

  await ada.context.close()
  await bayo.context.close()
  await chidi.context.close()
})
