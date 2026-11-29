import { expect, test } from '@playwright/test'
import { gif } from '../lib/gif.ts'
import { expectOnScreen } from '../lib/layout.ts'
import { seedGifPost, seedQuotePost } from '../lib/db.ts'
import { newMember } from '../lib/members.ts'

/** Writes a post with one GIF attached and waits for it to appear in the feed. */
async function postGif(page: import('@playwright/test').Page, text: string, alt: string) {
  await page.goto('/')
  const box = page.getByRole('textbox', { name: 'New post' })
  await box.click()
  await box.fill(text)
  await page.locator('#compose input[type="file"]:not([accept*="video"])').setInputFiles({ name: 'dance.gif', mimeType: 'image/gif', buffer: gif() })
  await page.getByLabel('Description of GIF 1').fill(alt)
  const submit = page.getByRole('button', { name: 'Post', exact: true })
  await expect(submit).toBeEnabled({ timeout: 45_000 })
  await submit.click()
  const article = page.locator('article', { hasText: text }).first()
  await expect(article.getByRole('img', { name: alt })).toBeVisible({ timeout: 30_000 })
  return article
}

test('a GIF plays in the post, can be paused and played, and opens full screen @mobile', async ({ browser }) => {
  const { page, handle, context } = await newMember(browser, 'gifter')
  const alt = 'Two colours swapping sides'
  const article = await postGif(page, `Dancing colours from ${handle}`, alt)
  const picture = article.getByRole('img', { name: alt })

  await expect(picture).toHaveAttribute('src', /\/640\.webp$/)
  const pause = article.getByRole('button', { name: 'Pause GIF' })
  await expect(pause).toBeVisible()
  // Centred, so the phone's bottom bar is not over it.
  await pause.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await expectOnScreen(pause)

  await pause.click()
  await expect(picture).toHaveAttribute('src', /\/still\.webp$/)
  await expect(article.getByRole('button', { name: 'Play GIF' })).toBeVisible()
  await article.getByRole('button', { name: 'Play GIF' }).click()
  await expect(picture).toHaveAttribute('src', /\/640\.webp$/)

  // The stored picture really is an animation, and the still beside it is one frame.
  const src = (await picture.getAttribute('src'))!
  const moving = await page.request.get(src)
  expect(moving.headers()['content-type']).toContain('image/webp')
  expect((await moving.body()).includes(Buffer.from('ANIM'))).toBe(true)
  const still = await page.request.get(src.replace('640.webp', 'still.webp'))
  expect((await still.body()).includes(Buffer.from('ANIM'))).toBe(false)

  await article.getByRole('link', { name: new RegExp(`^View GIF 1 of 1: ${alt}`) }).click()
  const viewer = page.getByRole('dialog', { name: 'Image' })
  await expect(viewer).toBeVisible()
  await expect(viewer.getByRole('img', { name: alt })).toHaveAttribute('src', /\/1600\.webp$/)
  await viewer.getByRole('button', { name: 'Pause GIF' }).click()
  await expect(viewer.getByRole('img', { name: alt })).toHaveAttribute('src', /\/still\.webp$/)
  await expectOnScreen(viewer.getByRole('button', { name: 'Play GIF' }))
  await page.keyboard.press('Escape')
  await expect(viewer).toBeHidden()
  await context.close()
})

test('a reader who asks for less motion gets the still, and can still play it', async ({ browser }) => {
  const { page, handle, context } = await newMember(browser, 'calm', { reducedMotion: 'reduce' })
  const alt = 'A calm GIF'
  const article = await postGif(page, `Gentle one from ${handle}`, alt)
  const picture = article.getByRole('img', { name: alt })
  await expect(picture).toHaveAttribute('src', /\/still\.webp$/)
  await article.getByRole('button', { name: 'Play GIF' }).click()
  await expect(picture).toHaveAttribute('src', /\/640\.webp$/)
  await context.close()
})

test('a quote of a GIF shows its first frame, which never moves', async ({ browser }) => {
  const { page, handle, context } = await newMember(browser, 'quoter')
  const alt = 'Swapping colours again'
  const article = await postGif(page, `Original GIF by ${handle}`, alt)
  const id = (await article.getAttribute('id'))!.replace('post-', '')
  await page.goto(`/p/${id}/quote`)
  await page.getByRole('textbox', { name: 'New post' }).fill(`Quoting ${handle}`)
  await page.getByRole('button', { name: 'Post', exact: true }).click()
  await page.waitForURL(/\/p\/[0-9a-f-]+$/)
  const quoted = page.locator('article', { hasText: `Quoting ${handle}` }).first().locator('.quoted-post')
  await expect(quoted.getByRole('img', { name: alt })).toHaveAttribute('src', /\/still\.webp$/)
  await context.close()
})

