import { type APIRequestContext, expect, type Locator, test } from '@playwright/test'
import { makeMinor, seedVideoPost } from '../lib/db.ts'
import { newMember, post } from '../lib/members.ts'
import { png } from '../lib/png.ts'

// What a link to HeyNaija shows when it is pasted into WhatsApp, X, Facebook and
// the rest: the tags in the page's <head> and the 1200×630 picture each names
// (apps/web/lib/previews.ts, apps/web/lib/preview-cards/). Fetched here as the
// fetchers do: no cookie, no JavaScript. The pictures are drawn from what a
// visitor may see, so nothing a visitor may not see ever has one.

/** Facebook's fetcher, which iMessage, Instagram and Threads use too. */
const FETCHER = { 'user-agent': 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)' }

const decode = (s: string) =>
  s.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')

type Tags = {
  html: string
  title: string | undefined
  meta: (key: string) => string | undefined
  link: (rel: string) => string | undefined
  data: (type: string) => Record<string, unknown> | undefined
}

const escapeRegExp = (s: string) => s.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')

/** A page as a link-preview fetcher reads it: the tags must be inside <head>. */
async function read(request: APIRequestContext, path: string, headers: Record<string, string> = FETCHER): Promise<Tags> {
  const res = await request.get(path, { headers })
  expect(res.status(), path).toBeLessThan(500)
  const html = await res.text()
  const [head = ''] = html.split('</head>')
  const found = (re: RegExp) => {
    const m = head.match(re)?.[1]
    return m === undefined ? undefined : decode(m)
  }
  const data = [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/gs)].map((m) => JSON.parse(m[1]!) as Record<string, unknown>)
  return {
    html,
    title: found(/<title>([^<]*)<\/title>/),
    meta: (key) => found(new RegExp(`<meta (?:property|name)="${escapeRegExp(key)}" content="([^"]*)"`)),
    link: (rel) => found(new RegExp(`<link rel="${escapeRegExp(rel)}" href="([^"]*)"`)),
    data: (type) => data.find((d) => d['@type'] === type),
  }
}

/** A JPEG's size, from its frame header. */
function jpegSize(jpeg: Buffer): { width: number; height: number } {
  let at = 2
  while (at + 9 < jpeg.length) {
    if (jpeg[at] !== 0xff) throw new Error(`not a JPEG marker at ${at}`)
    const marker = jpeg[at + 1]!
    if (marker === 0xff) {
      at += 1
      continue
    }
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { height: jpeg.readUInt16BE(at + 5), width: jpeg.readUInt16BE(at + 7) }
    }
    at += 2 + jpeg.readUInt16BE(at + 2)
  }
  throw new Error('no frame header')
}

/** The path and query of a picture's absolute address. */
const pathOf = (address: string | undefined) => {
  const url = new URL(address ?? '', 'http://x')
  return `${url.pathname}${url.search}`
}

/** A picture every platform shows large: 1200×630, a JPEG small enough for WhatsApp. */
async function expectPicture(request: APIRequestContext, address: string | undefined, keepSeconds = 60) {
  const res = await request.get(pathOf(address))
  expect(res.status(), address).toBe(200)
  expect(res.headers()['content-type']).toBe('image/jpeg')
  expect(res.headers()['cache-control']).toBe(`public, max-age=${keepSeconds}`)
  const body = await res.body()
  expect(body.length).toBeLessThanOrEqual(280_000)
  expect(jpegSize(body)).toEqual({ width: 1200, height: 630 })
}

/** The address answers no picture, and nothing may keep that answer. */
async function expectNoPicture(request: APIRequestContext, address: string | undefined) {
  const res = await request.get(pathOf(address))
  expect(res.status(), address).toBe(404)
  expect(res.headers()['cache-control']).toMatch(/no-store/)
}

const idOf = async (article: Locator) => (await article.getAttribute('id'))!.replace(/^post-/, '')

/** The addresses a sitemap or sitemap index names. */
const locs = (xml: string) => [...xml.matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => decode(m[1]!))

/**
 * The sitemap's lists of posts and profiles are kept for an hour (SITEMAP_KEPT_MS,
 * ADR 0045), so a new post shows in them only when the API keeps them for seconds:
 * CI starts it with SITEMAP_KEPT_MS=2000 and sets E2E_SITEMAP_KEPT_MS to match.
 * Against a dev API: `SITEMAP_KEPT_MS=2000 pnpm dev:api`, then
 * `E2E_SITEMAP_KEPT_MS=2000 pnpm e2e link-previews`.
 */
