import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { KLIPY_LOOKUP_BATCH, klipy, klipyUntagged, klipyUrl } from '../lib/gif/klipy.ts'

// KLIPY's API as its docs show it (docs.klipy.com, GIF Trending, Search and Items): the key in
// the path, page and per_page, and each item's files by size (hd, md, sm, xs) and format.

const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
})

/** Answers every request with `answer(url)`, and records what was asked. */
function answering(answer) {
  const asked = []
  globalThis.fetch = async (url, init) => {
    asked.push({ url: String(url), init })
    const body = answer(String(url))
    if (body instanceof Response) return body
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  return asked
}

const STATIC = 'https://static.klipy.com/ii/935d7ab9d8c6202580a668421940ec81/14/af'
const files = (slug) => ({
  hd: { webp: { url: `${STATIC}/${slug}-hd.webp` }, jpg: { url: `${STATIC}/${slug}-hd.jpg` } },
  md: { gif: { url: `${STATIC}/${slug}-md.gif` }, webp: { url: `${STATIC}/${slug}-md.webp` }, jpg: { url: `${STATIC}/${slug}-md.jpg` } },
  sm: { webp: { url: `${STATIC}/${slug}-sm.webp` }, jpg: { url: `${STATIC}/${slug}-sm.jpg` } },
  xs: { webp: { url: `${STATIC}/${slug}-xs.webp` }, jpg: { url: `${STATIC}/${slug}-xs.jpg` } },
})
const item = (slug, extra = {}) => ({ id: 8041071659142944, slug, title: `Title of ${slug}`, type: 'gif', file: files(slug), tags: [], ...extra })
const page = (data, hasNext = false) => ({ result: true, data: { data, current_page: 1, per_page: data.length, has_next: hasNext } })

test('trending asks KLIPY from the browser with the key in the path, the strictest filter, and no member id', async () => {
  const asked = answering(() => page([item('hello-hi-662')], true))
  const search = await klipy.search('key/with?odd')
  const result = await search({ term: '', offset: 0, limit: 12, retry: 0 })
  const url = new URL(asked[0].url)
  assert.equal(url.origin + url.pathname, 'https://api.klipy.com/api/v1/key%2Fwith%3Fodd/gifs/trending')
  assert.deepEqual(Object.fromEntries(url.searchParams), { page: '1', per_page: '12', content_filter: 'high' })
  assert.equal(asked[0].init.credentials, 'omit')
  assert.deepEqual(result, {
    found: [
      {
        id: 'hello-hi-662',
        title: 'Title of hello-hi-662',
        src: `${STATIC}/hello-hi-662-sm.webp`,
        still: `${STATIC}/hello-hi-662-sm.jpg`,
        media: { animatedUrl: `${STATIC}/hello-hi-662-md.webp`, stillUrl: `${STATIC}/hello-hi-662-md.jpg` },
      },
    ],
    next: 12,
  })
})

test('a search names its words, and later pages go by page number', async () => {
  const asked = answering(() => page([item('cat-1')]))
  const search = await klipy.search('k1')
  const result = await search({ term: 'happy cat', offset: 24, limit: 12, retry: 1 })
  const url = new URL(asked[0].url)
  assert.equal(url.pathname, '/api/v1/k1/gifs/search')
  assert.deepEqual(Object.fromEntries(url.searchParams), { page: '3', per_page: '12', content_filter: 'high', q: 'happy cat' })
  assert.equal(result.next, null, 'no has_next, no More')
})

test('results keep the order and number KLIPY gave; only what is not a GIF with addresses is left out', async () => {
  answering(() =>
    page([
      item('b-2'),
      { type: 'ad', content: '<div>an ad</div>' },
      item('a-1'),
      item('no-files', { file: {} }),
      item('no-still', { file: { md: { webp: { url: `${STATIC}/x.webp` } } } }),
      null,
      item('c-3', { title: '  ' }),
    ]),
  )
  const { found } = await (await klipy.search('k1'))({ term: '', offset: 0, limit: 12, retry: 0 })
  assert.deepEqual(
    found.map((hit) => [hit.id, hit.title]),
    [
      ['b-2', 'Title of b-2'],
      ['a-1', 'Title of a-1'],
      ['c-3', 'GIF'],
    ],
  )
})

test('a size or format missing falls back in order: webp, then gif; md, then hd', async () => {
  const md = { gif: { url: `${STATIC}/m.gif` }, jpg: { url: `${STATIC}/m.jpg` } }
  answering(() => page([item('fallback', { file: { md, sm: files('s').sm } })]))
  const { found } = await (await klipy.search('k1'))({ term: '', offset: 0, limit: 12, retry: 0 })
  assert.deepEqual(found[0].media, { animatedUrl: `${STATIC}/m.gif`, stillUrl: `${STATIC}/m.jpg` })
})

test('an address that is not https on KLIPY is never used', () => {
  assert.equal(klipyUrl(`${STATIC}/a.webp`), `${STATIC}/a.webp`)
  assert.equal(klipyUrl('https://static2.klipy.com/a.webp?t=1'), 'https://static2.klipy.com/a.webp?t=1', 'used exactly as given, query and all')
  for (const bad of ['http://static.klipy.com/a.webp', 'https://evil.example/a.webp', 'https://klipy.com.evil.example/a.webp', 'https://evilklipy.com/a.webp', 'javascript:alert(1)', 'data:image/gif;base64,R0lG', '/relative.webp', 42, null, undefined]) {
    assert.equal(klipyUrl(bad), null, String(bad))
  }
})

test('a failed or odd answer is an error, so the picker says so and offers Try again', async () => {
  for (const answer of [new Response('down', { status: 503 }), { result: false }, { result: true, data: {} }, { result: true, data: { data: 'x' } }]) {
    answering(() => answer)
    const search = await klipy.search('k1')
    await assert.rejects(search({ term: '', offset: 0, limit: 12, retry: 0 }), JSON.stringify(answer))
  }
})

test('posted GIFs are looked up by slug, in batches, and one KLIPY no longer serves is missing', async () => {
  const slugs = Array.from({ length: KLIPY_LOOKUP_BATCH + 2 }, (_, i) => `gif-${i}`)
  const asked = answering((url) => {
    const wanted = new URL(url).searchParams.get('slugs').split(',')
    // KLIPY removed gif-3, and answers one slug nobody asked for.
    return page([...wanted.filter((slug) => slug !== 'gif-3').map((slug) => item(slug)), item('not-asked')])
  })
  const lookup = await klipy.lookup('k1')
  const found = await lookup([...slugs, 'gif-0', '../x', 'a,b'])
  assert.deepEqual(
    asked.map((a) => a.url.replace('https://api.klipy.com/api/v1/k1/gifs/items?slugs=', '').split(',').length),
    [KLIPY_LOOKUP_BATCH, 2],
  )
  assert.ok(asked[0].url.includes(`slugs=${slugs.slice(0, KLIPY_LOOKUP_BATCH).join(',')}`), 'commas as they are')
  assert.equal(found.size, slugs.length - 1)
  assert.equal(found.has('gif-3'), false)
  assert.equal(found.has('not-asked'), false)
  assert.deepEqual(found.get('gif-0'), { animatedUrl: `${STATIC}/gif-0-md.webp`, stillUrl: `${STATIC}/gif-0-md.jpg` })
})

test("a slug from a search keeps its search's tag, and is matched to KLIPY's untagged answer", async () => {
  // As seen from KLIPY on 29 November 2026: search slugs end in a tag for the search, trending
  // slugs have none, and the Items API takes either but answers with the slug untagged.
  assert.equal(klipyUntagged('bubu-dancing-dance--k5qYOIzM7'), 'bubu-dancing-dance')
  assert.equal(klipyUntagged('nigeria-international-passport--k0Gtf9uxb'), 'nigeria-international-passport')
  assert.equal(klipyUntagged('happy-sunday-ravavaramabraka'), 'happy-sunday-ravavaramabraka')
  assert.equal(klipyUntagged('--x'), '--x')
  const asked = answering((url) => {
    const wanted = new URL(url).searchParams.get('slugs').split(',')
    return page(wanted.filter((slug) => !slug.startsWith('gone')).map((slug) => item(klipyUntagged(slug))))
  })
  const found = await (await klipy.lookup('k1'))(['bubu-dancing-dance--k5qYOIzM7', 'happy-sunday-ravavaramabraka', 'gone-1--k5qYOIzM7'])
  assert.ok(asked[0].url.endsWith('slugs=bubu-dancing-dance--k5qYOIzM7,happy-sunday-ravavaramabraka,gone-1--k5qYOIzM7'), 'asked with the tag as KLIPY gave it')
  assert.deepEqual([...found.keys()], ['bubu-dancing-dance--k5qYOIzM7', 'happy-sunday-ravavaramabraka'])
  assert.deepEqual(found.get('bubu-dancing-dance--k5qYOIzM7'), { animatedUrl: `${STATIC}/bubu-dancing-dance-md.webp`, stillUrl: `${STATIC}/bubu-dancing-dance-md.jpg` })
})

test('a lookup with nothing well formed to ask asks no one', async () => {
  const asked = answering(() => page([]))
  const found = await (await klipy.lookup('k1'))(['../x', ''])
  assert.equal(found.size, 0)
  assert.equal(asked.length, 0)
})
