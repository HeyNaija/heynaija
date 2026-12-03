import assert from 'node:assert/strict'
import { test } from 'node:test'
import { textParts } from '../lib/mentions.ts'

test('words with a link behind them link to it, and name the site it opens', () => {
  const text = 'Read this article, or https://bbc.com/news/world-africa-1234567890'
  const parts = textParts(text, [], [
    { start: 5, length: 12, url: 'https://www.medium.com/swlh/story', words: true },
    { start: 22, length: 44, url: 'https://bbc.com/news/world-africa-1234567890' },
  ])
  assert.deepEqual(parts, [
    { text: 'Read ' },
    { text: 'this article', href: 'https://www.medium.com/swlh/story', site: 'medium.com' },
    { text: ', or ' },
    { text: 'https://bbc.com/news/world-africa-1234567890', href: 'https://bbc.com/news/world-africa-1234567890', label: 'bbc.com/news/world-africa-12345…' },
  ])
})

test('a link behind words that does not lead to the web is left as words', () => {
  assert.deepEqual(textParts('click me', [], [{ start: 0, length: 8, url: 'javascript:alert(1)', words: true }]), [{ text: 'click me' }])
  // Without the mark, words are not an address and are not linked.
  assert.deepEqual(textParts('click me', [], [{ start: 0, length: 8, url: 'https://a.com' }]), [{ text: 'click me' }])
})