const sitemapKeptMs = Number(process.env.E2E_SITEMAP_KEPT_MS ?? 0)

/** Every post and profile the sitemaps name, by path. */
async function everythingListed(request: APIRequestContext): Promise<Set<string>> {
  const sitemaps = locs(await (await request.get('/sitemap.xml')).text()).map(pathOf).filter((path) => !path.endsWith('/pages.xml'))
  const listed = new Set<string>()
  for (const sitemap of sitemaps) {
    const res = await request.get(sitemap)
    // A page past the last: the lists were worked out again between the two requests.
    if (res.status() === 404) continue
    expect(res.status(), sitemap).toBe(200)
    for (const address of locs(await res.text())) listed.add(pathOf(address))
  }
  return listed
}

test("a post's link is named the way X names one, with a picture of the post", async ({ browser, request }) => {
  const author = await newMember(browser, 'og_words')
  const text = `Suya at Wuse market tonight, says ${author.handle}`
  const id = await idOf(await post(author.page, text))
  await author.context.close()

  const page = await read(request, `/p/${id}`)
  // The tab and search results carry the words; the preview puts them under the name.
  expect(page.title).toBe(`@${author.handle} on HeyNaija: "${text}"`)
  expect(page.meta('og:title')).toBe(`@${author.handle} on HeyNaija`)
  expect(page.meta('og:description')).toBe(text)
  expect(page.meta('og:type')).toBe('article')
  expect(page.meta('twitter:card')).toBe('summary_large_image')
  expect(page.meta('og:image')).toMatch(new RegExp(`^https?://[^/]+/preview/p/${id}\\.jpg\\?v=[0-9a-z]+$`))
  expect(page.meta('og:image:width')).toBe('1200')
  expect(page.meta('og:image:height')).toBe('630')
  expect(page.meta('og:image:alt')).toBe(`@${author.handle}: ${text}`)
  expect(page.meta('twitter:image')).toBe(page.meta('og:image'))
  expect(page.link('canonical')).toMatch(new RegExp(`/p/${id}$`))
  expect(page.meta('robots')).toMatch(/max-image-preview:large/)
  await expectPicture(request, page.meta('og:image'))

  // For search engines: the post, its author and its words.
  const data = page.data('SocialMediaPosting')
  expect(data?.text).toBe(text)
  expect((data?.author as { url: string }).url).toMatch(new RegExp(`/u/${author.handle}$`))
})

test("a picture post's link shows the picture, described by its own words", async ({ browser, request }) => {
  const { page, context, handle } = await newMember(browser, 'og_photo')
  await page.goto('/')
  const box = page.getByRole('textbox', { name: 'New post' })
  await box.click()
  const text = `Evening in Balogun, from ${handle}`
  await box.fill(text)
  await page.locator('#compose input[type="file"]:not([accept*="video"])').setInputFiles({ name: 'market.png', mimeType: 'image/png', buffer: png(1280, 720) })
  const alt = 'The market at dusk'
  await page.getByLabel('Description of image 1').fill(alt)
  const submit = page.getByRole('button', { name: 'Post', exact: true })
  await expect(submit).toBeEnabled({ timeout: 45_000 })
  await submit.click()
  const article = page.locator('article', { hasText: text }).first()
  await expect(article.getByRole('img', { name: alt })).toBeVisible({ timeout: 30_000 })
  const id = await idOf(article)
  await context.close()

  const tags = await read(request, `/p/${id}`)
  expect(tags.meta('og:image:alt')).toBe(alt)
  await expectPicture(request, tags.meta('og:image'))
  expect(tags.data('SocialMediaPosting')?.image).toEqual([expect.stringMatching(/\/1600\.webp$/)])
})

test("a video post with no words is named by its video, and its data says how long it is", async ({ browser, request }) => {
  const author = await newMember(browser, 'og_video')
  await author.context.close()
  const { postId } = await seedVideoPost(author.handle, '')

  const page = await read(request, `/p/${postId}`)
  expect(page.title).toBe(`@${author.handle} on HeyNaija: Video (1:00)`)
  expect(page.meta('og:description')).toBe('Video (1:00)')
  await expectPicture(request, page.meta('og:image'))
  const video = page.data('SocialMediaPosting')?.video as Record<string, unknown>
  expect(video['@type']).toBe('VideoObject')
  expect(video.duration).toBe('PT1M')
  expect(video.thumbnailUrl).toMatch(/\/poster\.webp$/)
})

