import { expect, test } from '@playwright/test'
import { grantModerator } from '../lib/cli.ts'
import { accountMenu, confirmWith, newMember } from '../lib/members.ts'

// Find your set (docs/adr/0050, 0051, 0052). Step 1: search by place, add a school that is
// not there, be offered it before adding it twice, add it with your years, and see
// the counts. Step 2: the people from your years. Step 3: members correct the list,
// merge a school added twice and undo. The `findYourSet` flag is on in development.

// A word in a school's name that no other school has, not even a retry's or a parallel
// run's. Search finds a name spelt a little differently (a word similarity of 0.45), so
// two tags made from the time seconds apart, or two short tags after the same first word,
// find each other; 16 random letters keep it under that.
function freshTag(prefix: string): string {
  const letters = 'abcdefghijklmnopqrstuvwxyz0123456789'
  return prefix + Array.from({ length: 16 }, () => letters[Math.floor(Math.random() * letters.length)]).join('')
}

test('a school is searched for by place, added once, found by the next member and counted', async ({ browser }) => {
  test.setTimeout(120_000)
  const tag = freshTag('Zq')
  // Its tag is its only telling word: adding a school offers any other in the same LGA that
  // shares one ("Adventist"), such as an earlier attempt's, and "Grammar School" says nothing.
  const name = `${tag} Grammar School`
  const ada = await newMember(browser, 'fys1')
  const bayo = await newMember(browser, 'fys2')

  // Ada searches Osun for it: not there yet, so she adds it from the search.
  const page = ada.page
  // The account menu opens it (the sidebar has no room).
  await accountMenu(page).click()
  await page.locator('.account-menu-panel').getByRole('link', { name: 'Find your set' }).click()
  await page.waitForURL((url) => url.pathname === '/schools')
  await expect(page.getByRole('heading', { name: 'Find your school' })).toBeVisible()
  await page.getByRole('combobox', { name: 'State', exact: true }).selectOption({ label: 'Osun' })
  await page.getByRole('searchbox', { name: 'Name of the school' }).fill(tag)
  await page.getByRole('button', { name: 'Search' }).click()
  await expect(page.getByRole('heading', { name: 'No school matches' })).toBeVisible()
  await page.getByRole('link', { name: 'Add your school' }).click()

  await page.waitForURL((url) => url.pathname === '/schools/new')
  // The place and name searched for are filled in.
  await expect(page.getByRole('combobox', { name: 'State', exact: true })).toHaveValue('osun')
  await expect(page.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue(tag)
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill(name)
  await page.getByRole('combobox', { name: /^LGA/ }).selectOption({ label: 'Ife Central' })
  await page.getByRole('textbox', { name: 'Town or area', exact: true }).fill('Eleyi')
  await page.getByRole('spinbutton', { name: 'Started' }).fill('2003')
  await page.getByRole('spinbutton', { name: 'Finished', exact: true }).fill('2009')
  // Open to her school until she chooses otherwise (docs/adr/0055).
  await expect(page.getByRole('radio', { name: /^Anyone from this school/ })).toBeChecked()
  await page.getByRole('radio', { name: /^My years/ }).check()
  await page.locator('summary', { hasText: 'More about the school' }).click()
  await page.getByRole('radio', { name: 'Yes, it is still open' }).check()
  await page.getByRole('button', { name: 'Add this school' }).click()

  await page.waitForURL((url) => url.pathname.startsWith('/schools/') && url.pathname !== '/schools/new')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(name)
  // Her page there opens on what adding it gave her: her set and its circle.
  await expect(page.getByRole('region', { name: 'Added to your schools' })).toContainText('You’re in the 2009 set')
  await expect(page.getByRole('region', { name: 'Your years here' })).toContainText('Members from your years can find you.')
  await expect(page.getByText('Eleyi, Ife Central, Osun').first()).toBeVisible()
  await expect(page.getByText('No one else has added it yet.')).toBeVisible()
  const address = new URL(page.url()).pathname

  // Bayo tries to add it again with short forms: he is offered Ada's school first.
  const his = bayo.page
  await his.goto('/schools/new')
  await his.getByRole('textbox', { name: 'Name', exact: true }).fill(`${tag} Gram. Sch.`)
  await his.getByRole('combobox', { name: 'State', exact: true }).selectOption({ label: 'Osun' })
  await his.getByRole('combobox', { name: /^LGA/ }).selectOption({ label: 'Ife Central' })
  await his.getByRole('textbox', { name: 'Town or area', exact: true }).fill('Eleyi')
  await his.getByRole('spinbutton', { name: 'Started' }).fill('2004')
  await his.getByRole('spinbutton', { name: 'Finished', exact: true }).fill('2010')
  await his.getByRole('radio', { name: /^Only me/ }).check()
  await his.getByRole('button', { name: 'Add this school' }).click()
  const offered = his.getByRole('region', { name: 'Is it one of these?' })
  await expect(offered).toBeVisible()
  await expect(offered.getByRole('button', { name: 'No, mine is a different school' })).toBeVisible()
  const ours = offered.getByRole('link', { name })
  await expect(ours).toBeVisible()
  // Ada is counted, but never named.
  await expect(offered).toContainText('A few people added it')

  // It is his: he opens it, and what he typed is there, his choice included.
  await ours.click()
  await his.waitForURL((url) => url.pathname === address)
  await expect(his.getByRole('heading', { name: 'Were you here?' })).toBeVisible()
  await expect(his.getByRole('spinbutton', { name: 'Started' })).toHaveValue('2004')
  await expect(his.getByRole('spinbutton', { name: 'Finished', exact: true })).toHaveValue('2010')
  await expect(his.getByRole('radio', { name: /^Only me/ })).toBeChecked()
  await his.getByRole('radio', { name: /^Anyone from this school/ }).check()
  await his.getByRole('button', { name: 'Add to my schools' }).click()
  // Not left on the form: the top of the school's page, now one of his.
  await his.waitForURL((url) => url.pathname === address && url.searchParams.get('added') === '1')
  const welcome = his.getByRole('region', { name: 'Added to your schools' })
  await expect(welcome).toContainText('You’re in the 2010 set')
  await expect(welcome).toBeInViewport()
  await expect(his.getByRole('button', { name: 'Add to my schools' })).toHaveCount(0)
  const years = his.getByRole('region', { name: 'Your years here' })
  await expect(years).toContainText('2004–2010 · 2010 set')
  await expect(years).toContainText('Anyone from this school can find you.')
  await expect(his.getByText('A few people besides you have added it.')).toBeVisible()

  // His schools: nobody else finished in 2010, and Ada was there in his years.
  await his.goto('/schools')
  const yours = his.getByRole('region', { name: 'Your schools' })
  await expect(yours.getByRole('link', { name, exact: true })).toBeVisible()
  await expect(yours).toContainText('Your 2010 set:No one yet')
  await expect(yours).toContainText('Around your years:A few people')

  // Settings lists it with who can find him, as he chose on the school's page.
  await his.goto('/settings')
  // Settings sends the browser on to Kratos and back with ?flow= for its sign-in form; leaving before then lands back here.
  await his.waitForURL((url) => url.searchParams.has('flow'))
  const settings = his.getByRole('region', { name: 'Schools' })
  await expect(settings).toContainText(name)
  await expect(settings).toContainText('2004–2010 · Who can find you: Anyone from this school')

  // Removing it takes it off his list only.
  await his.goto(address)
  await his.getByRole('link', { name: 'Change your years here' }).click()
  await his.waitForURL((url) => url.pathname === `${address}/years`)
  await his.getByRole('button', { name: 'Remove from my schools' }).click()
  await confirmWith(his, 'Remove')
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
test('your set sees each other and who they were there, a follow says where from, Only me sees nobody until it lets its years find it, and a picked set counts', async ({ browser }) => {
  test.setTimeout(120_000)
  const tag = freshTag('Zp')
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
  // The button changes at once; the follow is stored when its request comes back.
  const stored = page.waitForResponse((r) => r.request().method() === 'POST' && !!r.request().headers()['next-action'])
  await set.getByRole('button', { name: `Follow @${bayo.handle}` }).click()
  await expect(set.getByRole('button', { name: `Following @${bayo.handle}` })).toBeVisible()
  await stored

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

  // Ada says who she was there (docs/adr/0051, who is who): Bayo sees it in his list,
  // and her Settings shows it.
  await page.goto(address)
  await page.getByRole('link', { name: 'Add the name you went by' }).click()
  await page.waitForURL((url) => url.pathname === `${address}/years`)
  await page.getByLabel('The name you went by').fill('Ada Nwosu')
  await page.getByLabel('Class or house').fill('SS3B')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await page.waitForURL((url) => url.pathname === address)
  await expect(page.getByRole('status').filter({ hasText: 'Saved.' })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Your years here' })).toContainText('At school: Ada Nwosu · SS3B')
  await his.goto(address)
  await expect(his.getByRole('region', { name: 'Who’s here' }).getByRole('list', { name: 'Your 2009 set' })).toContainText(
    'At school: Ada Nwosu · SS3B',
  )
  await page.goto('/settings')
  // As above: wait for its sign-in form before this page goes anywhere else.
  await page.waitForURL((url) => url.searchParams.has('flow'))
  await expect(page.getByRole('region', { name: 'Schools' })).toContainText('At school: Ada Nwosu · SS3B')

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
  await expect(c.getByRole('region', { name: 'Your years here' })).toContainText('Members from your years can find you.')
  const around = c.getByRole('region', { name: 'Who’s here' }).getByRole('list', { name: 'Around your years' })
  await expect(around.getByRole('button', { name: `I don’t know this person (@${ada.handle})` })).toBeVisible()
  await expect(around.getByRole('button', { name: `I don’t know this person (@${bayo.handle})` })).toBeVisible()

  // Chidi repeated a class: he picks the 2009 set he started with (docs/adr/0051,
  // picking your set), and he and Ada are in each other's set.
  const more = c.locator('summary', { hasText: 'Left early, repeated a class or in two sets?' })
  await c.goto(`${address}/years`)
  // The form shows the new choice too, so saving it does not put Only me back.
  await expect(c.getByRole('radio', { name: /^My years/ })).toBeChecked()
  await more.click()
  await c.getByLabel('Your set, if it isn’t the year you finished').fill('2009')
  await c.getByRole('button', { name: 'Save', exact: true }).click()
  await c.waitForURL((url) => url.pathname === address)
  await expect(c.getByRole('status').filter({ hasText: 'Saved.' })).toBeVisible()
  await expect(c.getByRole('region', { name: 'Your years here' })).toContainText('2005–2010 · 2009 set')
  const hisSet2 = c.getByRole('region', { name: 'Who’s here' }).getByRole('list', { name: 'Your 2009 set' })
  await expect(hisSet2.getByRole('button', { name: `I don’t know this person (@${ada.handle})` })).toBeVisible()
  await expect(hisSet2.getByRole('button', { name: `I don’t know this person (@${bayo.handle})` })).toBeVisible()
  await page.goto(address)
  await expect(
    page.getByRole('region', { name: 'Who’s here' }).getByRole('list', { name: 'Your 2009 set' }).getByRole('button', { name: `I don’t know this person (@${chidi.handle})` }),
  ).toBeVisible()
  // He finished with the 2010 class, so he is in that set too. Two sets more than 2
  // years apart are refused in words.
  await c.goto(`${address}/years`)
  // Open already: he picked a set there.
  await c.getByLabel('Your other set').fill('2012')
  await c.getByRole('button', { name: 'Save', exact: true }).click()
  // (The field's hint says the same, so look for the refusal itself.)
  await expect(c.getByRole('alert').filter({ hasText: 'Your two sets can be at most 2 years apart.' })).toBeVisible()
  // The form is drawn again with what he sent, so he only puts the year right.
  await expect(c.getByLabel('Your other set')).toHaveValue('2012')
  await c.getByLabel('Your other set').fill('2010')
  await c.getByRole('button', { name: 'Save', exact: true }).click()
  await c.waitForURL((url) => url.pathname === address)
  await expect(c.getByRole('status').filter({ hasText: 'Saved.' })).toBeVisible()
  await expect(c.getByRole('region', { name: 'Your years here' })).toContainText('2005–2010 · 2009 and 2010 sets')
  const both = c.getByRole('region', { name: 'Who’s here' }).getByRole('list', { name: 'Your 2009 and 2010 sets' })
  await expect(both.getByRole('button', { name: `I don’t know this person (@${ada.handle})` })).toBeVisible()
  // A set that does not fit his years is refused in words.
  await c.goto(`${address}/years`)
  await c.getByLabel('Your set, if it isn’t the year you finished').fill('2016')
  await c.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(c.getByText('Pick a set within 2 years of the year you finished.')).toBeVisible()

  await ada.context.close()
  await bayo.context.close()
  await chidi.context.close()
})

/** Adds a school over HTTP as `page`'s member, with their years, and gives its address. */
async function addSchool(page: import('@playwright/test').Page, name: string, town: string) {
  const added = await page.request.post('/api/v1/schools', {
    data: {
      kind: 'secondary_school',
      name,
      place: { country: 'NG', state: 'osun', lga: 'ife-central', town },
      entry: { startYear: 2003, endYear: 2009, findable: 'years' },
      confirmNew: true,
    },
  })
  expect(added.status()).toBe(201)
  return `/schools/${((await added.json()) as { slug: string }).slug}`
}

// Step 3 (docs/adr/0052): a member alone at a school changes it at once; once another
// member is there, a change waits for an answer, and an undo is a change like any other.
test('a change goes live at once for a member alone, then waits for another member’s answer', async ({ browser }) => {
  test.setTimeout(150_000)
  const tag = freshTag('Zc')
  const name = `Methodist ${tag} Grammar School`
  const ada = await newMember(browser, 'fyc1')
  const bayo = await newMember(browser, 'fyc2')
  const address = await addSchool(ada.page, name, 'Eleyi')

  // Ada is alone there, so her new name is live at once.
  const page = ada.page
  await page.goto(address)
  await page.getByRole('list', { name: 'Correct this school' }).getByRole('link', { name: 'Suggest a change' }).click()
  await page.waitForURL((url) => url.pathname === `${address}/change`)
  await expect(page.getByRole('heading', { level: 1, name: 'Suggest a change' })).toBeVisible()
  const rename = page.getByRole('form', { name: 'Change a name' })
  await rename.getByRole('textbox', { name: 'Name', exact: true }).fill(`Methodist ${tag} High School`)
  await rename.getByRole('button', { name: 'Change the name' }).click()
  await page.waitForURL((url) => url.pathname === `${address}/history`)
  await expect(page.getByText('Your change is live.')).toBeVisible()
  const renamed = page.getByRole('listitem').filter({ has: page.getByRole('heading', { name: 'Name change' }) })
  await expect(renamed).toContainText('Live')
  await expect(renamed).toContainText(`Methodist ${tag} High School`)
  await page.goto(address)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(`Methodist ${tag} High School`)

  // Bayo was there too. Now Ada's change to the details waits for him.
  expect((await bayo.page.request.put(`/api/v1${address.replace('/schools/', '/me/schools/')}`, { data: { startYear: 2004, endYear: 2009, findable: 'years' } })).status()).toBe(200)
  await page.goto(`${address}/change`)
  const details = page.getByRole('form', { name: 'Details' })
  await details.getByRole('radio', { name: 'No, it has closed' }).check()
  await details.getByRole('spinbutton', { name: 'Year it closed' }).fill('2011')
  await details.getByRole('button', { name: 'Change the details' }).click()
  await page.waitForURL((url) => url.pathname === `${address}/history`)
  await expect(page.getByText('Your change waits for other members’ answers.')).toBeVisible()
  const closing = page.getByRole('listitem').filter({ has: page.getByRole('heading', { name: 'Details change' }) })
  await expect(closing).toContainText('Waiting for answers')
  // Nobody is named on the History page.
  await expect(page.locator('main')).not.toContainText(`@${ada.handle}`)

  // Bayo finds it waiting for him on Find your set, and says yes.
  const his = bayo.page
  await his.goto('/schools')
  const questions = his.getByRole('region', { name: 'Waiting for your answer' })
  const question = questions.getByRole('listitem').filter({ has: his.getByRole('heading', { name: 'Details change' }) })
  await expect(question).toContainText(`Methodist ${tag} High School`)
  await question.getByRole('group', { name: 'Your answer' }).getByRole('button', { name: 'Yes' }).click()
  await expect(his.getByText('Your answer is saved. The change is live now.')).toBeVisible()
  await expect(his.getByRole('region', { name: 'Waiting for your answer' })).toHaveCount(0)
  await his.goto(address)
  await expect(his.getByText('Closed in 2011').first()).toBeVisible()

  // Bayo suggests undoing it; it waits for Ada, who says no.
  await his.goto(`${address}/history`)
  await his.getByRole('listitem').filter({ has: his.getByRole('heading', { name: 'Details change' }) }).getByRole('button', { name: 'Undo' }).click()
  await expect(his.getByText('Your undo waits for other members’ answers.')).toBeVisible()
  await page.goto(`${address}/history`)
  const undo = page.getByRole('listitem').filter({ has: page.getByRole('heading', { name: /^Undo of a/ }) })
  await undo.getByRole('group', { name: 'Your answer' }).getByRole('button', { name: 'No' }).click()
  await expect(page.getByText('Your answer is saved.', { exact: true })).toBeVisible()
  await expect(undo).toContainText('Yes 1 · No 1')
  await expect(undo.getByRole('button', { name: 'No' })).toHaveAttribute('aria-pressed', 'true')
})

// A school added twice is merged when both schools' members agree. A member moved by the
// merge can go back with "This isn’t my school". Report this school reaches site
// moderators, who close it and can lock the school's details.
test('a school added twice is merged, a moved member goes back, and a report reaches moderators', async ({ browser }) => {
  test.setTimeout(150_000)
  const tag = freshTag('Zm')
  const name = `Anglican ${tag} Grammar School`
  const other = `Anglican ${tag} Gram Sch Ileyi`
  const ada = await newMember(browser, 'fym1')
  const bayo = await newMember(browser, 'fym2')
  const mod = await newMember(browser, 'fym3')
  grantModerator(mod.handle)
  const ours = await addSchool(ada.page, name, 'Eleyi')
  const his = await addSchool(bayo.page, other, 'Ileyi')

  // Bayo finds Ada's school from his and says it is the same school.
  const page = bayo.page
  await page.goto(his)
  await page.getByRole('link', { name: 'Same school as another?' }).click()
  await page.waitForURL((url) => url.pathname === `${his}/same`)
  await page.getByRole('textbox', { name: 'Name of the other school' }).fill(`Anglican ${tag}`)
  await page.getByRole('button', { name: 'Search' }).click()
  await page.getByRole('button', { name: `Same school: ${name}` }).click()
  await confirmWith(page, 'Same school')
  await page.waitForURL((url) => url.pathname === `${his}/history`)
  await expect(page.getByText('Your merge waits for answers from the members of both schools.')).toBeVisible()

  // Ada says yes on Find your set: each school has one member, so the merge is live.
  await ada.page.goto('/schools')
  const question = ada.page.getByRole('region', { name: 'Waiting for your answer' }).getByRole('listitem').filter({
    has: ada.page.getByRole('heading', { name: 'Same school as another' }),
  })
  await expect(question).toContainText(other)
  await question.getByRole('button', { name: 'Yes' }).click()
  await expect(ada.page.getByText('Your answer is saved. The change is live now.')).toBeVisible()

  // Bayo's school now opens Ada's, which has his name for it as a short form.
  await page.goto(his)
  await page.waitForURL((url) => url.pathname === ours)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(name)
  await expect(page.getByText(other).first()).toBeVisible()
  await expect(page.getByRole('heading', { name: 'You were moved here' })).toBeVisible()
  // It was not his after all: he goes back, with his years as they were.
  await page.getByRole('button', { name: 'This isn’t my school' }).click()
  await confirmWith(page, 'Go back')
  await page.waitForURL((url) => url.pathname === his)
  await expect(page.getByText('You are back at this school, with your years and choices as they were.')).toBeVisible()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(other)

  // He reports Ada's school; a site moderator closes the report and locks its details.
  await page.goto(ours)
  await page.getByRole('link', { name: 'Report this school' }).click()
  await page.getByLabel('Something else').check()
  await page.getByRole('button', { name: 'Send report' }).click()
  await page.waitForURL((url) => url.pathname === ours)
  await expect(page.getByText('Your report went to site moderators.')).toBeVisible()

  const moderator = mod.page
  await moderator.goto('/mod')
  const item = moderator.locator('form', { hasText: name })
  await expect(item).toContainText('School')
  await expect(item.getByRole('button', { name: 'Suspend account' })).toHaveCount(0)
  await item.getByRole('link', { name }).click()
  await moderator.waitForURL((url) => url.pathname === `${ours}/history`)
  // Moderators see who suggested each change.
  await expect(moderator.getByText(`by @${bayo.handle}`).first()).toBeVisible()
  await moderator.getByRole('button', { name: 'Lock', exact: true }).click()
  await confirmWith(moderator, 'Lock')
  await expect(moderator.getByText('The school’s details are locked. Changes that were waiting lapsed.')).toBeVisible()
  await moderator.goto('/mod')
  await moderator.locator('form', { hasText: name }).getByRole('button', { name: 'Dealt with' }).click()
  await expect(moderator.locator('form', { hasText: name })).toHaveCount(0)

  // Members see it locked, and can no longer suggest changes.
  await ada.page.goto(ours)
  await expect(ada.page.getByText('Site moderators locked this school’s details')).toBeVisible()
  await ada.page.goto(`${ours}/change`)
  await expect(ada.page.getByRole('form', { name: 'Change a name' })).toHaveCount(0)
})
