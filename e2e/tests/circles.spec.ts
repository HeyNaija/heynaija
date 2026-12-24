import { expect, type Page, test } from '@playwright/test'
import { accountMenu, confirmWith, newMember, replyBox } from '../lib/members.ts'

// Circles (docs/adr/0053): a private place for each set and each whole school. Only the
// people in a circle see what is posted there; everyone else gets nothing of it, not even
// a placeholder. The `findYourSet` flag is on in development.

/** Adds a school over HTTP as `page`'s member, finishing in 2009 and letting their years find them. */
async function addSchool(page: Page, name: string) {
  const added = await page.request.post('/api/v1/schools', {
    data: {
      kind: 'secondary_school',
      name,
      // A name and state no other test searches, so this school never turns up in theirs.
      place: { country: 'NG', state: 'kano', lga: 'kano-municipal', town: 'Gyadi-Gyadi' },
      entry: { startYear: 2003, endYear: 2009, findable: 'years' },
      confirmNew: true,
    },
  })
  expect(added.status()).toBe(201)
  return ((await added.json()) as { slug: string }).slug
}

test('a set posts in its circle; the set sees it in Following, and nobody else sees it anywhere', async ({ browser }) => {
  test.setTimeout(150_000)
  const tag = `Zc${Date.now().toString(36)}`
  const name = `Rumfa ${tag} College`
  const ada = await newMember(browser, 'cir1')
  const bayo = await newMember(browser, 'cir2')
  // Chidi finished a year later, so he is in the school but not in the 2009 set.
  const chidi = await newMember(browser, 'cir3')
  // Femi was never there, and follows Ada.
  const femi = await newMember(browser, 'cir4')

  const slug = await addSchool(ada.page, name)
  const join = async (page: Page, startYear: number, endYear: number) =>
    expect((await page.request.put(`/api/v1/me/schools/${slug}`, { data: { startYear, endYear, findable: 'years' } })).status()).toBe(200)
  await join(bayo.page, 2004, 2009)
  await join(chidi.page, 2005, 2010)
  expect((await femi.page.request.put(`/api/v1/members/${ada.handle}/follow`)).ok()).toBe(true)

  // Ada finds her set's circle from Find your set, and it says plainly who can see it.
  const page = ada.page
  await accountMenu(page).click()
  await page.locator('.account-menu-panel').getByRole('link', { name: 'Your circles' }).click()
  await page.waitForURL((url) => url.pathname === '/circles')
  await page.getByRole('link', { name: `${name} · 2009 set` }).click()
  await page.waitForURL((url) => /^\/circles\/[0-9a-f-]{36}$/.test(url.pathname))
  const circle = new URL(page.url()).pathname
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('2009 set')
  await expect(page.getByRole('link', { name, exact: true })).toBeVisible()
  await expect(page.getByText('2 people', { exact: true })).toBeVisible()
  await expect(page.getByText(`Only people who added ${name} and are in its 2009 set can see what is posted here.`)).toBeVisible()
  await expect(page.getByText('This post stays in')).toBeVisible()

  // She posts to her set, naming Bayo.
  const said = `Our last day, SS3 2009 ${tag}`
  const text = `${said} with @${bayo.handle}`
  const box = page.getByRole('textbox', { name: 'New post' })
  await box.click()
  await box.fill(text)
  await page.getByRole('button', { name: 'Post', exact: true }).click()
  const mine = page.locator('article', { hasText: said })
  await expect(mine).toBeVisible()
  const postAddress = `/p/${((await mine.getAttribute('id')) ?? '').replace(/^post-/, '')}`
  // A circle's post can't be reposted, quoted or shared.
  await expect(mine.getByRole('button', { name: /^Repost or quote/ })).toHaveCount(0)
  await expect(mine.getByRole('button', { name: 'Share post' })).toHaveCount(0)
  await mine.getByLabel('Post options').click()
  await expect(mine.getByRole('button', { name: 'Pin to your profile' })).toHaveCount(0)
  await page.keyboard.press('Escape')

  // Bayo sees it in Following, with the lock and the circle's name, and is told he was
  // mentioned in the circle.
  const his = bayo.page
  await his.goto('/?feed=following')
  const seen = his.locator('article', { hasText: said })
  await expect(seen).toContainText(`From your circle ${name} · 2009 set`)
  await his.goto('/notifications')
  await expect(his.locator('.notification-row').filter({ hasText: 'mentioned you' }).first()).toContainText(`mentioned you in ${name} · 2009 set`)

  // On the post's own page, his reply box says replies stay in the circle.
  await his.goto(postAddress)
  await expect(his.getByRole('link', { name: `Only for ${name} · 2009 set` })).toBeVisible()
  await (await replyBox(his)).click()
  await expect(his.getByText(`Replies here stay in ${name} · 2009 set.`)).toBeVisible()

  // Femi follows Ada but is not in the circle: not in his Following, not in Latest, and
  // the post's address and the circle's say nothing of it.
  const f = femi.page
  await f.goto('/?feed=following')
  await expect(f.locator('main')).not.toContainText(said)
  await f.goto('/?feed=latest')
  await expect(f.locator('main')).not.toContainText(said)
  await f.goto(`/u/${ada.handle}`)
  await expect(f.locator('main')).not.toContainText(said)
  await f.goto(postAddress)
  await expect(f.locator('main')).not.toContainText(said)
  await f.goto(circle)
  await expect(f.getByRole('heading', { level: 1 })).toHaveText('You’re not in this circle')
  await expect(f.locator('main')).not.toContainText(said)

  // Chidi is at the school, in another set: the 2009 circle is not his either.
  await chidi.page.goto(circle)
  await expect(chidi.page.getByRole('heading', { level: 1 })).toHaveText('You’re not in this circle')

  // Bayo takes the circle out of his Following feed: the post stays in the circle.
  await his.goto(circle)
  await his.getByRole('button', { name: 'Show in my Following feed' }).click()
  await expect(his.getByText('This circle’s posts won’t show in your Following feed. They stay here.')).toBeVisible()
  await expect(his.getByRole('button', { name: 'Show in my Following feed' })).toHaveAttribute('aria-pressed', 'false')
  await expect(his.locator('article', { hasText: said })).toBeVisible()
  await his.goto('/?feed=following')
  await expect(his.locator('main')).not.toContainText(said)

  // He sees Ada among its people, then leaves the circle and joins it again.
  await his.goto(circle)
  await his.getByRole('navigation', { name: 'This circle' }).getByRole('link', { name: 'People' }).click()
  await his.waitForURL((url) => url.pathname === `${circle}/people`)
  await expect(his.getByRole('list', { name: `People in ${name} · 2009 set` })).toContainText(`@${ada.handle}`)
  await his.getByRole('button', { name: 'Leave this circle' }).click()
  await confirmWith(his, 'Leave circle')
  await expect(his.getByText('You left this circle', { exact: true })).toBeVisible()
  // The page it came from stays in the document, hidden, so only what shows counts.
  await expect(his.locator('article', { hasText: said }).filter({ visible: true })).toHaveCount(0)
  await his.getByRole('button', { name: 'Join again' }).click()
  await expect(his.getByText('You’re back in this circle.')).toBeVisible()
  await expect(his.locator('article', { hasText: said })).toBeVisible()

  await ada.context.close()
  await bayo.context.close()
  await chidi.context.close()
  await femi.context.close()
})

