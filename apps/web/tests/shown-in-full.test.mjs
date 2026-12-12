import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SHOWN_IN_FULL_MAX, shownInFull, shownInFullList } from '../lib/shown-in-full.ts'

test('a long post is short until Show more, then whole', () => {
  const list = shownInFullList()
  assert.equal(list.has('a'), false)
  list.show('a')
  assert.equal(list.has('a'), true)
  assert.equal(list.has('b'), false)
})

test('every copy of the post on the page hears that it is whole, once', () => {
  const list = shownInFullList()
  let heard = 0
  const stop = list.subscribe(() => heard++)
  list.subscribe(() => heard++)
  list.show('a')
  assert.equal(heard, 2)
  // Already whole: nothing changes, so nothing is drawn again.
  list.show('a')
  assert.equal(heard, 2)
  stop()
  list.show('b')
  assert.equal(heard, 3)
})

test('past the limit, the post opened longest ago is shortened again', () => {
  const list = shownInFullList(3)
  for (const id of ['a', 'b', 'c', 'd']) list.show(id)
  assert.deepEqual(['a', 'b', 'c', 'd'].map(list.has), [false, true, true, true])
})

test('a visit keeps plenty, in one list for the tab', () => {
  assert.equal(SHOWN_IN_FULL_MAX, 500)
  assert.equal(typeof shownInFull.show, 'function')
  assert.equal(shownInFull.has('never-shown'), false)
})
