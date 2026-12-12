import { readFile } from 'node:fs/promises'
import { expect, type Page, test } from '@playwright/test'
import { grantModerator } from '../lib/cli.ts'
import { gif } from '../lib/gif.ts'
import { newMember } from '../lib/members.ts'
import { png } from '../lib/png.ts'

// Trivia (docs/adr/0028, phase 7): a site moderator writes a round and runs it from
// the console; a member plays it as it happens. Each question opens 3 seconds after
// the host opens it and stays open for the round's seconds (10 here, the least).

test('a moderator hosts a live Trivia round; a member answers, sees each answer and the results', async ({ browser }) => {
  test.setTimeout(150_000)
  const host = await newMember(browser, 'trivia_host')
  grantModerator(host.handle)
  const player = await newMember(browser, 'trivia_ada')

  // Only hosts write rounds: to anyone else the page does not exist.
  await player.page.goto('/games/trivia')
  await expect(player.page.getByRole('link', { name: 'Host a round' })).toHaveCount(0)
  await player.page.goto('/games/trivia/host')
  await expect(player.page.getByRole('heading', { name: 'Nothing here' })).toBeVisible()

  const title = `E2E Trivia ${Date.now().toString(36)}`
  const p = host.page
  await p.goto('/games/trivia')
  await p.getByRole('link', { name: 'Host a round' }).click()
  await p.waitForURL((url) => url.pathname === '/games/trivia/host')
  await p.getByLabel('Title').fill(title)
  await p.getByLabel('Seconds a question').fill('10')
  await p.getByRole('textbox', { name: 'Question 1' }).fill('Who first writes a name in the Death Note?')
  await p.getByRole('textbox', { name: 'Choice 1', exact: true }).fill('Light Yagami')
  await p.getByRole('textbox', { name: 'Choice 2', exact: true }).fill('Ryuk')
  await p.getByRole('button', { name: 'Add a typed question' }).click()
  await p.getByRole('textbox', { name: 'Question 2' }).fill('Name the anime with the Survey Corps.')
  await p.getByRole('textbox', { name: /Accepted answers/ }).fill('Attack on Titan\nShingeki no Kyojin')
  await p.getByRole('button', { name: 'Save draft' }).click()
  await p.waitForURL(/\/games\/trivia\/rounds\/[0-9a-f-]{36}\/host$/)
  const round = p.url().replace(/\/host$/, '')
  await expect(p.getByRole('heading', { name: 'Draft' })).toBeVisible()
  await p.getByRole('button', { name: 'Put it on the schedule' }).click()
  await expect(p.getByRole('heading', { name: 'Coming up' })).toBeVisible()

  // The member finds it on the Trivia page and waits on it.
  const q = player.page
  await q.goto('/games/trivia')
  await q.getByRole('link', { name: title }).click()
  await q.waitForURL(round)
  await expect(q.getByText(/^Starts /)).toBeVisible()

  // Question 1: the text appears only once it opens; the choice can be changed until time is up, and the last one counts.
  await p.getByRole('button', { name: 'Start: open question 1' }).click()
  await expect(q.getByText('Who first writes a name in the Death Note?', { exact: true })).toBeVisible({ timeout: 20_000 })
  await q.getByRole('button', { name: 'Ryuk' }).click()
  await expect(q.getByText(/^Answered in \d+\.\d\d s\. You can change it until time is up/)).toBeVisible()
  await q.getByRole('button', { name: 'Light Yagami' }).click()
  await expect(q.getByRole('button', { name: 'Light Yagami' })).toHaveAttribute('aria-pressed', 'true')
  await expect(q.getByRole('button', { name: 'Ryuk' })).toHaveAttribute('aria-pressed', 'false')
  await expect(q.getByRole('button', { name: 'Ryuk' })).toBeEnabled()
  // When time is up: right, and first.
  await expect(q.getByText('Right, and 1st: +15 points')).toBeVisible({ timeout: 25_000 })

  // Question 2, typed: capitals do not matter.
  await p.getByRole('button', { name: 'Open question 2' }).click()
  const answer = q.getByRole('textbox', { name: 'Your answer' })
  await expect(answer).toBeVisible({ timeout: 20_000 })
  await answer.fill('attack on titan')
  await answer.press('Enter')
  // A typed answer is final: the field goes.
  await expect(q.getByText(/^Answered in .* You see whether it was right when time is up\./)).toBeVisible()
  await expect(answer).toBeHidden()
  await expect(q.getByText('Right, and 1st: +15 points')).toBeVisible({ timeout: 25_000 })
  await expect(q.getByText(/^That was the last question/)).toBeVisible()

  // The host publishes; the member's page shows the results and The Arbiter's post.
  await p.getByRole('button', { name: 'Publish the results' }).click()
  await p.getByRole('button', { name: 'Yes, publish the results' }).click()
  await expect(q.getByText('The results are out. You came 1st with 30 points.')).toBeVisible({ timeout: 20_000 })
  await expect(q.getByRole('link', { name: 'The Arbiter’s post' })).toBeVisible({ timeout: 15_000 })

  // The points are on the Trivia board, and the round under recent results with the place.
  await q.goto('/games/trivia?tab=leaderboard')
  await expect(q.getByRole('heading', { name: /^Trivia · / })).toBeVisible()
  await expect(q.getByRole('listitem').filter({ hasText: '(you)' })).toContainText('30 points')
  await q.goto('/games/trivia')
  await expect(q.getByRole('region', { name: 'Recent results' }).getByText('You came 1st')).toBeVisible()

  await host.context.close()
  await player.context.close()
})

