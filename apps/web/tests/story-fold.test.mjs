import assert from 'node:assert/strict'
import { test } from 'node:test'
import { foldLabel, STORY_UPDATES_SHOWN, storyUpdateHref, updateFolded } from '../lib/story-fold.ts'

test('the page shows updates 1 to 3 and folds the rest, unless only one more would fold', () => {
  assert.equal(STORY_UPDATES_SHOWN, 3)
  // Four fit without folding.
  for (const n of [1, 2, 3, 4]) assert.equal(updateFolded(n, 4), false)
  // Five: 1 to 3 show, 4 and 5 fold.
  assert.deepEqual([1, 2, 3, 4, 5].map((n) => updateFolded(n, 5)), [false, false, false, true, true])
})

test('a link to an update unfolds the story first when the update is folded', () => {
  assert.equal(storyUpdateHref('s1', { id: 'u2', number: 2, updates: 9 }), '/p/s1#post-u2')
  assert.equal(storyUpdateHref('s1', { id: 'u4', number: 4, updates: 4 }), '/p/s1#post-u4')
  assert.equal(storyUpdateHref('s1', { id: 'u9', number: 9, updates: 9 }), '/p/s1?updates=all#post-u9')
})

test('the fold names the updates behind it', () => {
  assert.equal(foldLabel(4, 5), 'Updates 4 to 5')
  assert.equal(foldLabel(4, 12), 'Updates 4 to 12')
  assert.equal(foldLabel(5, 5), 'Update 5')
})