test('a GIF over 10 MB is refused before it is sent', async ({ browser }) => {
  const { page, context } = await newMember(browser, 'bigif')
  await page.goto('/')
  await page.getByRole('textbox', { name: 'New post' }).click()
  await page.locator('#compose input[type="file"]:not([accept*="video"])').setInputFiles({
    name: 'huge.gif',
    mimeType: 'image/gif',
    buffer: Buffer.concat([gif(), Buffer.alloc(10 * 1024 * 1024)]),
  })
  await expect(page.getByRole('alert').filter({ hasText: 'That GIF is too large' })).toBeVisible()
  await context.close()
})

test('GIFs have a button of their own, which offers only GIFs, apart from the photo one @mobile', async ({ browser }) => {
  const { page, context } = await newMember(browser, 'gifbutton')
  await page.goto('/')
  await page.getByRole('textbox', { name: 'New post' }).click()
  const picker = page.locator('#compose input[type="file"]:not([accept*="video"])')

  // Built with a GIF search, the GIF button opens it and the file comes through its "Upload a GIF file instead".
  // The page says which it was built with; the key may be in apps/web/.env.local rather than this shell.
  await context.route(/^https:\/\/api\.giphy\.com\//, (route) => route.abort())
  const photo = page.getByRole('button', { name: /^Add images/ })
  const gifButton = page.getByRole('button', { name: /^(Search GIFs$|Add a GIF)/ })
  await expect(photo).toBeVisible()
  await expect(gifButton).toBeVisible()
  const searches = (await gifButton.getAttribute('aria-label')) === 'Search GIFs'
  await expectOnScreen(gifButton)
  // On a phone the words are dropped and only the icons stay: both must still be there.
  await expect(gifButton.locator('.gif-glyph')).toBeVisible()
  await expect(photo.locator('svg')).toBeVisible()

  // Each opens the same picker, offering what its own name says.
  const photos = page.waitForEvent('filechooser')
  await photo.click()
  await (await photos).setFiles([])
  expect(await picker.getAttribute('accept')).toBe('image/jpeg,image/png,image/webp')

  const gifs = page.waitForEvent('filechooser')
  await gifButton.click()
  if (searches) await page.getByRole('dialog', { name: 'Search GIFs' }).getByRole('button', { name: 'Upload a GIF file instead' }).click()
  const chooser = await gifs
  expect(await picker.getAttribute('accept')).toBe('image/gif')
  await chooser.setFiles({ name: 'dance.gif', mimeType: 'image/gif', buffer: gif() })
  await expect(page.getByLabel('Description of GIF 1')).toBeVisible()
  await context.close()
})

// A post's GIF names its provider. These need no GIPHY key: drawing a GIF never does, only searching.
test('a GIPHY GIF in a post is drawn from GIPHY by its id, with its credit and Pause', async ({ browser }) => {
  const { page, handle, context } = await newMember(browser, 'giphypost')
  const id = `e2e${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`
  await context.route(/^https:\/\/media1\.giphy\.com\//, (route) => route.fulfill({ contentType: 'image/gif', body: gif() }))
  const postId = await seedGifPost(handle, `A GIPHY GIF from ${handle}`, { provider: 'giphy', id, alt: 'A cat waving' })
  await page.goto(`/p/${postId}`)
  const article = page.locator('article', { hasText: `A GIPHY GIF from ${handle}` }).first()
  await expect(article.getByRole('img', { name: 'A cat waving' })).toHaveAttribute('src', `https://media1.giphy.com/media/${id}/giphy.webp`)
  await expect(article.getByText('GIF via GIPHY')).toBeVisible()
  await article.getByRole('button', { name: 'Pause GIF' }).click()
  await expect(article.getByRole('img', { name: 'A cat waving' })).toHaveAttribute('src', `https://media1.giphy.com/media/${id}/giphy_s.gif`)
  await context.close()
})

test('a GIF from a provider this app does not know says "GIF unavailable" and asks no one for it', async ({ browser }) => {
  const { page, handle, context } = await newMember(browser, 'unknowngif')
  const asked: string[] = []
  page.on('request', (request) => {
    if (request.url().includes('tg-42')) asked.push(request.url())
  })
  const text = `A GIF from elsewhere, by ${handle}`
  const postId = await seedGifPost(handle, text, { provider: 'testgif', id: 'tg-42', alt: 'A dog dancing' })
  await page.goto(`/p/${postId}`)
  const article = page.locator('article', { hasText: text }).first()
  await expect(article.getByRole('img', { name: 'GIF unavailable: A dog dancing' })).toBeVisible()
  await expect(article.getByRole('button', { name: /GIF/ })).toHaveCount(0)
  // The words are still the post; the page is whole.
  await expect(article.getByText(text)).toBeVisible()
  await expect(page.getByRole('heading', { name: 'We could not load this page' })).toBeHidden()
  expect(asked).toEqual([])
  await context.close()
})

test("a quote of a post with a GIPHY GIF shows the GIF's first frame, which never moves", async ({ browser }) => {
  const { page, handle, context } = await newMember(browser, 'quotegiphy')
  const id = `e2e${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`
  await context.route(/^https:\/\/media1\.giphy\.com\//, (route) => route.fulfill({ contentType: 'image/gif', body: gif() }))
  const quoted = await seedGifPost(handle, '', { provider: 'giphy', id, alt: 'A cat waving' })
  const text = `Look at this, from ${handle}`
  const quoting = await seedQuotePost(handle, text, quoted)
  await page.goto(`/p/${quoting}`)
  const card = page.locator('article', { hasText: text }).first().locator('.quoted-post')
  await expect(card.getByRole('img', { name: 'A cat waving' })).toHaveAttribute('src', `https://media1.giphy.com/media/${id}/giphy_s.gif`)
  await expect(card.getByRole('button', { name: /GIF/ })).toHaveCount(0)
  await context.close()
})

// KLIPY's media addresses come from its API, as given: each reader's browser asks KLIPY's Items
// API for a posted GIF by its slug. These need a web app built with a KLIPY key (any value: KLIPY
// is answered here, never reached). CI builds with a stand-in; here:
//
//   NEXT_PUBLIC_KLIPY_API_KEY=stand-in pnpm dev:web
//   NEXT_PUBLIC_KLIPY_API_KEY=stand-in pnpm e2e gifs
const KLIPY_KEY = 'needs a web app built with a KLIPY key; see the comment above this test'
const KLIPY_STATIC = 'https://static.klipy.com/ii/e2e'
const klipyFiles = (slug: string) => ({
  md: { webp: { url: `${KLIPY_STATIC}/${slug}-md.webp`, width: 498, height: 373 }, jpg: { url: `${KLIPY_STATIC}/${slug}-md.jpg`, width: 498, height: 373 } },
  sm: { webp: { url: `${KLIPY_STATIC}/${slug}-sm.webp`, width: 220, height: 165 }, jpg: { url: `${KLIPY_STATIC}/${slug}-sm.jpg`, width: 220, height: 165 } },
})

/** Answers KLIPY for `context`: its media with a GIF, and its Items API with every slug asked for but `gone`, or a 503 while `klipy.down`. Returns the Items requests. */
async function answerKlipy(context: import('@playwright/test').BrowserContext, { gone = [] as string[], klipy = { down: false } } = {}) {
  const items: string[] = []
  await context.route(/^https:\/\/static\.klipy\.com\//, (route) => route.fulfill({ contentType: 'image/gif', body: gif() }))
  await context.route(/^https:\/\/api\.klipy\.com\//, (route) => {
    const url = new URL(route.request().url())
    items.push(url.toString())
    const headers = { 'access-control-allow-origin': '*' }
    if (klipy.down) return route.fulfill({ status: 503, headers, json: { result: false } })
    // Like KLIPY: a search's tag (`--abc123`) is taken and left off the answer.
    const untagged = (slug: string) => (slug.lastIndexOf('--') > 0 ? slug.slice(0, slug.lastIndexOf('--')) : slug)
    const slugs = (url.searchParams.get('slugs') ?? '').split(',').filter((slug) => slug && !gone.includes(slug))
    const data = slugs.map((slug) => ({ id: 1, slug: untagged(slug), title: slug, type: 'gif', file: klipyFiles(untagged(slug)) }))
    return route.fulfill({ headers, json: { result: true, data: { data, current_page: 1, per_page: data.length, has_next: false } } })
  })
  return items
}

test("a KLIPY GIF in a post is asked for by its slug from the reader's browser, with its credit and Pause", async ({ browser }) => {
  test.skip(!process.env.NEXT_PUBLIC_KLIPY_API_KEY, KLIPY_KEY)
  const { page, handle, context } = await newMember(browser, 'klipypost')
  const items = await answerKlipy(context)
  const plain = `e2e-wave-${crypto.randomUUID().slice(0, 8)}`
  // As KLIPY's search gives it: with a tag for the search, which the post keeps.
  const slug = `${plain}--k5qYOIzM7`
  const postId = await seedGifPost(handle, `A KLIPY GIF from ${handle}`, { provider: 'klipy', id: slug, alt: 'A cat waving' })
  await page.goto(`/p/${postId}`)
  const article = page.locator('article', { hasText: `A KLIPY GIF from ${handle}` }).first()
  const picture = article.getByRole('img', { name: 'A cat waving' })
  await expect(picture).toHaveAttribute('src', `${KLIPY_STATIC}/${plain}-md.webp`)
  await expect(article.getByText('GIF via KLIPY')).toBeVisible()
  // Every KLIPY GIF the page shows is asked for in one request; this post's is among them.
  const asked = items.map((url) => new URL(url)).find((url) => url.searchParams.get('slugs')?.split(',').includes(slug))
  expect(asked, 'the Items API was asked for this slug').toBeTruthy()
  expect(asked!.origin + asked!.pathname).toBe(`https://api.klipy.com/api/v1/${process.env.NEXT_PUBLIC_KLIPY_API_KEY}/gifs/items`)
  expect(asked!.searchParams.has('customer_id')).toBe(false)
  await article.getByRole('button', { name: 'Pause GIF' }).click()
  await expect(picture).toHaveAttribute('src', `${KLIPY_STATIC}/${plain}-md.jpg`)
  await context.close()
})

test('a KLIPY GIF that KLIPY no longer serves says "GIF unavailable", and its quote says so too', async ({ browser }) => {
  test.skip(!process.env.NEXT_PUBLIC_KLIPY_API_KEY, KLIPY_KEY)
  const { page, handle, context } = await newMember(browser, 'klipygone')
  const slug = `e2e-gone-${crypto.randomUUID().slice(0, 8)}`
  await answerKlipy(context, { gone: [slug] })
  const text = `A removed KLIPY GIF, by ${handle}`
  const postId = await seedGifPost(handle, text, { provider: 'klipy', id: slug, alt: 'A dog dancing' })
  const quoting = await seedQuotePost(handle, `Quoting it, ${handle}`, postId)
  await page.goto(`/p/${postId}`)
  const article = page.locator('article', { hasText: text }).first()
  await expect(article.getByRole('img', { name: 'GIF unavailable: A dog dancing' })).toBeVisible()
  await expect(article.getByRole('button', { name: /GIF/ })).toHaveCount(0)
  await page.goto(`/p/${quoting}`)
  await expect(page.locator('article', { hasText: `Quoting it, ${handle}` }).first().locator('.quoted-post').getByText('GIF unavailable.')).toBeVisible()
  await context.close()
})

test("a quote of a post with a KLIPY GIF shows the first frame KLIPY gives, which never moves", async ({ browser }) => {
  test.skip(!process.env.NEXT_PUBLIC_KLIPY_API_KEY, KLIPY_KEY)
  const { page, handle, context } = await newMember(browser, 'quoteklipy')
  await answerKlipy(context)
  const slug = `e2e-quote-${crypto.randomUUID().slice(0, 8)}`
  const quoted = await seedGifPost(handle, '', { provider: 'klipy', id: slug, alt: 'A cat waving' })
  const text = `Look at this KLIPY one, from ${handle}`
  const quoting = await seedQuotePost(handle, text, quoted)
  await page.goto(`/p/${quoting}`)
  const card = page.locator('article', { hasText: text }).first().locator('.quoted-post')
  await expect(card.getByRole('img', { name: 'A cat waving' })).toHaveAttribute('src', `${KLIPY_STATIC}/${slug}-md.jpg`)
  await expect(card.getByRole('button', { name: /GIF/ })).toHaveCount(0)
  await context.close()
})

test('when KLIPY cannot be reached the post says so, and Try again asks again', async ({ browser }) => {
  test.skip(!process.env.NEXT_PUBLIC_KLIPY_API_KEY, KLIPY_KEY)
  const { page, handle, context } = await newMember(browser, 'klipyretry')
  const klipy = { down: true }
  const items = await answerKlipy(context, { klipy })
  const slug = `e2e-retry-${crypto.randomUUID().slice(0, 8)}`
  const text = `KLIPY was down for ${handle}`
  const postId = await seedGifPost(handle, text, { provider: 'klipy', id: slug, alt: 'A cat waving' })
  await page.goto(`/p/${postId}`)
  const article = page.locator('article', { hasText: text }).first()
  await expect(article.getByRole('alert')).toContainText('Could not load this GIF from KLIPY.')
  const before = items.length
  klipy.down = false
  await article.getByRole('button', { name: 'Try again' }).click()
  await expect(article.getByRole('img', { name: 'A cat waving' })).toHaveAttribute('src', `${KLIPY_STATIC}/${slug}-md.webp`)
  expect(items.length).toBeGreaterThan(before)
  await context.close()
})