test('a post marked sensitive has no picture, whoever asks, and signed out its link names nothing of it', async ({ browser, request }) => {
  const author = await newMember(browser, 'og_marked')
  try {
    const text = `Accident on Third Mainland Bridge, from ${author.handle}`
    const id = await idOf(await post(author.page, text))
    const before = await read(request, `/p/${id}`)
    await expectPicture(request, before.meta('og:image'))

    expect((await author.page.request.put(`/api/v1/posts/${id}/sensitive`)).status()).toBe(204)
    // The same address answers nothing now, even to its author: the picture is drawn
    // from what a visitor is sent, and never with the cookie of whoever asks.
    await expectNoPicture(request, before.meta('og:image'))
    await expectNoPicture(author.page.request, before.meta('og:image'))

    // Signed out, the link has the site's own preview and is kept out of search.
    const after = await read(request, `/p/${id}`)
    expect(after.html).not.toContain(text)
    expect(after.meta('robots')).toMatch(/noindex/)
    expect(after.meta('og:image')).toMatch(/\/preview\/page\/home\.jpg\?v=\d+$/)
    expect(after.data('SocialMediaPosting')).toBeUndefined()

    // Its author still reads it, and even their own page's tags leave its words out.
    const own = await read(author.page.request, `/p/${id}`)
    expect(own.meta('og:description')).toBe(`A post by @${author.handle} on HeyNaija.`)
    expect(own.title).toBe(`@${author.handle} on HeyNaija`)
    expect(own.meta('og:image')).toMatch(/\/preview\/page\/home\.jpg\?v=\d+$/)
    expect(own.data('SocialMediaPosting')).toBeUndefined()
  } finally {
    await author.context.close()
  }
})

test("a deleted post's picture is gone, and so is a minor's", async ({ browser, request }) => {
  const author = await newMember(browser, 'og_gone')
  const minor = await newMember(browser, 'og_minor')
  try {
    const deleted = await idOf(await post(author.page, `Soon gone, from ${author.handle}`))
    const young = await idOf(await post(minor.page, `Homework done, from ${minor.handle}`))
    const pictures = await Promise.all([deleted, young].map(async (id) => (await read(request, `/p/${id}`)).meta('og:image')))
    for (const picture of pictures) await expectPicture(request, picture)

    expect((await author.page.request.delete(`/api/v1/posts/${deleted}`)).status()).toBe(204)
    await makeMinor(minor.handle)
    for (const picture of pictures) {
      await expectNoPicture(request, picture)
      await expectNoPicture(minor.page.request, picture)
    }
    const page = await read(request, `/p/${deleted}`)
    expect(page.meta('robots')).toMatch(/noindex/)
    expect(page.meta('og:image')).toMatch(/\/preview\/page\/home\.jpg\?v=\d+$/)
  } finally {
    await author.context.close()
    await minor.context.close()
  }
})

test('a profile and a community each have a picture of their own', async ({ browser, request }) => {
  const member = await newMember(browser, 'og_profile')
  await post(member.page, `First post, from ${member.handle}`)
  await member.context.close()

  const profile = await read(request, `/u/${member.handle}`)
  expect(profile.title).toBe(`@${member.handle} on HeyNaija`)
  expect(profile.meta('og:type')).toBe('profile')
  expect(profile.meta('og:image')).toMatch(new RegExp(`/preview/u/${member.handle}\\.jpg\\?v=[0-9a-z]+$`))
  // Slack shows these under the card, as it does for X profiles.
  expect([profile.meta('twitter:label1'), profile.meta('twitter:data1')]).toEqual(['Posts', '1'])
  expect(profile.data('ProfilePage')?.mainEntity).toMatchObject({ '@type': 'Person', alternateName: `@${member.handle}` })
  await expectPicture(request, profile.meta('og:image'))

  const community = await read(request, '/c/lagos')
  expect(community.title).toBe('Lagos community on HeyNaija')
  expect(community.meta('og:image')).toMatch(/\/preview\/c\/lagos\.jpg\?v=[0-9a-z]+$/)
  await expectPicture(request, community.meta('og:image'))
})

