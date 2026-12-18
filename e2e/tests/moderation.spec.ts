import { expect, test } from '@playwright/test'
import { grantModerator } from '../lib/cli.ts'
import { makeMinor } from '../lib/db.ts'
import { confirmWith, newMember, post } from '../lib/members.ts'

test('a reported post is removed by a moderator and its author is told', async ({ browser }) => {
  const author = await newMember(browser, 'offender')
  const reporter = await newMember(browser, 'report')
  const moderator = await newMember(browser, 'mod')
  grantModerator(moderator.handle)

  const text = `Buy followers cheap, from ${author.handle}`
  await post(author.page, text)

  // Report it.
  await reporter.page.goto('/?feed=latest')
  const article = reporter.page.locator('article', { hasText: text })
  await article.getByLabel('Post options').click()
  await article.getByRole('link', { name: 'Report post' }).click()
  await reporter.page.getByLabel('Spam').check()
  await reporter.page.getByRole('button', { name: 'Send report' }).click()
  await expect(reporter.page.getByRole('button', { name: 'Send report' })).toHaveCount(0)

  // The moderator finds it in the queue and removes the post.
  await moderator.page.goto('/mod')
  const item = moderator.page.locator('form', { hasText: text })
  await expect(item).toContainText(`reported by @${reporter.handle}`)
  await item.getByRole('button', { name: 'Remove post' }).click()
  await expect(moderator.page.locator('form', { hasText: text })).toHaveCount(0)

  // The post has left the feed, and its author has a notification saying why.
  await author.page.goto('/?feed=latest')
  await expect(author.page.locator('article', { hasText: text })).toHaveCount(0)
  await author.page.goto('/notifications')
  await expect(author.page.getByText('A moderator removed your post for spam')).toBeVisible()

  await Promise.all([author, reporter, moderator].map((m) => m.context.close()))
})

test('a post reported as false election information reaches the queue under that reason, and its author is told why (rule 7)', async ({ browser }) => {
  const author = await newMember(browser, 'rumour')
  const reporter = await newMember(browser, 'report')
  const moderator = await newMember(browser, 'mod')
  grantModerator(moderator.handle)

  const text = `INEC has moved polling day to Sunday, says ${author.handle}`
  await post(author.page, text)

  await reporter.page.goto('/?feed=latest')
  const article = reporter.page.locator('article', { hasText: text })
  await article.getByLabel('Post options').click()
  await article.getByRole('link', { name: 'Report post' }).click()
  await reporter.page.getByLabel('False election information').check()
  await reporter.page.getByLabel('Anything a moderator should know?').fill('INEC has said nothing of the kind.')
  await reporter.page.getByRole('button', { name: 'Send report' }).click()
  await expect(reporter.page.getByRole('button', { name: 'Send report' })).toHaveCount(0)

  await moderator.page.goto('/mod')
  const item = moderator.page.locator('form', { hasText: text })
  await expect(item).toContainText('False election information')
  await expect(item).toContainText('INEC has said nothing of the kind.')
  await item.getByRole('button', { name: 'Remove post' }).click()
  await expect(moderator.page.locator('form', { hasText: text })).toHaveCount(0)

  await author.page.goto('/notifications')
  await expect(author.page.getByText('A moderator removed your post for false election information')).toBeVisible()

  await Promise.all([author, reporter, moderator].map((m) => m.context.close()))
})

test('a minor’s post reported as needing a sensitive mark can be removed, not marked', async ({ browser }) => {
  const author = await newMember(browser, 'young')
  const reporter = await newMember(browser, 'report')
  const moderator = await newMember(browser, 'mod')
  grantModerator(moderator.handle)

  const text = `Graphic footage, from ${author.handle}`
  const id = (await (await post(author.page, text)).getAttribute('id'))!.replace('post-', '')
  await makeMinor(author.handle)

  await reporter.page.goto(`/report?post=${id}`)
  await reporter.page.getByLabel('Sensitive, but not marked sensitive').check()
  await reporter.page.getByRole('button', { name: 'Send report' }).click()
  await expect(reporter.page.getByRole('button', { name: 'Send report' })).toHaveCount(0)

  // Only an adult’s post carries a mark (ADR 0020): the queue offers removal alone, and says why.
  await moderator.page.goto('/mod')
  const item = moderator.page.locator('form', { hasText: text })
  await expect(item).toContainText('can’t be marked sensitive')
  await expect(item.getByRole('button', { name: 'Mark sensitive' })).toHaveCount(0)
  await item.getByRole('button', { name: 'Remove post' }).click()
  await expect(moderator.page.locator('form', { hasText: text })).toHaveCount(0)

  await Promise.all([author, reporter, moderator].map((m) => m.context.close()))
})

