import assert from 'node:assert/strict'
import { test } from 'node:test'
import { postTextOf, textLinksOf } from '../lib/post-form.ts'

const form = (entries) => {
  const data = new FormData()
  for (const [name, value] of Object.entries(entries)) data.append(name, value)
  return data
}

test('the text as posted is read from the composer, or from the box before the page is alive', () => {
  assert.equal(postTextOf(form({ text: ' look short.link… ', postText: 'look https://example.com/a/long/address' })), 'look https://example.com/a/long/address')
  // Before hydration, or without JavaScript, only the box is sent.
  assert.equal(postTextOf(form({ text: 'typed before the page was ready' })), 'typed before the page was ready')
  assert.equal(postTextOf(form({ postText: '' , text: '' })), '')
  assert.equal(postTextOf(form({})), '')
})

test('line breaks sent as "\\r\\n" are read back as "\\n", where the composer counted the offsets', () => {
  const text = postTextOf(form({ postText: 'Hello\r\nread this article\rnow' }))
  assert.equal(text, 'Hello\nread this article\nnow')
  const [link] = textLinksOf(form({ textLinks: JSON.stringify([{ start: 11, length: 12, url: 'https://a.com/x' }]) }))
  assert.equal(text.slice(link.start, link.start + link.length), 'this article')
})

test('links behind words: only what reads as a list of them', () => {
  assert.deepEqual(textLinksOf(form({ textLinks: JSON.stringify([{ start: 1, length: 2, url: 'https://a.com', extra: true }, { start: 'x' }, null]) })), [
    { start: 1, length: 2, url: 'https://a.com' },
  ])
  assert.deepEqual(textLinksOf(form({ textLinks: 'not json' })), [])
  assert.deepEqual(textLinksOf(form({ textLinks: '{}' })), [])
  assert.deepEqual(textLinksOf(form({})), [])
})
