import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { giphy } from '../lib/gif/giphy.ts'
import { klipy } from '../lib/gif/klipy.ts'
import { GIF_PROVIDERS, gifMedia, gifProvider, gifShow } from '../lib/gif/providers.ts'
import { GIF_KEY_SETTINGS, GIF_SEARCH_FLAGS, gifSearchesOf, gifSearchNames, gifSettingsFrom, lookupKeyOf } from '../lib/gif/settings.ts'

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

test("the server's environment gives browsers each provider's key it has, and nothing else", () => {
  assert.deepEqual(gifSettingsFrom({ GIPHY_API_KEY: ' g1 ', KLIPY_API_KEY: ' k1 ' }), { keys: { giphy: 'g1', klipy: 'k1' } })
  assert.deepEqual(gifSettingsFrom({ KLIPY_API_KEY: 'k1', DATABASE_URL: 'postgres://secret' }), { keys: { klipy: 'k1' } })
  for (const key of [undefined, '', '  ']) assert.deepEqual(gifSettingsFrom({ KLIPY_API_KEY: key }), { keys: {} }, JSON.stringify(key))
  // Old names are not read: GIF_SEARCH_PROVIDER gave way to the flags, NEXT_PUBLIC_* to runtime settings.
  assert.deepEqual(gifSettingsFrom({ GIF_SEARCH_PROVIDER: 'klipy', NEXT_PUBLIC_GIPHY_API_KEY: 'g1', NEXT_PUBLIC_KLIPY_API_KEY: 'k1' }), { keys: {} })
  assert.deepEqual(Object.keys(GIF_KEY_SETTINGS).sort(), Object.keys(GIF_PROVIDERS).sort(), 'every provider has a key setting')
  assert.deepEqual(Object.keys(GIF_SEARCH_FLAGS).sort(), Object.keys(GIF_PROVIDERS).sort(), 'every provider has a search flag')
})

test('the flags decide whose search a member gets: giphyGifs, and each provider\'s own flag', () => {
  const on = { giphyGifs: true, gifSearchGiphy: true, gifSearchKlipy: true }
  assert.deepEqual(gifSearchNames(on), ['giphy', 'klipy'])
  assert.deepEqual(gifSearchNames({ ...on, gifSearchGiphy: false }), ['klipy'])
  assert.deepEqual(gifSearchNames({ ...on, gifSearchKlipy: false }), ['giphy'])
  assert.deepEqual(gifSearchNames({ ...on, giphyGifs: false }), [], 'giphyGifs is the master switch')
  assert.deepEqual(gifSearchNames({ giphyGifs: true }), [], 'a flag the API does not send is off')
  for (const features of [null, undefined, {}]) assert.deepEqual(gifSearchNames(features), [])
})

test('a search is offered for each flagged provider this server has a key for, GIPHY first, and none before the settings arrive', () => {
  const both = gifSettingsFrom({ GIPHY_API_KEY: 'g1', KLIPY_API_KEY: 'k1' })
  assert.deepEqual(gifSearchesOf(both, ['klipy', 'giphy']), [{ provider: giphy, apiKey: 'g1' }, { provider: klipy, apiKey: 'k1' }])
  assert.deepEqual(gifSearchesOf(both, ['klipy']), [{ provider: klipy, apiKey: 'k1' }])
  assert.deepEqual(gifSearchesOf(gifSettingsFrom({ GIPHY_API_KEY: 'g1' }), ['giphy', 'klipy']), [{ provider: giphy, apiKey: 'g1' }], 'no key, no search')
  assert.deepEqual(gifSearchesOf(both, []), [])
  assert.deepEqual(gifSearchesOf(null, ['giphy', 'klipy']), [])
  assert.deepEqual(gifSearchesOf(both, ['tenor', 'constructor', '__proto__']), [])
})

test('a KLIPY GIF is looked up with KLIPY\'s key, and a server without one asks no one', () => {
  assert.equal(lookupKeyOf(gifSettingsFrom({ KLIPY_API_KEY: 'k1' }), 'klipy'), 'k1')
  assert.equal(lookupKeyOf(gifSettingsFrom({ GIPHY_API_KEY: 'g1' }), 'klipy'), null)
  for (const name of ['constructor', '__proto__', 'toString']) assert.equal(lookupKeyOf(gifSettingsFrom({ KLIPY_API_KEY: 'k1' }), name), null, name)
})

test("each provider's search flag is the one the API checks", async () => {
  const api = await readFile(new URL('../../api/src/gifs/registry.ts', import.meta.url), 'utf8')
  for (const [name, flag] of Object.entries(GIF_SEARCH_FLAGS)) {
    assert.match(api, new RegExp(`${name}: \\{ label: '[^']+', id: [^\\n]*, flag: '${flag}' \\}`), `apps/api/src/gifs/registry.ts has a different flag for ${name}`)
  }
})

test("each provider's key is read from the same setting the API gives the mobile apps", async () => {
  const api = await readFile(new URL('../../api/src/gifs/registry.ts', import.meta.url), 'utf8')
  const settings = Object.entries(GIF_KEY_SETTINGS).map(([name, setting]) => `${name}: '${setting}'`).join(', ')
  assert.ok(api.includes(`GIF_KEY_SETTINGS = { ${settings} }`), 'apps/api/src/gifs/registry.ts reads different key settings')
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