test('a question’s GIF can be paused and played, and starts paused for a player who asks for less motion', async ({ browser }) => {
  test.setTimeout(150_000)
  const host = await newMember(browser, 'trivia_gif_host')
  grantModerator(host.handle)
  const player = await newMember(browser, 'trivia_gif')

  const p = host.page
  await p.goto('/games/trivia/host')
  await p.getByLabel('Title').fill(`E2E GIF round ${Date.now().toString(36)}`)
  // The least, so the test does not wait long for the first question to close.
  await p.getByLabel('Seconds a question').fill('10')
  await p.getByRole('button', { name: 'Add a typed question' }).click()
  for (const n of [1, 2]) {
    await p.getByRole('textbox', { name: `Question ${n}`, exact: true }).fill(`Which colour is on the left in ${n}?`)
    await p.getByLabel(`Picture for question ${n}`).setInputFiles({ name: `swap${n}.gif`, mimeType: 'image/gif', buffer: gif(96, 64, [n * 60, 129, 83]) })
    await p.getByRole('textbox', { name: `Question ${n}: describe the picture` }).fill(`Two colours swapping sides, ${n}`)
  }
  await p.getByRole('textbox', { name: 'Choice 1', exact: true }).fill('Green')
  await p.getByRole('textbox', { name: 'Choice 2', exact: true }).fill('White')
  await p.getByRole('textbox', { name: /Accepted answers/ }).fill('Green')
  await expect(p.getByText(/^Ready\. Players see it/)).toHaveCount(2, { timeout: 45_000 })
  await p.getByRole('button', { name: 'Save draft' }).click()
  await p.waitForURL(/\/games\/trivia\/rounds\/[0-9a-f-]{36}\/host$/)
  // The host's own list keeps still.
  await expect(p.getByRole('img', { name: 'Two colours swapping sides, 1' })).toHaveAttribute('src', /\/still\.webp$/)
  await p.getByRole('button', { name: 'Put it on the schedule' }).click()
  await expect(p.getByRole('heading', { name: 'Coming up' })).toBeVisible()

  const q = player.page
  await q.goto(p.url().replace(/\/host$/, ''))
  await expect(q.getByText(/^Starts /)).toBeVisible()
  await p.getByRole('button', { name: 'Start: open question 1' }).click()
  const first = q.getByRole('img', { name: 'Two colours swapping sides, 1' })
  await expect(first).toHaveAttribute('src', /\/640\.webp$/, { timeout: 20_000 })
  // While it is open only the small file is offered.
  expect(await first.getAttribute('srcset')).toBeNull()
  await q.getByRole('button', { name: 'Pause GIF' }).click()
  await expect(first).toHaveAttribute('src', /\/still\.webp$/)
  await q.getByRole('button', { name: 'Play GIF' }).click()
  await expect(first).toHaveAttribute('src', /\/640\.webp$/)
  // Left paused, it does not pause the next question's.
  await q.getByRole('button', { name: 'Pause GIF' }).click()
  await p.getByRole('button', { name: 'Open question 2' }).click({ timeout: 25_000 })
  const second = q.getByRole('img', { name: 'Two colours swapping sides, 2' })
  await expect(second).toHaveAttribute('src', /\/640\.webp$/, { timeout: 20_000 })

  // Less motion asked for: it stops on its first frame, and Play still plays it.
  await q.emulateMedia({ reducedMotion: 'reduce' })
  await expect(second).toHaveAttribute('src', /\/still\.webp$/)
  await q.getByRole('button', { name: 'Play GIF' }).click()
  await expect(second).toHaveAttribute('src', /\/640\.webp$/)
  expect(await second.evaluate((el: HTMLImageElement) => el.currentSrc)).toMatch(/\/640\.webp$/)

  // Beside the answer it starts on its first frame.
  await expect(q.getByText(/^That was the last question/)).toBeVisible({ timeout: 25_000 })
  await expect(second).toHaveAttribute('src', /\/still\.webp$/)
  await expect(q.getByRole('button', { name: 'Play GIF' })).toBeVisible()

  await host.context.close()
  await player.context.close()
})

