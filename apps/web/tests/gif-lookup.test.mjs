import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { forgetGifLookups, knownGif, lookupGif } from '../lib/gif/lookup.ts'

const media = (id) => ({ animatedUrl: `https://static.klipy.com/${id}.webp`, stillUrl: `https://static.klipy.com/${id}.jpg` })

/** A provider with a lookup that records each request, and serves every id but `gone`. */
function provider({ failing = 0 } = {}) {
  const asked = []
  let loads = 0
  return {
    asked,
    loads: () => loads,
    provider: {
      id: 'klipy',
      label: 'KLIPY',
      async lookup() {
        loads++
        return async (ids) => {
          asked.push(ids)
          if (asked.length <= failing) throw new Error('offline')
          return new Map(ids.filter((id) => id !== 'gone').map((id) => [id, media(id)]))
        }
      },
    },
  }
}

beforeEach(forgetGifLookups)

test('the GIFs a page draws together are asked for in one request', async () => {
  const { provider: p, asked, loads } = provider()
  const answers = await Promise.all([lookupGif(p, 'k1', 'a'), lookupGif(p, 'k1', 'b'), lookupGif(p, 'k1', 'a')])
  assert.deepEqual(asked, [['a', 'b']])
  assert.deepEqual(answers, [media('a'), media('b'), media('a')])
  assert.equal(loads(), 1)
})

test('an answer is kept while the page is open: a GIF shown again is not asked for again', async () => {
  const { provider: p, asked } = provider()
  assert.equal(knownGif(p, 'a'), undefined)
  await lookupGif(p, 'k1', 'a')
  assert.deepEqual(knownGif(p, 'a'), media('a'))
  assert.deepEqual(await lookupGif(p, 'k1', 'a'), media('a'))
  assert.equal(asked.length, 1)
})

test('a GIF the provider no longer serves is null, and stays known as gone', async () => {
  const { provider: p } = provider()
  assert.equal(await lookupGif(p, 'k1', 'gone'), null)
  assert.equal(knownGif(p, 'gone'), null)
})

test('a failed request fails every GIF in it, and is forgotten so Try again asks again', async () => {
  const { provider: p, asked } = provider({ failing: 1 })
  const tries = [lookupGif(p, 'k1', 'a'), lookupGif(p, 'k1', 'b')]
  for (const one of tries) await assert.rejects(one, /offline/)
  assert.equal(knownGif(p, 'a'), undefined)
  assert.deepEqual(await lookupGif(p, 'k1', 'a'), media('a'))
  assert.deepEqual(asked, [['a', 'b'], ['a']])
})

test('a provider whose lookup cannot load is asked to load again next time', async () => {
  let loads = 0
  const flaky = {
    id: 'klipy',
    label: 'KLIPY',
    async lookup() {
      loads++
      if (loads === 1) throw new Error('chunk failed')
      return async (ids) => new Map(ids.map((id) => [id, media(id)]))
    },
  }
  await assert.rejects(lookupGif(flaky, 'k1', 'a'), /chunk failed/)
  assert.deepEqual(await lookupGif(flaky, 'k1', 'a'), media('a'))
  assert.equal(loads, 2)
})
