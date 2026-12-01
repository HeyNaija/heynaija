import assert from 'node:assert/strict'
import { test } from 'node:test'
import { expand, linkRanges, linkToAdd, marked, moveLinks, shorten, spaced, toPost, wordsRefusal } from '../lib/short-link.ts'

const URL = 'https://static.wikia.nocookie.net/marvelcinematicuniverse/images/2/27/Thanos_Infobox.png'
const LABEL = 'static.wikia.nocookie.net/marve…'
const short = { label: LABEL, url: URL }

test('a link in the box is drawn short, and posted in full', () => {
  const text = `look ${URL} wow`
  const done = shorten(text, URL, LABEL, text.length)
  assert.deepEqual(done, { text: `look ${LABEL} wow`, caret: `look ${LABEL} wow`.length })
  assert.equal(expand(done.text, short), text)
  assert.equal(shorten('no link here', URL, LABEL, 0), null)
})

test('the caret keeps its place in the words around the link', () => {
  const text = `look ${URL} wow`
  assert.equal(shorten(text, URL, LABEL, 2).caret, 2, 'before it')
  assert.equal(shorten(text, URL, LABEL, 10).caret, 5 + LABEL.length, 'inside it: to its end')
  assert.equal(shorten(text, URL, LABEL, text.length - 1).caret, `look ${LABEL} wo`.length, 'after it')
})

test('words written around the label are kept; an edited label is posted as written', () => {
  assert.equal(expand(`before ${LABEL} after, more`, short), `before ${URL} after, more`)
  const edited = LABEL.slice(0, -2)
  assert.equal(expand(`see ${edited}`, short), `see ${edited}`)
  assert.equal(expand(`see ${URL}`, null), `see ${URL}`)
})

test('the label and links behind words are marked for the highlight behind the box', () => {
  const text = `a ${LABEL} b read this c`
  const words = [{ start: text.indexOf('read this'), length: 9, url: 'https://medium.com/x' }]
  assert.deepEqual(marked(text, linkRanges(text, short, words)), [
    { text: 'a ', link: false },
    { text: LABEL, link: true },
    { text: ' b ', link: false },
    { text: 'read this', link: true },
    { text: ' c', link: false },
  ])
  assert.deepEqual(marked(LABEL, linkRanges(LABEL, short, [])), [{ text: LABEL, link: true }])
  assert.deepEqual(marked('plain', linkRanges('plain', short, [])), [{ text: 'plain', link: false }])
  assert.deepEqual(marked('plain', linkRanges('plain', null, [])), [{ text: 'plain', link: false }])
})

test('links behind words move with the text around them, and go when their words are edited', () => {
  const link = { start: 5, length: 12, url: 'https://medium.com/x' } // "this article"
  const before = 'Read this article now'
  assert.deepEqual(moveLinks(before, `Oh. ${before}`, [link]), [{ ...link, start: 9 }], 'typed before')
  assert.deepEqual(moveLinks(before, `${before}, really`, [link]), [link], 'typed after')
  assert.deepEqual(moveLinks(before, 'Read this article!', [link]), [link], 'end changed')
  assert.deepEqual(moveLinks(before, 'Read this articles now', [link]), [link], 'typed right after the words')
  assert.deepEqual(moveLinks(before, 'Read that article now', [link]), [], 'words edited')
  assert.deepEqual(moveLinks(before, '', [link]), [], 'cleared')
})

test('a post is sent trimmed, with the label in full and the links moved to match', () => {
  const text = `  look ${LABEL} then read this`
  const words = [{ start: text.indexOf('read this'), length: 9, url: 'https://medium.com/x' }]
  const sent = toPost(text, short, words)
  assert.equal(sent.text, `look ${URL} then read this`)
  assert.deepEqual(sent.links, [{ start: sent.text.indexOf('read this'), length: 9, url: 'https://medium.com/x' }])
  assert.deepEqual(toPost(' hi there ', null, [{ start: 4, length: 5, url: 'https://a.com' }]), { text: 'hi there', links: [{ start: 3, length: 5, url: 'https://a.com' }] })
})

test('the words of a link cannot pass for an address', () => {
  assert.equal(wordsRefusal('this article'), null)
  assert.equal(wordsRefusal('e.g. this one'), null)
  for (const bad of ['paypal.com', 'go to www.gtbank.ng', 'https://x.com', 'two\nlines']) assert.ok(wordsRefusal(bad), bad)
})

test('the Link button takes an address as people type it, and refuses what is not one', () => {
  assert.equal(linkToAdd(' example.com/story '), 'https://example.com/story')
  assert.equal(linkToAdd('www.bbc.com/news'), 'https://www.bbc.com/news')
  assert.equal(linkToAdd('http://example.com'), 'http://example.com')
  assert.equal(linkToAdd('https://www.youtube.com/watch?v=bpD-JVy2zV4'), 'https://www.youtube.com/watch?v=bpD-JVy2zV4')
  for (const bad of ['', 'hello', 'not a link.com', 'ftp://example.com', 'javascript:alert(1)', 'https://bank.com@evil.example', '192.168.0.1', 'file.1']) {
    assert.equal(linkToAdd(bad), null, bad)
  }
})

test('an added link is kept apart from the words around it', () => {
  assert.equal(spaced('', 0, 'https://a.com'), 'https://a.com')
  assert.equal(spaced('look', 4, 'https://a.com'), ' https://a.com')
  assert.equal(spaced('look ', 5, 'https://a.com'), 'https://a.com')
  assert.equal(spaced('lookhere', 4, 'https://a.com'), ' https://a.com ')
})