test('a moderator imports questions from a file, and downloads a saved round’s questions again', async ({ browser }) => {
  const host = await newMember(browser, 'trivia_import')
  grantModerator(host.handle)
  const p = host.page
  await p.goto('/games/trivia/host')
  // The button waits for the page to be ready; a file chosen before then goes nowhere.
  await expect(p.getByRole('button', { name: 'Choose a file' })).toBeEnabled()
  const pick = (name: string, data: unknown) =>
    p.getByLabel('Questions file').setInputFiles({ name, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data)) })

  // A file with a mistake is not imported, and the mistake is named.
  await pick('broken.json', { questions: [{ question: 'Q', choices: ['A', 'B'], answer: 'C' }] })
  await expect(p.getByText('Question 1’s answer "C" is not one of its choices.')).toBeVisible()
  await expect(p.getByRole('textbox', { name: 'Question 1' })).toHaveValue('')

  const title = `E2E Import ${Date.now().toString(36)}`
  const questions = [
    { question: 'Which city is Burna Boy from?', choices: ['Lagos', 'Port Harcourt', 'Abuja'], answer: 'Port Harcourt', note: 'He was born there.' },
    { question: 'Name the anime with the Survey Corps.', answers: ['Attack on Titan', 'Shingeki no Kyojin'] },
  ]
  await pick('music.json', { title, questions })
  await expect(p.getByText('Added 2 questions from music.json. Check them, then save.')).toBeVisible()
  // The empty question the form started with made way, and the empty Title box took the file's title.
  await expect(p.getByLabel('Title')).toHaveValue(title)
  await expect(p.getByRole('textbox', { name: 'Question 1' })).toHaveValue('Which city is Burna Boy from?')
  await expect(p.getByRole('textbox', { name: 'Choice 2', exact: true })).toHaveValue('Port Harcourt')
  await expect(p.getByRole('radio', { name: 'Choice 2 is right' })).toBeChecked()
  await expect(p.getByRole('textbox', { name: 'Question 2' })).toHaveValue('Name the anime with the Survey Corps.')
  await expect(p.getByRole('textbox', { name: /Accepted answers/ })).toHaveValue('Attack on Titan\nShingeki no Kyojin')
  await expect(p.getByRole('textbox', { name: 'Question 3' })).toHaveCount(0)
  await p.getByRole('button', { name: 'Save draft' }).click()
  await p.waitForURL(/\/games\/trivia\/rounds\/[0-9a-f-]{36}\/host$/)

  // The console hands back the saved questions as a file that imports again.
  const [download] = await Promise.all([p.waitForEvent('download'), p.getByRole('button', { name: 'Download questions' }).click()])
  expect(download.suggestedFilename()).toBe(`${title.toLowerCase().replace(/ /g, '-')}.json`)
  const data = JSON.parse(await readFile((await download.path())!, 'utf8'))
  expect(data).toEqual({ format: 'heynaija-trivia', version: 1, title, questions })
  await expect(p.getByText(/^Downloaded e2e-import-.*\.json\. Import it from the form/)).toBeVisible()

  await host.context.close()
})

