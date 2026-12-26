import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, beforeEach, test } from 'node:test'
import { linkPreviews, members, postMentions } from '@heynaija/db'
import { eq, sql } from 'drizzle-orm'
import sharp from 'sharp'
import type { ContentScanner } from '../media/media.service.js'
import type { Bucket, ObjectStore } from '../media/object-store.js'
import { PostsService } from '../posts/posts.service.js'
import { TextLinksError } from './link-text.js'
import { db, migrate, pool, reset } from '../test-db.js'
import { documentKind, documentKindOfAddress, fileNameOf, fileSize, guessFromAddress, type LinkJobs, LinksService } from './links.service.js'
import { FetchRefused, type Fetched, type GetOptions, type PageFetcher, SiteAnswered, WrongKind } from './safe-fetch.js'
import { xEmbedAddress } from './x-post.js'
import { isYouTubeVideo, youTubeMusicCover } from './youtube.js'

class MemoryStore implements ObjectStore {
  readonly objects = new Map<string, Buffer>()
  private k = (bucket: Bucket, key: string) => `${bucket}/${key}`
  async presignUpload(key: string) {
    return `memory://uploads/${key}`
  }
  async size(bucket: Bucket, key: string) {
    return this.objects.get(this.k(bucket, key))?.length ?? null
  }
  async read(bucket: Bucket, key: string) {
    return this.objects.get(this.k(bucket, key))!
  }
  async write(bucket: Bucket, key: string, body: Buffer) {
    this.objects.set(this.k(bucket, key), body)
  }
  async remove(bucket: Bucket, key: string) {
    this.objects.delete(this.k(bucket, key))
  }
  keys() {
    return [...this.objects.keys()].sort()
  }
}

class RecordingJobs implements LinkJobs {
  readonly queued: string[] = []
  async buildPreview(url: string) {
    this.queued.push(url)
  }
}

/** The web, as a table of address → answer. Anything not listed is a connection error. */
class FakeWeb implements PageFetcher {
  readonly pages = new Map<string, { type: string; body: Buffer | string } | Error>()
  readonly asked: string[] = []
  async get(url: string, options: GetOptions): Promise<Fetched> {
    this.asked.push(url)
    const answer = this.pages.get(url)
    if (!answer) throw new FetchRefused('no such site')
    if (answer instanceof Error) throw answer
    if (!options.accept.some((type) => answer.type.startsWith(type))) throw new WrongKind(answer.type, Buffer.byteLength(answer.body))
    return { url: new URL(url), contentType: answer.type, body: Buffer.from(answer.body) }
  }
  html(url: string, html: string) {
    this.pages.set(url, { type: 'text/html', body: html })
  }
  image(url: string, body: Buffer, type = 'image/png') {
    this.pages.set(url, { type, body })
  }
}

const picture = (width = 1200, height = 630) =>
  sharp({ create: { width, height, channels: 3, background: '#2a7' } }).png().toBuffer()

const ada = randomUUID()
const bayo = randomUUID()
const STORY = 'https://news.example.com/story'
const story = (extra = '') => `<head><title>The story</title>
  <meta property="og:description" content="What happened &amp; why.">
  <meta property="og:site_name" content="Example News">
  <meta property="og:image" content="https://news.example.com/cover.png">${extra}</head>`

let store: MemoryStore
let jobs: RecordingJobs
let web: FakeWeb
let scanner: ContentScanner
let service: LinksService
let xPostCards: boolean
let posts: PostsService

before(migrate)
beforeEach(async () => {
  await reset()
  await db.insert(members).values([
    { id: ada, handle: 'ada' },
    { id: bayo, handle: 'bayo' },
  ])
  store = new MemoryStore()
  jobs = new RecordingJobs()
  web = new FakeWeb()
  scanner = { scan: async () => 'clear' }
  xPostCards = true
  service = new LinksService(db, store, jobs, web, { scan: (b) => scanner.scan(b) }, { onForAnyone: async () => xPostCards })
  posts = new PostsService(db)
})
after(() => pool.end())

const rowOf = async (url = STORY) => (await db.select().from(linkPreviews).where(eq(linkPreviews.url, url)))[0]
const age = (url: string, column: 'fetched_at' | 'requested_at', interval: string) =>
  db.execute(sql`update link_previews set ${sql.raw(column)} = now() - ${sql.raw(`interval '${interval}'`)} where url = ${url}`)

test('asking for a preview queues it once, however many posts link there', async () => {
  await service.request(STORY)
  await service.request(STORY)
  await service.request(STORY)
  assert.deepEqual(jobs.queued, [STORY])
  assert.equal((await rowOf())!.status, 'pending')
})