test('a moderator labels a post as an unverified result instead of removing it, and takes the label off', async ({ browser }) => {
  const author = await newMember(browser, 'tally')
  const reporter = await newMember(browser, 'report')
  const moderator = await newMember(browser, 'mod')
  grantModerator(moderator.handle)

  const text = `Ward 4 result: 1,204 to 987, from ${author.handle}`
  const id = (await (await post(author.page, text)).getAttribute('id'))!.replace('post-', '')

  await reporter.page.goto(`/report?post=${id}`)
  await reporter.page.getByLabel('Something else').check()
  await reporter.page.getByRole('button', { name: 'Send report' }).click()
  await expect(reporter.page.getByRole('button', { name: 'Send report' })).toHaveCount(0)

  // Any report about a post offers the label (ADR 0049); deciding it closes the report.
  await moderator.page.goto('/mod')
  const item = moderator.page.locator('form', { hasText: text })
  await item.getByRole('button', { name: 'Label as unverified result' }).click()
  await expect(moderator.page.locator('form', { hasText: text })).toHaveCount(0)
  const labelled = moderator.page.getByRole('region', { name: /Posts labelled Unverified result/ }).locator('li', { hasText: text })
  await expect(labelled).toContainText(`Labelled by @${moderator.handle}`)

  // The post stays up for everyone, signed out too, with the label and the link to IReV.
  const visitor = await browser.newContext()
  const page = await visitor.newPage()
  await page.goto(`/p/${id}`)
  await expect(page.getByText(text, { exact: true })).toBeVisible()
  const note = page.getByRole('note').filter({ hasText: 'Unverified result: check INEC’s IReV' })
  await expect(note).toContainText('HeyNaija’s moderators have not checked these figures. Only INEC declares results.')
  await expect(note.getByRole('link', { name: /Look up the result forms on IReV/ })).toHaveAttribute('href', 'https://inecelectionresults.ng/')
  // A link shared elsewhere says so too.
  await expect(page.locator('meta[property="og:description"]')).toHaveAttribute('content', /^Unverified result: check INEC’s IReV · Ward 4 result/)
  await visitor.close()

  // Its author is told, and the notice opens the post.
  await author.page.goto('/notifications')
  await expect(author.page.getByText('A moderator labelled your post as an unverified result.')).toBeVisible()

  // A site moderator takes it off from the list of labelled posts; the post shows no label.
  await labelled.getByRole('button', { name: 'Take the label off' }).click()
  await expect(labelled).toHaveCount(0)
  await expect(moderator.page.getByText(`took the Unverified result label off a post by @${author.handle}`)).toBeVisible()
  await author.page.goto(`/p/${id}`)
  await expect(author.page.getByText(text, { exact: true })).toBeVisible()
  await expect(author.page.getByRole('note').filter({ hasText: 'Unverified result' })).toHaveCount(0)

  await Promise.all([author, reporter, moderator].map((m) => m.context.close()))
})

