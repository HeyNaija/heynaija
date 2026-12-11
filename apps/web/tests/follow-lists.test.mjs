import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PAGES } from '../lib/app-links.ts'
import { emptyList, LIST_PATHS, LISTS, listHref, listTitle, tabsFor } from '../lib/follow-lists.ts'

// The lists of people on a profile (docs/adr/0046).

test('each list has its own page under the profile, and a phone opens it in the app', () => {
  assert.equal(listHref('ada', 'followers'), '/u/ada/followers')
  assert.equal(listHref('ada', 'following'), '/u/ada/following')
  assert.equal(listHref('ada', 'known'), '/u/ada/followers-you-know')
  assert.equal(listHref('ada', 'followers', 'eyJ+/='), '/u/ada/followers?cursor=eyJ%2B%2F%3D')
  for (const list of LISTS) assert.equal(PAGES[`/u/[handle]/${LIST_PATHS[list]}`], 'app', list)
})

test('Followers you know is a tab only on someone else\'s profile', () => {
  assert.deepEqual(tabsFor(false), ['known', 'followers', 'following'])
  assert.deepEqual(tabsFor(true), ['followers', 'following'])
})

test("titles read like X's, with the name when there is one", () => {
  const ada = { handle: 'ada', displayName: 'Ada Obi' }
  assert.equal(listTitle('followers', ada), 'People following Ada Obi (@ada)')
  assert.equal(listTitle('following', ada), 'People followed by Ada Obi (@ada)')
  assert.equal(listTitle('known', ada), 'Followers of Ada Obi (@ada) you know')
  assert.equal(listTitle('followers', { handle: 'bayo', displayName: '  ' }), 'People following @bayo')
})

test('an empty list speaks to you on your own profile, and about them on theirs', () => {
  assert.equal(emptyList('followers', { handle: 'ada', displayName: null, isSelf: true }).title, 'You have no followers yet')
  assert.equal(emptyList('following', { handle: 'ada', displayName: null, isSelf: false }).title, '@ada is not following anyone yet')
  assert.equal(emptyList('known', { handle: 'ada', displayName: null, isSelf: false }).title, 'Nobody you follow follows @ada')
})
