import assert from 'node:assert/strict'
import { test } from 'node:test'
import { leadsAway } from '../lib/navigation-start.ts'

const home = 'http://127.0.0.1:3000/?feed=discover'

test('a navigation still on its way leads away from the page', () => {
  assert.equal(leadsAway('/about', home), true)
  assert.equal(leadsAway('/?feed=latest', home), true)
  assert.equal(leadsAway('https://example.com/', home), true)
})

test('no navigation, or one that has landed, does not', () => {
  assert.equal(leadsAway(undefined, home), false)
  assert.equal(leadsAway('/?feed=discover', home), false)
  // The part after # is not a different address.
  assert.equal(leadsAway('/?feed=discover#posts', home), false)
  assert.equal(leadsAway('/about', 'http://127.0.0.1:3000/about'), false)
})

test('Discover’s own moment in the address is a different address only before it is written', () => {
  // A member who opens Home again is on their way to a fresh ranking.
  assert.equal(leadsAway('/', 'http://127.0.0.1:3000/?feed=discover&at=2026-12-19T10%3A08%3A00.000Z'), true)
  assert.equal(leadsAway('/', 'http://127.0.0.1:3000/'), false)
})