test('a suspended member appeals and the moderator sees the appeal', async ({ browser }) => {
  const author = await newMember(browser, 'suspect')
  const reporter = await newMember(browser, 'witness')
  const moderator = await newMember(browser, 'judge')
  grantModerator(moderator.handle)

  const text = `Harassing post from ${author.handle}`
  await post(author.page, text)

  await reporter.page.goto('/?feed=latest')
  const article = reporter.page.locator('article', { hasText: text })
  await article.getByLabel('Post options').click()
  await article.getByRole('link', { name: 'Report post' }).click()
  await reporter.page.getByLabel('Harassment or bullying').check()
  await reporter.page.getByRole('button', { name: 'Send report' }).click()

  await moderator.page.goto('/mod')
  await moderator.page.locator('form', { hasText: text }).getByRole('button', { name: 'Suspend account' }).click()
  await confirmWith(moderator.page, 'Suspend account')
  await expect(moderator.page.locator('form', { hasText: text })).toHaveCount(0)

  // The author now sees the suspension, and appeals.
  await author.page.goto('/')
  await expect(author.page.getByRole('heading', { name: 'Your account is suspended' })).toBeVisible()
  const reason = `I was quoting someone else, not attacking anyone. ${author.handle}`
  await author.page.getByLabel('Why should this be looked at again?').fill(reason)
  await author.page.getByRole('button', { name: 'Send appeal' }).click()
  await expect(author.page.getByText('Your appeal has been sent. A moderator will review it.')).toBeVisible()

  // The appeal reaches the queue, with the member's words, ready to reinstate.
  await moderator.page.goto('/mod')
  const appeal = moderator.page.locator('form', { hasText: reason })
  await expect(appeal).toContainText(`from @${author.handle}`)
  await appeal.getByRole('button', { name: 'Reinstate account' }).click()
  await expect(moderator.page.locator('form', { hasText: reason })).toHaveCount(0)

  await author.page.goto('/')
  await expect(author.page.getByRole('textbox', { name: 'New post' })).toBeVisible()

  await Promise.all([author, reporter, moderator].map((m) => m.context.close()))
})

test('a member reports a safety concern from Settings, and a moderator closes it as dealt with', async ({ browser }) => {
  const reporter = await newMember(browser, 'concern')
  const moderator = await newMember(browser, 'mod')
  grantModerator(moderator.handle)

  // Settings sends the browser on to Kratos and back with ?flow= for its sign-in form; a click before then is lost.
  await reporter.page.goto('/settings')
  await reporter.page.waitForURL((url) => url.searchParams.has('flow'))
  await reporter.page.getByRole('link', { name: 'Report a safety concern' }).click()
  await reporter.page.waitForURL((url) => url.pathname === '/report')
  await expect(reporter.page.getByRole('heading', { level: 1 })).toHaveText('Report a safety concern')

  // What happened is required: it is about no one post or account.
  const details = `Someone keeps asking teenagers for photos, says ${reporter.handle}`
  await reporter.page.getByLabel('Child sexual abuse or exploitation').check()
  await reporter.page.getByLabel('What happened?').fill(details)
  await reporter.page.getByRole('button', { name: 'Send report' }).click()
  await expect(reporter.page.getByText('The people who handle safety read every one of these')).toBeVisible()

  // It comes first in the queue, with nothing to remove or suspend: only closing it.
  await moderator.page.goto('/mod')
  const item = moderator.page.locator('form', { hasText: details })
  await expect(item).toContainText('Child sexual abuse or exploitation')
  await expect(item).toContainText('Report a safety concern')
  await expect(item).toContainText(`reported by @${reporter.handle}`)
  await expect(item.getByRole('button', { name: 'Suspend account' })).toHaveCount(0)
  await item.getByRole('button', { name: 'Dealt with' }).click()
  await expect(moderator.page.locator('form', { hasText: details })).toHaveCount(0)

  await reporter.page.goto('/notifications')
  await expect(reporter.page.getByText('Thanks for reporting a safety concern. The people who handle safety looked into it and took action.')).toBeVisible()

  await Promise.all([reporter, moderator].map((m) => m.context.close()))
})

