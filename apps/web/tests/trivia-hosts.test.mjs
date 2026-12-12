import assert from 'node:assert/strict'
import { test } from 'node:test'
import { firstPlace, hostPlaces } from '../app/(main)/games/trivia/_components/round-draft.ts'

// Where the round form offers to post a round (docs/adr/0028): a site moderator anywhere, a
// community moderator in the communities they moderate.

const all = [
  { slug: 'abuja', name: 'Abuja', extra: 1 },
  { slug: 'chess-arena', name: 'Chess Arena' },
  { slug: 'game-night', name: 'Game Night' },
  { slug: 'lagos', name: 'Lagos' },
]

test('a site moderator is offered Game Night and every community but Game Night and Chess Arena', () => {
  const places = hostPlaces(null, all)
  assert.deepEqual(places, {
    gameNight: true,
    communities: [
      { slug: 'abuja', name: 'Abuja' },
      { slug: 'lagos', name: 'Lagos' },
    ],
  })
  assert.equal(firstPlace(places), '', 'Game Night first')
})

test('a community moderator is offered only their communities, and Game Night only if they moderate it', () => {
  const places = hostPlaces({ gameNight: false, communities: [{ slug: 'lagos', name: 'Lagos' }] }, all)
  assert.deepEqual(places, { gameNight: false, communities: [{ slug: 'lagos', name: 'Lagos' }] })
  assert.equal(firstPlace(places), 'lagos')
  assert.equal(firstPlace(hostPlaces({ gameNight: true, communities: [{ slug: 'lagos', name: 'Lagos' }] }, [])), '')
})

test('a round being edited keeps its own community among the choices', () => {
  const places = hostPlaces(null, all, { slug: 'chess-arena', name: 'Chess Arena' })
  assert.deepEqual(places.communities.map((c) => c.slug), ['abuja', 'lagos', 'chess-arena'])
  const own = hostPlaces({ gameNight: false, communities: [{ slug: 'lagos', name: 'Lagos' }] }, [], { slug: 'lagos', name: 'Lagos' })
  assert.deepEqual(own.communities.map((c) => c.slug), ['lagos'], 'not twice')
})
