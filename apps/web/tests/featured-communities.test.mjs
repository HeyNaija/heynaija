import assert from 'node:assert/strict'
import { test } from 'node:test'
import { FEATURED_MAX, FEATURED_PLACES, featuredFromForm, railCommunities } from '../lib/featured-communities.ts'

const form = (...values) => {
  const data = new FormData()
  for (const value of values) data.append('featured', value)
  return data
}

test('five places, each named', () => {
  assert.equal(FEATURED_MAX, 5)
  assert.equal(FEATURED_PLACES.length, FEATURED_MAX)
})

test('the form gives the chosen addresses in order, without empty places or repeats', () => {
  assert.deepEqual(featuredFromForm(form('naija-today', '', 'lagos', '', '')), ['naija-today', 'lagos'])
  assert.deepEqual(featuredFromForm(form('lagos', 'naija-today', 'lagos')), ['lagos', 'naija-today'])
  assert.deepEqual(featuredFromForm(form('', '', '', '', '')), [])
  assert.deepEqual(featuredFromForm(new FormData()), [])
})

test('beside the feed: featured first in their order, then the most members', () => {
  const all = [
    { slug: 'naija-today', featured: true, memberCount: 9 },
    { slug: 'game-night', featured: true, memberCount: 3 },
    { slug: 'abuja', featured: false, memberCount: 40 },
    { slug: 'lagos', featured: false, memberCount: 120 },
    { slug: 'kano', featured: false, memberCount: 12 },
    { slug: 'enugu', featured: false, memberCount: 30 },
  ]
  assert.deepEqual(railCommunities(all).map((c) => c.slug), ['naija-today', 'game-night', 'lagos', 'abuja', 'enugu'])
  // An older API sends no `featured`: by members, as before.
  assert.deepEqual(railCommunities(all.map(({ featured: _f, ...c }) => c), 3).map((c) => c.slug), ['lagos', 'abuja', 'enugu'])
})
