import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { giphy } from '../lib/gif/giphy.ts'
import { klipy } from '../lib/gif/klipy.ts'
import { GIF_PROVIDERS, gifMedia, gifProvider, gifShow } from '../lib/gif/providers.ts'
import { composerGif, GIF_KEY_SETTINGS, gifSearchOf, gifSettingsFrom, lookupKeyOf } from '../lib/gif/settings.ts'

const ID = 'xT9IgzoKnwFNmISR8I'
const HOSTILE_IDS = ['', '..', '../x', 'a/b', 'a//b', '//evil.example/x', 'a.webp', 'a b', 'a?x=1', 'a#b', '%2e%2e', 'a\\b', 'é', 'a'.repeat(33), 'a\nb']

/** A stand-in provider, only for tests: proves a second one goes through the same lookups. */
const testgif = {
  id: 'testgif',
  label: 'TestGIF',
  idPattern: /^tg-[0-9]{1,6}$/,
  searchPlaceholder: 'Search TestGIF',
  attribution: 'Powered by TestGIF',
  credit: 'GIF via TestGIF',
  media: (id) => (/^tg-[0-9]{1,6}$/.test(id) ? { animatedUrl: `https://media.testgif.example/${id}.webp`, stillUrl: `https://media.testgif.example/${id}_s.webp` } : null),
  search: async () => async () => ({ found: [], next: null }),
}
const both = { ...GIF_PROVIDERS, testgif }

test("GIPHY's media is built from the id on its documented media host", () => {
  assert.deepEqual(gifMedia({ provider: 'giphy', id: ID }), {
    provider: giphy,
    animatedUrl: `https://media1.giphy.com/media/${ID}/giphy.webp`,
    stillUrl: `https://media1.giphy.com/media/${ID}/giphy_s.gif`,
  })
})

test('a GIPHY id that could change the URL builds none', () => {
  for (const id of HOSTILE_IDS) assert.equal(gifMedia({ provider: 'giphy', id }), null, JSON.stringify(id))
  assert.ok(gifMedia({ provider: 'giphy', id: 'a'.repeat(32) }))
})

test('a provider this app does not know builds no URL: the post shows "GIF unavailable"', () => {
  for (const provider of ['testgif', 'tenor', 'GIPHY', 'KLIPY', '', '../giphy', 'constructor', '__proto__', 'toString', 'hasOwnProperty']) {
    assert.equal(gifProvider(provider), null, provider)
    assert.equal(gifMedia({ provider, id: ID }), null, provider)
    assert.equal(gifShow({ provider, id: ID }), null, provider)
  }
})

test("KLIPY's media is never built from the id: the reader's browser asks KLIPY for it", () => {
  assert.deepEqual(gifShow({ provider: 'klipy', id: 'hello-hi-662' }), { provider: klipy, media: null })
  assert.equal(gifMedia({ provider: 'klipy', id: 'hello-hi-662' }), null)
  assert.equal(klipy.media, undefined)
})

test('a KLIPY id that could change the lookup is not asked for: the post shows "GIF unavailable"', () => {
  for (const id of ['', '..', '../x', 'a/b', 'a,b', 'a b', 'a?x=1', 'a#b', '%2e%2e', 'a.webp', 'é', 'a'.repeat(201), 'a\nb']) {
    assert.equal(gifShow({ provider: 'klipy', id }), null, JSON.stringify(id))
  }
  assert.ok(gifShow({ provider: 'klipy', id: 'a'.repeat(200) }))
  // The longest slug seen from KLIPY's search, 85 characters with its search tag.
  assert.ok(gifShow({ provider: 'klipy', id: 'flowers-buenos-dias-buen-dia-cmp-cmpbycosart-have-a-great-day-good-morning--k8DgfJia5' }))
})

test('every provider gives its media one way: built from the id, or asked for', () => {
  for (const [name, provider] of Object.entries(GIF_PROVIDERS)) {
    assert.equal(typeof provider.media === 'function', typeof provider.lookup !== 'function', name)
  }
})