test('from Your circles, Add another school opens the search, under the schools you have @mobile', async ({ browser }, { project }) => {
  const tag = `Zd${Date.now().toString(36)}`
  const { page } = await newMember(browser, 'cir5', project.use)
  const bayo = await newMember(browser, 'cir6')
  // Four schools, so the search starts off the screen. One member can add only a few new ones a day.
  for (const n of ['North', 'South']) await addSchool(page, `Dala ${n} ${tag} College`)
  for (const n of ['East', 'West']) {
    const slug = await addSchool(bayo.page, `Dala ${n} ${tag} College`)
    const joined = await page.request.put(`/api/v1/me/schools/${slug}`, { data: { startYear: 2003, endYear: 2009, findable: 'years' } })
    expect(joined.status()).toBe(200)
  }

  await page.goto('/circles')
  await expect(page.getByRole('heading', { name: 'Circles you’re in' })).toBeVisible()
  await page.getByRole('link', { name: 'Add another school' }).click()
  await page.waitForURL((url) => url.pathname === '/schools')
  await expect(page.getByRole('heading', { name: 'Your schools', exact: true })).toHaveCount(1)
  await expect(page.getByRole('heading', { name: 'Find another school' })).toBeInViewport()
  await expect(page.getByLabel('Name of the school')).toBeInViewport()

  // See who's here, on one of them, opens that school's page at its people.
  await page.getByRole('link', { name: `See who’s here at Dala North ${tag} College` }).click()
  await page.waitForURL((url) => url.pathname.startsWith('/schools/'))
  await expect(page.getByRole('heading', { name: 'Who’s here' })).toBeInViewport()
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0)
})