test('a site moderator creates a community with its first moderator, who is told', async ({ browser }) => {
  const admin = await newMember(browser, 'admin')
  const first = await newMember(browser, 'clubmod')
  grantModerator(admin.handle)
  const name = `Anime Club ${first.handle}`
  // Test communities' addresses start e2e-, so the clean-up removes them.
  const slug = `${first.handle.replace(/_/g, '-')}-anime`

  await admin.page.goto('/mod')
  const form = admin.page.getByRole('region', { name: 'New community' })
  await form.getByLabel('Name', { exact: true }).fill(name)
  // The address follows the name until one is typed.
  await expect(form.getByLabel('Address')).toHaveAttribute('placeholder', `anime-club-${first.handle.replace(/_/g, '-')}`)
  await form.getByLabel('Address').fill(slug)
  await form.getByLabel('Description').fill('Anime nights and trivia, made by an end-to-end test.')
  await form.getByLabel('First moderator').fill(`@${first.handle}`)
  await form.getByLabel('Why').fill('for the department trivia')
  await form.getByRole('button', { name: 'Create community' }).click()
  await expect(form.getByRole('status')).toContainText(`${name} is ready.`)
  await expect(form.getByLabel('Name', { exact: true })).toHaveValue('')

  // Kept in the decision log, and listed with its moderator.
  const log = admin.page.getByRole('region', { name: 'Recent decisions' })
  await expect(log.getByRole('listitem').filter({ hasText: 'created the community' }).first()).toContainText(name)
  await expect(log.getByRole('link', { name })).toHaveAttribute('href', `/c/${slug}`)
  const roster = admin.page.getByRole('region', { name: 'Community moderators' })
  await expect(roster.getByRole('listitem').filter({ hasText: name })).toContainText(`@${first.handle}`)

  // The same address again makes nothing, and what was typed stays.
  await form.getByLabel('Name', { exact: true }).fill(`${name} 2`)
  await form.getByLabel('Address').fill(slug)
  await form.getByLabel('Description').fill('A second try at the same address.')
  await form.getByRole('button', { name: 'Create community' }).click()
  await expect(form.getByRole('alert')).toHaveText(`Could not create it: the address /c/${slug} is taken.`)
  await expect(form.getByLabel('Name', { exact: true })).toHaveValue(`${name} 2`)

  // Open to everyone at once, with the standard rules and its moderator.
  await first.page.goto(`/c/${slug}`)
  await expect(first.page.getByRole('heading', { name, level: 1 })).toBeVisible()
  await expect(first.page.getByText('Moderated by')).toContainText(`@${first.handle}`)
  await first.page.getByText('Community rules').click()
  await expect(first.page.getByText('Stay on topic for this community.')).toBeVisible()

  // The new moderator is told.
  await first.page.goto('/notifications')
  await expect(first.page.getByText(`You are now a moderator of ${name}.`)).toBeVisible()

  await Promise.all([admin, first].map((m) => m.context.close()))
})

test('a site moderator features a community: first at sign-up and beside the feed, and logged', async ({ browser }) => {
  const admin = await newMember(browser, 'featurer')
  grantModerator(admin.handle)
  const api = admin.page.request
  // Put back whatever was featured before, so the shared database is as it was.
  const before = ((await (await api.get('/api/v1/communities')).json()) as { slug: string; featured?: boolean }[])
    .filter((c) => c.featured)
    .map((c) => c.slug)
  // Test communities' addresses start e2e-, so the clean-up removes them.
  const slug = `${admin.handle.replace(/_/g, '-')}-news`
  const name = `Morning News ${admin.handle}`
  const made = await api.post('/api/v1/moderation/communities', {
    data: { slug, name, description: 'The news each morning, made by an end-to-end test.', rules: '', moderator: '', note: '' },
  })
  expect(made.ok()).toBe(true)
  try {
    await admin.page.goto('/mod')
    const form = admin.page.getByRole('region', { name: 'Featured communities' })
    await form.getByLabel('First', { exact: true }).selectOption({ label: name })
    await form.getByLabel('Why').fill('the news first for new members')
    await form.getByRole('button', { name: 'Save featured communities' }).click()
    await expect(form.getByRole('status')).toContainText('Saved.')
    await expect(form.getByLabel('First', { exact: true })).toHaveValue(slug)

    // Kept in the decision log, with a link to it.
    const log = admin.page.getByRole('region', { name: 'Recent decisions' })
    await expect(log.getByRole('listitem').filter({ hasText: 'featured the community' }).first()).toContainText(name)
    await expect(log.getByRole('link', { name }).first()).toHaveAttribute('href', `/c/${slug}`)

    // First beside the feed, and first when choosing communities in the welcome steps.
    await admin.page.goto('/')
    await expect(admin.page.locator('.rail-communities .community-row').first()).toContainText(name)
    await admin.page.goto('/welcome?step=communities')
    const choose = admin.page.getByRole('group', { name: 'Choose communities' })
    await expect(choose.getByRole('checkbox').first()).toHaveAccessibleName(new RegExp(`^(Join|Joined) ${name}$`))
    // Featured is not joined: the new member still chooses.
    await expect(choose.getByRole('checkbox', { name: `Join ${name}` })).not.toBeChecked()
  } finally {
    const put = await api.put('/api/v1/moderation/communities/featured', { data: { slugs: before, note: '' } })
    expect(put.ok()).toBe(true)
    await admin.context.close()
  }
})