test("the server's environment decides the GIF settings browsers get: the search, and keys only for lookups", () => {
  assert.deepEqual(gifSettingsFrom({ GIPHY_API_KEY: ' g1 ', KLIPY_API_KEY: ' k1 ' }), { search: { provider: 'giphy', apiKey: 'g1' }, lookup: { klipy: 'k1' } })
  // Searching KLIPY: GIPHY's key is not handed out, since nothing in the browser needs it.
  assert.deepEqual(gifSettingsFrom({ GIF_SEARCH_PROVIDER: 'klipy', GIPHY_API_KEY: 'g1', KLIPY_API_KEY: 'k1' }), { search: { provider: 'klipy', apiKey: 'k1' }, lookup: { klipy: 'k1' } })
  assert.deepEqual(gifSettingsFrom({ GIF_SEARCH_PROVIDER: 'klipy', GIPHY_API_KEY: 'g1' }), { search: null, lookup: {} })
  assert.deepEqual(gifSettingsFrom({ GIF_SEARCH_PROVIDER: 'tenor', GIPHY_API_KEY: 'g1', KLIPY_API_KEY: 'k1' }), { search: null, lookup: { klipy: 'k1' } })
  for (const key of [undefined, '', '  ']) assert.deepEqual(gifSettingsFrom({ KLIPY_API_KEY: key }), { search: null, lookup: {} }, JSON.stringify(key))
  // Old build-time names are not read.
  assert.deepEqual(gifSettingsFrom({ NEXT_PUBLIC_GIPHY_API_KEY: 'g1', NEXT_PUBLIC_KLIPY_API_KEY: 'k1' }), { search: null, lookup: {} })
  assert.deepEqual(Object.keys(GIF_KEY_SETTINGS).sort(), Object.keys(GIF_PROVIDERS).sort(), 'every provider has a key setting')
})

test('the browser turns the settings into a search and lookup keys, and nothing before they arrive', () => {
  const settings = gifSettingsFrom({ GIF_SEARCH_PROVIDER: 'klipy', KLIPY_API_KEY: 'k1' })
  assert.deepEqual(gifSearchOf(settings), { provider: klipy, apiKey: 'k1' })
  assert.equal(gifSearchOf(null), null)
  assert.equal(gifSearchOf({ search: { provider: 'constructor', apiKey: 'x' }, lookup: {} }), null)
  assert.equal(lookupKeyOf(settings, 'klipy'), 'k1')
  for (const name of ['giphy', 'constructor', '__proto__']) assert.equal(lookupKeyOf(settings, name), null, name)
})

test('a second provider renders through the same lookup, by its own tag and id rule', () => {
  assert.deepEqual(gifMedia({ provider: 'testgif', id: 'tg-42' }, both), {
    provider: testgif,
    animatedUrl: 'https://media.testgif.example/tg-42.webp',
    stillUrl: 'https://media.testgif.example/tg-42_s.webp',
  })
  assert.equal(gifMedia({ provider: 'testgif', id: ID }, both), null)
  assert.equal(gifMedia({ provider: 'giphy', id: 'tg-42' }, both), null)
  assert.ok(gifMedia({ provider: 'giphy', id: ID }, both))
})

test("each provider's id rule is the one the API checks", async () => {
  const api = await readFile(new URL('../../api/src/gifs/registry.ts', import.meta.url), 'utf8')
  for (const [name, provider] of Object.entries(GIF_PROVIDERS)) {
    assert.ok(api.includes(`${name}: { label: '${provider.label}', id: ${provider.idPattern},`), `apps/api/src/gifs/registry.ts has a different ${name} id rule`)
  }
})

test('the composer offers GIPHY when no provider is named, and only with its key', () => {
  for (const provider of [undefined, '', '  ']) {
    assert.deepEqual(composerGif({ provider, keys: { giphy: ' abc123 ' } }), { provider: giphy, apiKey: 'abc123' }, JSON.stringify(provider))
  }
  for (const key of [undefined, '', '   ']) assert.equal(composerGif({ provider: 'giphy', keys: { giphy: key } }), null, JSON.stringify(key))
})

test('naming another provider changes what the composer offers, and old GIPHY posts still render', () => {
  assert.deepEqual(composerGif({ provider: 'testgif', keys: { giphy: 'abc', testgif: 'k' } }, both), { provider: testgif, apiKey: 'k' })
  assert.equal(composerGif({ provider: 'testgif', keys: { giphy: 'abc' } }, both), null, 'no key for it, no search')
  assert.ok(gifMedia({ provider: 'giphy', id: ID }, both), 'a GIPHY post is drawn by its own tag, whatever the composer offers')
})

test('naming KLIPY offers its search with its key, and GIPHY posts still render', () => {
  assert.deepEqual(composerGif({ provider: ' klipy ', keys: { giphy: 'abc', klipy: ' k1 ' } }), { provider: klipy, apiKey: 'k1' })
  assert.equal(composerGif({ provider: 'klipy', keys: { giphy: 'abc' } }), null, "GIPHY's key is not KLIPY's")
  assert.ok(gifMedia({ provider: 'giphy', id: ID }))
})

test('a provider name the app does not know offers no search, rather than falling back to another', () => {
  for (const provider of ['tenor', 'GIPHY', 'KLIPY', 'constructor']) {
    assert.equal(composerGif({ provider, keys: { giphy: 'abc' } }), null, provider)
  }
})