test('a page becomes a card: title, description, site and a thumbnail kept in our own storage', async () => {
  web.html(STORY, story())
  web.image('https://news.example.com/cover.png', await picture())
  await service.request(STORY)
  await service.buildPreview(STORY)

  const row = (await rowOf())!
  assert.equal(row.status, 'ready')
  assert.deepEqual([row.title, row.description, row.siteName], ['The story', 'What happened & why.', 'Example News'])
  assert.ok(row.imageId)
  assert.deepEqual(store.keys(), [`media/links/${row.imageId}/640.webp`])
  const meta = await sharp(store.objects.get(`media/links/${row.imageId}/640.webp`)!).metadata()
  assert.deepEqual([meta.format, meta.width, meta.height], ['webp', 640, 336])
  assert.deepEqual([row.imageWidth, row.imageHeight], [640, 336])
})

test('a picture that cannot be used leaves a card without one', async () => {
  web.html(STORY, story())

  // Missing, then too small to be more than an icon, then not a raster image at all, then blocked.
  const cases: [string, () => void | Promise<void>][] = [
    ['missing', () => {}],
    ['icon', async () => web.image('https://news.example.com/cover.png', await picture(64, 64))],
    ['svg', () => web.image('https://news.example.com/cover.png', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="800" height="400"/>'), 'image/svg+xml')],
    ['junk', () => web.image('https://news.example.com/cover.png', Buffer.from('not an image'))],
    [
      'blocked',
      async () => {
        web.image('https://news.example.com/cover.png', await picture())
        scanner = { scan: async () => 'match' }
      },
    ],
  ]
  for (const [name, setUp] of cases) {
    await setUp()
    await db.delete(linkPreviews)
    await service.request(STORY)
    await service.buildPreview(STORY)
    const row = (await rowOf())!
    assert.equal(row.status, 'ready', name)
    assert.equal(row.title, 'The story', name)
    assert.equal(row.imageId, null, name)
  }
  assert.deepEqual(store.keys(), [], 'nothing was stored')
})

test('a link straight to a picture is a card of that picture, named by its file', async () => {
  const PICTURE = 'https://static.example.com/images/2/27/Thanos%20Infobox.png'
  web.image(PICTURE, await picture())
  await service.request(PICTURE)
  await service.buildPreview(PICTURE)
  const row = (await rowOf(PICTURE))!
  assert.equal(row.status, 'ready')
  assert.deepEqual([row.title, row.description, row.siteName, row.kind], ['Thanos Infobox', null, null, 'image'])
  assert.deepEqual([row.imageWidth, row.imageHeight], [640, 336])
  assert.deepEqual(store.keys(), [`media/links/${row.imageId}/640.webp`])

  // A picture too small to show, or not a picture we redraw, has no card.
  for (const [url, body, type] of [
    ['https://static.example.com/icon.png', await picture(64, 64), 'image/png'],
    ['https://static.example.com/logo.svg', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="800" height="400"/>'), 'image/svg+xml'],
  ] as const) {
    web.image(url, body, type)
    await service.request(url)
    await service.buildPreview(url)
    assert.equal((await rowOf(url))!.status, 'failed', url)
  }
  assert.equal(store.keys().length, 1)
})

test('a link straight to a document is a card naming it, its kind and size, without reading it', async () => {
  const PDF = 'https://google.github.io/comprehensive-rust/comprehensive-rust.pdf'
  web.pages.set(PDF, { type: 'application/pdf', body: Buffer.alloc(1980819) })
  await service.request(PDF)
  await service.buildPreview(PDF)
  const row = (await rowOf(PDF))!
  assert.deepEqual([row.status, row.kind, row.title, row.description, row.imageId], ['ready', 'document', 'Comprehensive rust', 'PDF · 1.9 MB', null])
  assert.deepEqual(web.asked, [PDF], 'asked for once, as a page, and never downloaded as a file')

  // A site that will not answer still gets a card for a file its address names, without a size.
  const REFUSED = 'https://files.example.com/reports/Annual%20Report.PDF?download=1'
  web.pages.set(REFUSED, new FetchRefused('the site answered 403'))
  await service.request(REFUSED)
  await service.buildPreview(REFUSED)
  const refused = (await rowOf(REFUSED))!
  assert.deepEqual([refused.status, refused.kind, refused.title, refused.description], ['ready', 'document', 'Annual Report', 'PDF'])

  // A kind of file with no card of its own has none.
  const SONG = 'https://example.com/song.mp3'
  web.pages.set(SONG, { type: 'audio/mpeg', body: Buffer.alloc(10) })
  await service.request(SONG)
  await service.buildPreview(SONG)
  assert.equal((await rowOf(SONG))!.status, 'failed')
})

test('an address names a document by its ending', () => {
  // Names every object has are not kinds of file.
  for (const name of ['constructor', '__proto__', 'tostring']) assert.equal(documentKind(name), null, name)
  assert.equal(documentKind('application/pdf'), 'PDF')
  assert.equal(documentKindOfAddress('https://a.com/x/report.pdf'), 'PDF')
  assert.equal(documentKindOfAddress('https://a.com/budget.XLSX?v=2#top'), 'Spreadsheet')
  assert.equal(documentKindOfAddress('https://a.com/pdf'), null)
  assert.equal(documentKindOfAddress('https://a.com/page.html'), null)
  assert.equal(documentKindOfAddress('https://a.com/'), null)
})

test('a file is titled by its name, as a person would write it', () => {
  assert.equal(fileNameOf('https://a.com/images/2/27/Thanos_Infobox.png'), 'Thanos Infobox')
  assert.equal(fileNameOf('https://a.com/comprehensive-rust.pdf'), 'Comprehensive rust')
  assert.equal(fileNameOf('https://a.com/My%20Report__final--v2.docx'), 'My Report final v2')
  assert.equal(fileNameOf('https://a.com/No.Starch.Press.The.Rust.Book.pdf'), 'No Starch Press The Rust Book')
  assert.equal(fileNameOf('https://a.com/v1.2%20notes.txt'), 'V1.2 notes')
  assert.equal(fileNameOf('https://www.a.com/'), 'a.com')
})

test('a shop that will not answer is named by its address; Amazon finds a book by its ISBN', async () => {
  // Konga turns us away; its address names the product.
  const KONGA = 'https://www.konga.com/product/amani-32-hd-led-tv-6120373'
  web.pages.set(KONGA, new FetchRefused('the site answered 403'))
  await service.request(KONGA)
  await service.buildPreview(KONGA)
  const konga = (await rowOf(KONGA))!
  assert.deepEqual([konga.status, konga.kind, konga.title, konga.siteName], ['ready', 'product', 'Amani 32 HD LED TV', 'konga.com'])

  // Amazon answers with a page about nothing; the book is found by its ISBN in Open Library.
  const AMAZON = 'https://www.amazon.com/Things-Fall-Apart-Chinua-Achebe/dp/0385474547/ref=sr_1_1'
  web.html(AMAZON, '<head><meta property="og:title" content="Amazon"><meta property="og:description" content="Amazon"></head>')
  web.pages.set('https://openlibrary.org/search.json?isbn=0385474547&fields=title,subtitle,author_name,first_publish_year,cover_i&limit=1', {
    type: 'application/json',
    body: JSON.stringify({ docs: [{ title: 'Things Fall Apart', author_name: ['Chinua Achebe'], first_publish_year: 1958 }] }),
  })
  await service.request(AMAZON)
  await service.buildPreview(AMAZON)
  const book = (await rowOf(AMAZON))!
  assert.deepEqual([book.kind, book.title, book.description, book.highlight], ['book', 'Things Fall Apart', 'Chinua Achebe', '1958'])

  // A book Open Library does not know is named by its address.
  const UNKNOWN = 'https://www.amazon.com/How-Test-Negative-Stupid-Washington/dp/0063428164'
  web.html(UNKNOWN, '<head><meta property="og:title" content="Amazon"></head>')
  await service.request(UNKNOWN)
  await service.buildPreview(UNKNOWN)
  assert.deepEqual([(await rowOf(UNKNOWN))!.kind, (await rowOf(UNKNOWN))!.title], ['book', 'How Test Negative Stupid Washington'])
})

test("a song is drawn as an article is, with its page's own line and its cover large on the right", async () => {
  const SONG = 'https://open.spotify.com/track/1qdrJx1UHVA9kf2yV1OPWa?si=_hCU1A_uS3ueRHmevBN-UA&utm_source=copy-link'
  web.html(SONG, `<head><meta property="og:type" content="music.song"><meta property="og:title" content="Nowhere To Be">
    <meta property="og:description" content="Sia · Reasonable Woman · Song · 2024"><meta property="og:site_name" content="Spotify">
    <meta property="music:duration" content="221"><meta property="og:image" content="https://i.scdn.co/image/cover"></head>`)
  web.image('https://i.scdn.co/image/cover', await picture(640, 640), 'image/jpeg')
  await service.request(SONG)
  await service.buildPreview(SONG)

  const row = (await rowOf(SONG))!
  assert.deepEqual(
    [row.status, row.kind, row.title, row.description, row.highlight, row.siteName, row.imageWidth, row.imageHeight],
    ['ready', 'article', 'Nowhere To Be', 'Sia · Reasonable Woman · Song · 2024', null, 'Spotify', 640, 640],
  )
})

test("a song on YouTube Music is pictured by its video's frame, the plain cover, not the page's advert for the app", async () => {
  const SONG = 'https://music.youtube.com/watch?v=cgbojK035yE&si=eWFFe01sb4aXm0rA&drli=1'
  const ADVERT = 'https://music.youtube.com/image/entityimage?r=Cg0qC2NnYm9qSzAzNXlFEgYIkQsQkQtqAA=='
  // The tags YouTube Music sends a link-preview bot it knows (USER_AGENT).
  const page = `<head><title>Already Falling</title>
    <meta property="og:site_name" content="YouTube Music">
    <meta property="og:title" content="Already Falling">
    <meta property="og:description" content="Davido">
    <meta property="og:image" content="${ADVERT}">
    <meta property="og:type" content="video.other"></head>`
  web.html(SONG, page)
  web.image('https://i.ytimg.com/vi/cgbojK035yE/maxresdefault.jpg', await picture(1280, 720), 'image/jpeg')
  web.image(ADVERT, await picture(410, 512), 'image/jpeg')
  await service.request(SONG)
  await service.buildPreview(SONG)

  const row = (await rowOf(SONG))!
  assert.deepEqual(
    [row.status, row.kind, row.title, row.description, row.highlight, row.siteName],
    ['ready', 'article', 'Already Falling', 'Davido', null, 'YouTube Music'],
  )
  assert.deepEqual([row.imageWidth, row.imageHeight], [640, 360], 'the frame')
  assert.ok(!web.asked.includes(ADVERT), 'the advert was not fetched')

  // A video with no full-size frame is pictured by the page's own picture.
  const OTHER = 'https://music.youtube.com/watch?v=lP-FU1vsJHI'
  web.html(OTHER, page)
  await service.request(OTHER)
  await service.buildPreview(OTHER)
  assert.deepEqual([(await rowOf(OTHER))!.imageWidth, (await rowOf(OTHER))!.imageHeight], [410, 512])
})

test("only a song on YouTube Music has its video's frame tried", () => {
  assert.equal(youTubeMusicCover('https://music.youtube.com/watch?v=cgbojK035yE&si=x'), 'https://i.ytimg.com/vi/cgbojK035yE/maxresdefault.jpg')
  for (const url of [
    'https://www.youtube.com/watch?v=cgbojK035yE',
    'https://music.youtube.com/playlist?list=OLAK5uy_k',
    'https://music.youtube.com/watch?v=../../x',
    'https://music.youtube.com/watch',
    'https://open.spotify.com/track/1qdrJx1UHVA9kf2yV1OPWa',
  ]) {
    assert.equal(youTubeMusicCover(url), null, url)
  }
})

test('YouTube turning our reader away gives no card, where a real watch page gives one', async () => {
  // What production's reader was sent under its old name: a title and nothing else.
  const SONG = 'https://music.youtube.com/watch?v=lP-FU1vsJHI'
  web.html(SONG, '<head><title>Your browser is deprecated. Please upgrade.</title></head>')
  await service.request(SONG)
  await service.buildPreview(SONG)
  assert.equal((await rowOf(SONG))!.status, 'failed')

  const WATCH = 'https://www.youtube.com/watch?v=bpD-JVy2zV4'
  web.html(WATCH, `<head><meta property="og:title" content="Drake - Hotline Bling"><meta property="og:type" content="video.other">
    <meta itemprop="duration" content="PT4M55S"><span itemprop="author"><link itemprop="name" content="DrakeVEVO"></span></head>`)
  await service.request(WATCH)
  await service.buildPreview(WATCH)
  const watch = (await rowOf(WATCH))!
  assert.deepEqual([watch.status, watch.kind, watch.title, watch.description], ['ready', 'video', 'Drake - Hotline Bling', 'DrakeVEVO · 4:55'])

  // A YouTube page that is not a video keeps its card.
  const CHANNEL = 'https://www.youtube.com/@DrakeVEVO'
  web.html(CHANNEL, '<head><meta property="og:title" content="DrakeVEVO"><meta property="og:type" content="profile"></head>')
  await service.request(CHANNEL)
  await service.buildPreview(CHANNEL)
  assert.equal((await rowOf(CHANNEL))!.status, 'ready')
})

test('only a YouTube video, short or live stream must say it is a video', () => {
  for (const url of [
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    'https://m.youtube.com/watch?v=dQw4w9WgXcQ&t=42',
    'https://music.youtube.com/watch?v=cgbojK035yE&si=x&drli=1',
    'https://youtube.com/shorts/dQw4w9WgXcQ',
    'https://www.youtube.com/live/dQw4w9WgXcQ',
    'https://youtu.be/dQw4w9WgXcQ?si=abc',
  ]) {
    assert.ok(isYouTubeVideo(url), url)
  }
  for (const url of [
    'https://www.youtube.com/',
    'https://www.youtube.com/@DrakeVEVO',
    'https://www.youtube.com/watch',
    'https://www.youtube.com/playlist?list=PLFgquLnL59alCl_2TQvOiD5Vgm1hCaGSI',
    'https://www.youtube.com/embed/dQw4w9WgXcQ',
    'https://youtu.be/',
    'https://notyoutube.com/watch?v=dQw4w9WgXcQ',
    'https://youtube.com.example.com/watch?v=dQw4w9WgXcQ',
  ]) {
    assert.ok(!isYouTubeVideo(url), url)
  }
})

test('an address names a product only where a shop puts one', () => {
  assert.equal(guessFromAddress('https://shop.example.com/products/ankara-maxi-dress-red')?.title, 'Ankara Maxi Dress Red')
  assert.equal(guessFromAddress('https://www.amazon.co.uk/Echo-Dot-5th-generation/dp/B09B8V1LZ3')?.kind, 'product')
  assert.equal(guessFromAddress('https://news.example.com/2026/12/a-story'), null)
  assert.equal(guessFromAddress('https://shop.example.com/product/12345678'), null)
})

test('file sizes read as people say them', () => {
  assert.deepEqual([fileSize(900), fileSize(820_000), fileSize(1_980_819), fileSize(5 * 1024 ** 2), fileSize(3.2 * 1024 ** 3)], ['900 bytes', '801 KB', '1.9 MB', '5 MB', '3.2 GB'])
})

test('a page that cannot be read, or has nothing to show, leaves no card, and is retried after an hour', async () => {
  for (const setUp of [
    () => {}, // no such site
    () => web.pages.set(STORY, new FetchRefused('private address')),
    () => web.html(STORY, '<html><body>just text</body></html>'),
  ]) {
    setUp()
    await db.delete(linkPreviews)
    jobs.queued.length = 0
    await service.request(STORY)
    await service.buildPreview(STORY)
    assert.equal((await rowOf())!.status, 'failed')

    await service.request(STORY)
    assert.deepEqual(jobs.queued, [STORY], 'not asked for again straight away')
    await age(STORY, 'fetched_at', '2 hours')
    await service.request(STORY)
    assert.deepEqual(jobs.queued, [STORY, STORY], 'asked for again after an hour')
    assert.equal((await rowOf())!.status, 'pending')
  }
})

test('a good preview is looked at again after a week, and keeps showing meanwhile', async () => {
  web.html(STORY, story())
  web.image('https://news.example.com/cover.png', await picture())
  await service.request(STORY)
  await service.buildPreview(STORY)
  const first = (await rowOf())!

  await age(STORY, 'fetched_at', '2 days')
  await service.request(STORY)
  assert.equal(jobs.queued.length, 1, 'still fresh')

  await age(STORY, 'fetched_at', '8 days')
  await service.request(STORY)
  assert.equal(jobs.queued.length, 2)
  assert.equal((await rowOf())!.status, 'ready', 'the old card stays up while it is refreshed')

  // The refresh finds a new picture: the old one is deleted, the new one kept.
  web.image('https://news.example.com/cover.png', await picture(900, 900))
  await service.buildPreview(STORY)
  const second = (await rowOf())!
  assert.notEqual(second.imageId, first.imageId)
  assert.deepEqual(store.keys(), [`media/links/${second.imageId}/640.webp`])

  // A refresh that fails keeps what was there.
  await age(STORY, 'fetched_at', '8 days')
  web.pages.delete(STORY)
  await service.request(STORY)
  await service.buildPreview(STORY)
  const third = (await rowOf())!
  assert.equal(third.status, 'ready')
  assert.equal(third.title, 'The story')
  assert.equal(third.imageId, second.imageId)
})

test('a refresh the site does not answer keeps the card, rather than one guessed from the address', async () => {
  const SHOP = 'https://shop.example.com/products/ankara-maxi-dress-red'
  web.html(SHOP, `<head>${'<meta property="og:type" content="product">'}<meta property="og:title" content="Ankara maxi dress"><meta property="og:image" content="https://shop.example.com/dress.png"><meta property="product:price:amount" content="45000"><meta property="product:price:currency" content="NGN"></head>`)
  web.image('https://shop.example.com/dress.png', await picture())
  await service.request(SHOP)
  await service.buildPreview(SHOP)
  const first = (await rowOf(SHOP))!
  assert.deepEqual([first.kind, first.title, first.highlight], ['product', 'Ankara maxi dress', '₦45,000'])

  // A week on, the shop times out: the card with its photo and price stays.
  await age(SHOP, 'fetched_at', '8 days')
  web.pages.set(SHOP, new FetchRefused('timed out'))
  await service.request(SHOP)
  await service.buildPreview(SHOP)
  const after = (await rowOf(SHOP))!
  assert.deepEqual([after.status, after.title, after.highlight, after.imageId], ['ready', 'Ankara maxi dress', '₦45,000', first.imageId])
  assert.deepEqual(store.keys(), [`media/links/${first.imageId}/640.webp`])
})

test('a request that was queued and never finished is made again after ten minutes', async () => {
  await service.request(STORY)
  await age(STORY, 'requested_at', '5 minutes')
  await service.request(STORY)
  assert.equal(jobs.queued.length, 1)
  await age(STORY, 'requested_at', '11 minutes')
  await service.request(STORY)
  assert.equal(jobs.queued.length, 2)
})

test('previews nobody links to or asked for in a week are swept, with their pictures', async () => {
  web.html(STORY, story())
  web.image('https://news.example.com/cover.png', await picture())
  const other = 'https://other.example.org/page'
  web.html(other, story())
  for (const url of [STORY, other]) {
    await service.request(url)
    await service.buildPreview(url)
    await age(url, 'requested_at', '8 days')
  }
  await posts.create(ada, `read ${other}`)

  await service.sweep()
  assert.equal(await rowOf(STORY), undefined)
  assert.ok(await rowOf(other), 'a post still links to it')
  assert.equal(store.keys().length, 1)
})

test('a post being written asks for its card, waits while the page is read, and then shows it', async () => {
  assert.deepEqual(await service.draft(STORY), { preview: null, pending: true })
  assert.deepEqual(jobs.queued, [STORY])

  web.html(STORY, story())
  await service.buildPreview(STORY)
  assert.deepEqual(await service.draft(STORY), {
    preview: { url: STORY, title: 'The story', description: 'What happened & why.', siteName: 'Example News', kind: 'article', highlight: null, image: null },
    pending: false,
  })
  assert.deepEqual(jobs.queued, [STORY], 'a fresh card is not read again')

  // A page that cannot be read is not waited on.
  const gone = 'https://gone.example.com/'
  await service.draft(gone)
  await service.buildPreview(gone)
  assert.deepEqual(await service.draft(gone), { preview: null, pending: false })
})

test('a post with a web address shows it as a link, and its card once the page has been read', async () => {
  const { id, linkUrl } = await posts.create(ada, `big news ${STORY}#top, read it`)
  assert.equal(linkUrl, STORY)

  const before = (await posts.feed(null, 10)).posts[0]!
  assert.deepEqual(before.links, [{ start: 9, length: STORY.length + 4, url: `${STORY}#top` }])
  assert.equal(before.linkPreview, null, 'no card until the page has been read')

  web.html(STORY, story())
  web.image('https://news.example.com/cover.png', await picture())
  await service.request(linkUrl!)
  await service.buildPreview(linkUrl!)

  const after = (await posts.feed(null, 10)).posts[0]!
  const row = (await rowOf())!
  assert.deepEqual(after.linkPreview, {
    url: STORY,
    title: 'The story',
    description: 'What happened & why.',
    siteName: 'Example News',
    kind: 'article',
    highlight: null,
    image: { src: `/media/links/${row.imageId}`, width: 640, height: 336 },
  })

  // Replies carry them too, and a post that is gone shows neither.
  const reply = await posts.create(bayo, `same: ${STORY}`, { replyTo: id })
  await service.buildPreview(reply.linkUrl!)
  const [shown] = (await posts.replies(null, id, 10))!.replies
  assert.ok(shown && !shown.unavailable)
  assert.equal(shown.linkPreview?.title, 'The story')
  assert.equal(shown.links.length, 1)

  // A post that has been deleted shows neither a link nor a card.
  await posts.remove(bayo, reply.id)
  assert.equal(await posts.post(null, reply.id), null)
})

test('a link behind words is the words, opens its address, and gets the card', async () => {
  const text = 'Read this article, then https://bbc.com/x'
  const { id, linkUrl } = await posts.create(ada, text, { textLinks: [{ start: 5, length: 12, url: `${STORY}#top` }] })
  assert.equal(linkUrl, STORY, 'the first link, behind words, gets the card')

  const [shown] = (await posts.feed(null, 10)).posts
  assert.ok(shown && !shown.unavailable && shown.id === id)
  assert.deepEqual(shown.links, [
    { start: 5, length: 12, url: `${STORY}#top`, words: true },
    { start: 24, length: 17, url: 'https://bbc.com/x' },
  ])
  // Replies carry theirs too.
  await posts.create(bayo, 'see my notes', { replyTo: id, textLinks: [{ start: 4, length: 8, url: 'https://notes.example.com/' }] })
  const [answer] = (await posts.replies(null, id, 10))!.replies
  assert.ok(answer && !answer.unavailable)
  assert.deepEqual(answer.links, [{ start: 4, length: 8, url: 'https://notes.example.com/', words: true }])

  // Words that are not in the text, that read as a site, or that take in a mention or a
  // hashtag (each a link of its own) are refused, and nothing is posted.
  await assert.rejects(posts.create(ada, 'short', { textLinks: [{ start: 2, length: 10, url: STORY }] }), TextLinksError)
  await assert.rejects(posts.create(ada, 'go to paypal.com', { textLinks: [{ start: 6, length: 10, url: STORY }] }), TextLinksError)
  await assert.rejects(posts.create(ada, 'thanks @bayo_writes for this', { textLinks: [{ start: 8, length: 20, url: STORY }] }), TextLinksError)
  await assert.rejects(posts.create(ada, 'read #EndSARS stories', { textLinks: [{ start: 5, length: 16, url: STORY }] }), TextLinksError)
  assert.equal((await posts.feed(null, 10)).posts.filter((p) => !p.unavailable && p.authorId === ada).length, 1)
})

test('a post without an address has none, and an @handle inside one is not a mention', async () => {
  const plain = await posts.create(ada, 'no address here')
  assert.equal(plain.linkUrl, null)

  const { id } = await posts.create(ada, 'profile https://example.com/people?u=@bayo and @bayo')
  const found = await db.select().from(postMentions).where(eq(postMentions.postId, id))
  assert.equal(found.length, 1, 'only the @bayo outside the address')
  assert.equal(found[0]!.start, 'profile https://example.com/people?u=@bayo and '.length)
})

const TWEET = 'https://x.com/SpaceX/status/1845442658397049011?s=46'
const ASKED = xEmbedAddress('1845442658397049011')
const says = (words: string) =>
  web.pages.set(ASKED, {
    type: 'application/json',
    body: JSON.stringify({
      url: 'https://x.com/SpaceX/status/1845442658397049011',
      author_name: 'SpaceX',
      author_url: 'https://x.com/SpaceX',
      html: `<blockquote class="twitter-tweet"><p lang="en" dir="ltr">${words}</p>&mdash; SpaceX (@SpaceX) <a href="https://x.com/SpaceX/status/1845442658397049011">October 13, 2024</a></blockquote>`,
    }),
  })
/** A member's post linking to TWEET, its card made. */
const shareTweet = async (words = 'Caught it!<br>First try. <a href="https://t.co/6R5">pic.twitter.com/6R5</a>') => {
  says(words)
  const { id } = await posts.create(ada, `see ${TWEET}`)
  await service.request(TWEET)
  await service.buildPreview(TWEET)
  jobs.queued.length = 0
  return id
}
/** The hourly check, once the card is `days` old, and the jobs it queues. */
const checkAfter = async (days: number) => {
  await age(TWEET, 'fetched_at', `${days} days`)
  await age(TWEET, 'requested_at', `${days} days`)
  jobs.queued.length = 0
  await service.checkXPosts()
  for (const url of jobs.queued) await service.buildPreview(url)
  return jobs.queued.length
}
const wordsLeft = async () => {
  const row = (await rowOf(TWEET))!
  return [row.title, row.description, row.highlight, row.siteName, row.postedAt].filter((v) => v !== null).length
}

test('a post on X is a card of its author, words and time, and never of its page', async () => {
  const id = await shareTweet()
  assert.deepEqual(web.asked, [ASKED], 'the page itself is not read')
  const card = {
    url: TWEET,
    title: 'SpaceX',
    description: 'Caught it!\nFirst try.',
    siteName: 'X',
    kind: 'post',
    highlight: '@SpaceX',
    image: null,
    postedAt: '2024-10-13T12:33:11.085Z',
    hasMedia: true,
  }
  assert.deepEqual((await service.draft(TWEET)).preview, card, 'in the post box')
  assert.deepEqual((await posts.post(null, id))!.linkPreview, card, 'on the post')
})

test("a card for anything else says nothing about a post's time or pictures", async () => {
  web.html(STORY, story())
  await service.request(STORY)
  await service.buildPreview(STORY)
  assert.deepEqual(Object.keys((await service.draft(STORY)).preview!).sort(), ['description', 'highlight', 'image', 'kind', 'siteName', 'title', 'url'])
})

test('a post on X is checked once a day while a post links to it, and follows what it says', async () => {
  await shareTweet()
  await service.checkXPosts()
  assert.deepEqual(jobs.queued, [], 'checked within the day')
  says('Caught it, edited')
  assert.equal(await checkAfter(2), 1)
  assert.equal((await rowOf(TWEET))!.description, 'Caught it, edited')

  // Queued once, not again by the next hour's run while the job waits.
  await age(TWEET, 'fetched_at', '2 days')
  await age(TWEET, 'requested_at', '2 days')
  jobs.queued.length = 0
  await service.checkXPosts()
  await service.checkXPosts()
  assert.deepEqual(jobs.queued, [TWEET])

  await db.execute(sql`update posts set link_url = null`)
  assert.equal(await checkAfter(2), 0, 'nobody links to it')
})

test('a post deleted on X loses its card and its words, and is not asked for again', async () => {
  for (const status of [404, 410]) {
    await db.delete(linkPreviews)
    const id = await shareTweet()
    web.pages.set(ASKED, new SiteAnswered(status))
    await checkAfter(2)
    assert.equal((await rowOf(TWEET))!.status, 'failed')
    assert.equal(await wordsLeft(), 0)
    const post = (await posts.post(null, id))!
    assert.equal(post.linkPreview, null)
    assert.equal(post.links[0]!.url, TWEET, 'the link itself stays')
    assert.equal(await checkAfter(2), 0)
  }
  // Someone links to it again, and it is there after all.
  says('back')
  await service.request(TWEET)
  await service.buildPreview(TWEET)
  assert.equal((await rowOf(TWEET))!.description, 'back')
})

test('a post made private, or X turning us away, loses its card at once but is asked for again', async () => {
  for (const status of [401, 403]) {
    await db.delete(linkPreviews)
    await shareTweet()
    web.pages.set(ASKED, new SiteAnswered(status))
    await checkAfter(2)
    assert.equal(await wordsLeft(), 0)
    says('public again')
    assert.equal(await checkAfter(2), 1)
    assert.equal((await rowOf(TWEET))!.description, 'public again')
  }
})

test('while X does not answer the card stays, up to a week', async () => {
  await shareTweet('hello')
  for (const trouble of [new FetchRefused('timed out'), new SiteAnswered(503), new SiteAnswered(429)]) {
    web.pages.set(ASKED, trouble)
    assert.equal(await checkAfter(2), 1)
    assert.equal((await rowOf(TWEET))!.description, 'hello')
  }
  // It is tried again a few hours later, not every hour.
  jobs.queued.length = 0
  await service.checkXPosts()
  assert.deepEqual(jobs.queued, [])
  await age(TWEET, 'requested_at', '4 hours')
  await service.checkXPosts()
  assert.deepEqual(jobs.queued, [TWEET])

  await checkAfter(8)
  assert.equal(await wordsLeft(), 0)
  assert.equal((await rowOf(TWEET))!.status, 'failed')
  says('hello again')
  assert.equal(await checkAfter(2), 1, 'and it comes back when X answers')
  assert.equal((await rowOf(TWEET))!.status, 'ready')
})

test('with xPostCards off X is not asked, its words go from every card, and switching it on brings them back', async () => {
  const id = await shareTweet('hello')
  xPostCards = false
  await service.checkXPosts()
  assert.equal(await wordsLeft(), 0)
  assert.equal((await posts.post(null, id))!.linkPreview, null)

  // A link shared meanwhile: X's page says only "X", which is no card.
  const other = 'https://x.com/ada/status/1845442658397049012'
  web.html(other, '<html><head><title>X</title></head></html>')
  await posts.create(bayo, other)
  web.asked.length = 0
  await service.request(other)
  await service.buildPreview(other)
  assert.deepEqual(web.asked, [other])
  assert.equal((await rowOf(other))!.status, 'failed')

  xPostCards = true
  await age(other, 'fetched_at', '2 days')
  await age(other, 'requested_at', '2 days')
  assert.equal(await checkAfter(2), 2, 'both are asked for')
  assert.equal((await rowOf(TWEET))!.description, 'hello')
})

test('an empty "X" card made before X posts had cards becomes a real one', async () => {
  says('hello')
  await posts.create(ada, TWEET)
  await db.insert(linkPreviews).values({ url: TWEET, status: 'ready', title: 'X', siteName: 'x.com', fetchedAt: new Date() })
  assert.equal(await checkAfter(1.1), 1)
  const row = (await rowOf(TWEET))!
  assert.deepEqual([row.kind, row.title, row.description], ['post', 'SpaceX', 'hello'])
})