test('a round’s poster is the picture on The Arbiter’s post; a round without one is posted with no picture', async ({ browser }) => {
  test.setTimeout(120_000)
  const host = await newMember(browser, 'trivia_poster')
  grantModerator(host.handle)
  const p = host.page
  const stamp = Date.now().toString(36)

  /** Writes a one-question round, puts it on the schedule and opens The Arbiter's post about it. */
  const schedule = async (title: string, poster?: { file: Buffer; alt: string }) => {
    await p.goto('/games/trivia/host')
    await p.getByLabel('Title').fill(title)
    await p.getByRole('textbox', { name: 'Question 1', exact: true }).fill('Who first writes a name in the Death Note?')
    await p.getByRole('textbox', { name: 'Choice 1', exact: true }).fill('Light Yagami')
    await p.getByRole('textbox', { name: 'Choice 2', exact: true }).fill('Ryuk')
    if (poster) {
      await p.getByLabel('Poster', { exact: true }).setInputFiles({ name: 'poster.png', mimeType: 'image/png', buffer: poster.file })
      await p.getByRole('textbox', { name: 'Describe the poster' }).fill(poster.alt)
      // Checked and resized like any post picture before it can be used.
      await expect(p.getByText(/^Ready\. The Arbiter’s post shows it/)).toBeVisible({ timeout: 45_000 })
    }
    await p.getByRole('button', { name: 'Save draft' }).click()
    await p.waitForURL(/\/games\/trivia\/rounds\/[0-9a-f-]{36}\/host$/)
    // The console shows the poster before it goes out.
    if (poster) await expect(p.getByRole('img', { name: poster.alt })).toBeVisible()
    await p.getByRole('button', { name: 'Put it on the schedule' }).click()
    await expect(p.getByRole('heading', { name: 'Coming up' })).toBeVisible()
    await p.getByRole('link', { name: 'The thread' }).click()
    await p.waitForURL(/\/p\/[0-9a-f-]{36}$/)
    const id = new URL(p.url()).pathname.split('/').pop()!
    const post = p.locator(`#post-${id}`)
    await expect(post).toContainText(`${title}:`)
    return post
  }

  // A tall poster, so the post-media limit is what sets its height.
  const alt = 'Anime Trivia Night in green letters'
  const withPoster = await schedule(`E2E Poster ${stamp}`, { file: png(400, 1000), alt })
  const picture = withPoster.getByRole('img', { name: alt })
  await expect(picture).toBeVisible({ timeout: 30_000 })
  // Never taller than 420 on a desktop screen, nor 320 on a phone's.
  await p.setViewportSize({ width: 1280, height: 900 })
  await expect.poll(async () => (await picture.boundingBox())!.height).toBeGreaterThan(400)
  expect((await picture.boundingBox())!.height).toBeLessThanOrEqual(421)
  await p.setViewportSize({ width: 390, height: 844 })
  await expect.poll(async () => (await picture.boundingBox())!.height).toBeLessThanOrEqual(321)
  expect((await picture.boundingBox())!.height).toBeGreaterThan(300)
  await p.setViewportSize({ width: 1280, height: 720 })

  // Without one, the post is as it always was: no picture.
  const without = await schedule(`E2E No poster ${stamp}`)
  await expect(without.locator('.post-images')).toHaveCount(0)
  await expect(without.getByRole('img', { name: alt })).toHaveCount(0)

  await host.context.close()
})

/** The names under the faces in a page's waiting room (each face's picture is decorative). */
const faces = (page: Page) => page.getByRole('list', { name: 'Waiting to play' }).getByRole('listitem').locator('> span:last-child')