test("the site's pages each have a fixed picture, and an address the site does not know has none", async ({ request }) => {
  for (const [path, card] of [['/rules', 'rules'], ['/charter', 'charter'], ['/c', 'communities'], ['/', 'home']] as const) {
    const page = await read(request, path)
    expect(page.meta('og:image'), path).toMatch(new RegExp(`/preview/page/${card}\\.jpg\\?v=\\d+$`))
    expect(page.meta('twitter:card'), path).toBe('summary_large_image')
    await expectPicture(request, page.meta('og:image'), 86_400)
  }
  expect((await read(request, '/')).data('WebSite')).toMatchObject({ name: 'HeyNaija' })
  // Nothing from the address is ever drawn: an unknown name, a member who does not
  // exist, a post that does not, or anything that is not a .jpg is not found.
  for (const path of [
    '/preview/page/settings.jpg',
    '/preview/page/rules.png',
    '/preview/page/..%2Frules.jpg',
    '/preview/u/nobody_e2e_here.jpg',
    '/preview/c/no-such-community.jpg',
    '/preview/p/0b5f0c1e-6d0f-4a43-9b8e-1b9a2b3c4d5e.jpg',
    '/preview/p/not-a-post.jpg',
  ]) await expectNoPicture(request, path)
})

test('this copy of the site keeps search engines out but lets link-preview fetchers in, and lists its pages', async ({ request }) => {
  const robots = await (await request.get('/robots.txt')).text()
  const groups = robots.trim().split(/\n\n+/)
  const fetchers = groups.find((g) => g.includes('User-Agent: Twitterbot'))
  expect(fetchers).toContain('User-Agent: WhatsApp')
  expect(fetchers).toContain('Allow: /')
  expect(groups.find((g) => g.startsWith('User-Agent: *'))).toContain('Disallow: /')
  // Only the real site names its sitemap.
  expect(robots).not.toContain('Sitemap:')

  // /sitemap.xml is an index (ADR 0045): the site's own pages, then pages of posts and of profiles.
  const index = await request.get('/sitemap.xml')
  expect(index.ok()).toBe(true)
  expect(index.headers()['content-type']).toBe('application/xml')
  const sitemaps = locs(await index.text())
  expect(sitemaps[0]).toMatch(/\/sitemap\/pages\.xml$/)
  for (const sitemap of sitemaps) {
    expect(pathOf(sitemap), sitemap).toMatch(/^\/sitemap\/(pages|posts-[1-9][0-9]*|profiles-[1-9][0-9]*)\.xml$/)
    expect((await request.get(pathOf(sitemap))).status(), sitemap).toBe(200)
  }
  const pages = await (await request.get('/sitemap/pages.xml')).text()
  expect(pages).toMatch(/<loc>https?:\/\/[^<]+\/rules<\/loc>/)
  expect(pages).toMatch(/<loc>https?:\/\/[^<]+\/c\/lagos<\/loc>/)
  for (const unknown of ['/sitemap/posts-0.xml', '/sitemap/posts-99999.xml', '/sitemap/members-1.xml', '/sitemap/pages']) {
    expect((await request.get(unknown)).status(), unknown).toBe(404)
  }
})

test('the sitemap lists the posts and profiles a visitor may open, and nothing a visitor cannot', async ({ browser, request }) => {
  test.skip(!sitemapKeptMs, 'needs the API keeping the sitemap for seconds; see the comment above sitemapKeptMs')
  const author = await newMember(browser, 'map_author')
  const minor = await newMember(browser, 'map_minor')
  try {
    // A minor before they post: no list ever held them as an adult.
    await makeMinor(minor.handle)
    const young = await idOf(await post(minor.page, `Homework done, from ${minor.handle}`))
    const open = await idOf(await post(author.page, `For everyone, from ${author.handle}`))
    const marked = await idOf(await post(author.page, `Marked later, from ${author.handle}`))
    expect((await author.page.request.put(`/api/v1/posts/${marked}/sensitive`)).status()).toBe(204)
    const deleted = await idOf(await post(author.page, `Deleted later, from ${author.handle}`))
    expect((await author.page.request.delete(`/api/v1/posts/${deleted}`)).status()).toBe(204)
    // Posted after all of that: a list that names it was worked out afterwards.
    const last = await idOf(await post(author.page, `Last of all, from ${author.handle}`))

    let listed = new Set<string>()
    await expect
      .poll(async () => {
        listed = await everythingListed(request)
        return listed.has(`/p/${last}`) && listed.has(`/u/${author.handle}`)
      }, { timeout: 30_000 })
      .toBe(true)
    expect(listed.has(`/p/${open}`)).toBe(true)
    for (const hidden of [marked, deleted, young]) expect(listed.has(`/p/${hidden}`), hidden).toBe(false)
    expect(listed.has(`/u/${minor.handle}`)).toBe(false)
  } finally {
    await author.context.close()
    await minor.context.close()
  }
})