test('players waiting for a round see each other; someone leaving goes; the host sees them all; the first question ends it', async ({ browser }) => {
  test.setTimeout(120_000)
  const host = await newMember(browser, 'trivia_lobby_host')
  grantModerator(host.handle)
  const ada = await newMember(browser, 'trivia_lobby_ada')
  const bayo = await newMember(browser, 'trivia_lobby_bayo')

  const p = host.page
  await p.goto('/games/trivia/host')
  await p.getByLabel('Title').fill(`E2E waiting room ${Date.now().toString(36)}`)
  await p.getByLabel('Seconds a question').fill('10')
  await p.getByRole('textbox', { name: 'Question 1' }).fill('Which river meets the Niger at Lokoja?')
  await p.getByRole('textbox', { name: 'Choice 1', exact: true }).fill('Benue')
  await p.getByRole('textbox', { name: 'Choice 2', exact: true }).fill('Ogun')
  await p.getByRole('button', { name: 'Save draft' }).click()
  await p.waitForURL(/\/games\/trivia\/rounds\/[0-9a-f-]{36}\/host$/)
  await p.getByRole('button', { name: 'Put it on the schedule' }).click()
  await expect(p.getByRole('heading', { name: 'Coming up' })).toBeVisible()
  const round = p.url().replace(/\/host$/, '')
  // Hosts never play: the host is not waiting.
  await expect(p.getByRole('heading', { name: 'Nobody waiting yet' })).toBeVisible()

  // Ada is first: just her.
  await ada.page.goto(round)
  await expect(ada.page.getByRole('heading', { name: '1 waiting' })).toBeVisible()
  await expect(ada.page.getByText('Just you so far. Others show here as they arrive.')).toBeVisible()
  await expect(faces(ada.page)).toHaveText(['You'])

  // Bayo arrives: he sees Ada at once, and Ada's page shows him within a few seconds, without a reload.
  await bayo.page.goto(round)
  await expect(faces(bayo.page)).toHaveText(['You', `@${ada.handle}`])
  await expect(ada.page.getByRole('heading', { name: '2 waiting' })).toBeVisible({ timeout: 10_000 })
  await expect(faces(ada.page)).toHaveText(['You', `@${bayo.handle}`])
  await expect(p.getByRole('heading', { name: '2 waiting' })).toBeVisible({ timeout: 10_000 })
  await expect(faces(p)).toHaveText([`@${bayo.handle}`, `@${ada.handle}`])

  // Bayo leaves the page: he goes from Ada's at once, not after the 40 seconds a page that stops asking takes.
  await bayo.page.goto('/games/trivia')
  await expect(ada.page.getByRole('heading', { name: '1 waiting' })).toBeVisible({ timeout: 10_000 })
  await expect(faces(ada.page)).toHaveText(['You'])

  // The first question opens: the waiting room is gone.
  await p.getByRole('button', { name: 'Start: open question 1' }).click()
  await expect(ada.page.getByText('Which river meets the Niger at Lokoja?', { exact: true })).toBeVisible({ timeout: 20_000 })
  await expect(ada.page.getByRole('list', { name: 'Waiting to play' })).toHaveCount(0)
  await expect(p.getByRole('list', { name: 'Waiting to play' })).toHaveCount(0)
})

test('a community moderator hosts a round in their own community; a member plays it', async ({ browser }) => {
  test.setTimeout(120_000)
  const host = await newMember(browser, 'trivia_cmod')
  grantModerator(host.handle, 'lagos')
  const player = await newMember(browser, 'trivia_cplay')

  // Hosting is open to them, and only in the community they moderate: no Game Night.
  const title = `E2E Lagos Trivia ${Date.now().toString(36)}`
  const p = host.page
  await p.goto('/games/trivia')
  await p.getByRole('link', { name: 'Host a round' }).click()
  await p.waitForURL((url) => url.pathname === '/games/trivia/host')
  await expect(p.getByLabel('Posted in').locator('option')).toHaveText(['Lagos'])
  await expect(p.getByText(/^You can post rounds in the communities you moderate\./)).toBeVisible()
  await p.getByLabel('Title').fill(title)
  await p.getByLabel('Seconds a question').fill('10')
  await p.getByRole('textbox', { name: 'Question 1' }).fill('Which bridge links Lagos Island to the mainland?')
  await p.getByRole('textbox', { name: 'Choice 1', exact: true }).fill('Third Mainland Bridge')
  await p.getByRole('textbox', { name: 'Choice 2', exact: true }).fill('Niger Bridge')
  await p.getByRole('button', { name: 'Save draft' }).click()
  await p.waitForURL(/\/games\/trivia\/rounds\/[0-9a-f-]{36}\/host$/)
  const round = p.url().replace(/\/host$/, '')
  await p.getByRole('button', { name: 'Put it on the schedule' }).click()
  await expect(p.getByRole('heading', { name: 'Coming up' })).toBeVisible()

  // The Arbiter posted the round's thread in Lagos.
  const thread = p.getByRole('link', { name: 'The thread' })
  await expect(thread).toBeVisible()
  const threadUrl = await thread.getAttribute('href')
  await p.goto(threadUrl!)
  await expect(p.getByText(`${title}:`, { exact: false }).first()).toBeVisible()
  await expect(p.getByRole('link', { name: 'Lagos', exact: true }).first()).toHaveAttribute('href', '/c/lagos')

  // A member plays it as usual.
  const q = player.page
  await q.goto(round)
  await expect(q.getByText(/^Starts /)).toBeVisible()
  await p.goto(`${round}/host`)
  await p.getByRole('button', { name: 'Start: open question 1' }).click()
  await expect(q.getByText('Which bridge links Lagos Island to the mainland?', { exact: true })).toBeVisible({ timeout: 20_000 })
  await q.getByRole('button', { name: 'Third Mainland Bridge' }).click()
  await expect(q.getByText('Right, and 1st: +15 points')).toBeVisible({ timeout: 25_000 })

  await host.context.close()
  await player.context.close()
})
