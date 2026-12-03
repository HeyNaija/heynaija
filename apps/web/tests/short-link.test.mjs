import assert from 'node:assert/strict'
import { test } from 'node:test'
import { expand, linkRanges, linkToAdd, marked, moveLinks, shorten, spaced, toPost, wordsRefusal } from '../lib/short-link.ts'

const URL = 'https://static.wikia.nocookie.net/marvelcinematicuniverse/images/2/27/Thanos_Infobox.png'
const LABEL = 'static.wikia.nocookie.net/marve…'
/** The short link for the label written at `at`. */
const shortAt = (at, url = URL) => ({ start: at, length: LABEL.length, url })

test('a link in the box is drawn short, and posted in full', () => {
  const text = `look ${URL} wow`
  const done = shorten(text, URL, LABEL, text.length)
  assert.deepEqual(done, { text: `look ${LABEL} wow`, caret: `look ${LABEL} wow`.length, short: shortAt(5) })
  assert.equal(expand(done.text, [done.short]), text)
  assert.equal(shorten('no link here', URL, LABEL, 0), null)
})

test('only a whole address is drawn short, not the start of a longer one', () => {
  const longer = `${URL}?size=large`
  assert.equal(shorten(`see ${longer}`, URL, LABEL, 0), null)
  const text = `see ${longer} and ${URL}.`
  assert.equal(shorten(text, URL, LABEL, 0).short.start, text.lastIndexOf(URL))
})

test('the same address twice, or two with the same label, are each posted in full', () => {
  // The composer shortens one copy at a time, each kept by its place.
  let text = `${URL} and again ${URL}`
  const first = shorten(text, URL, LABEL, 0)
  const second = shorten(first.text, URL, LABEL, 0)
  assert.equal(second.text, `${LABEL} and again ${LABEL}`)
  assert.equal(expand(second.text, [first.short, second.short]), text)

  // Another picture from the same site: the same label, another address.
  const OTHER = URL.replace('Thanos', 'Gamora')
  text = `${URL} vs ${OTHER}`
  const a = shorten(text, URL, LABEL, 0)
  const b = shorten(a.text, OTHER, LABEL, 0)
  assert.equal(b.text, `${LABEL} vs ${LABEL}`)
  assert.equal(expand(b.text, [b.short, a.short]), text)
})

test('the caret keeps its place in the words around the link', () => {
  const text = `look ${URL} wow`
  assert.equal(shorten(text, URL, LABEL, 2).caret, 2, 'before it')
  assert.equal(shorten(text, URL, LABEL, 10).caret, 5 + LABEL.length, 'inside it: to its end')
  assert.equal(shorten(text, URL, LABEL, text.length - 1).caret, `look ${LABEL} wo`.length, 'after it')
})

test('words written around the label are kept; an edited label is posted as written', () => {
  assert.equal(expand(`before ${LABEL} after, more`, [shortAt(7)]), `before ${URL} after, more`)
  const before = `see ${LABEL}`
  const edited = before.slice(0, -2)
  assert.deepEqual(moveLinks(before, edited, [shortAt(4)]), [], 'an edited label is no longer the link')
  assert.equal(expand(edited, []), edited)
  assert.equal(expand(`see ${URL}`, []), `see ${URL}`)
})

test('the label and links behind words are marked for the highlight behind the box', () => {
  const text = `a ${LABEL} b read this c`
  const words = [{ start: text.indexOf('read this'), length: 9, url: 'https://medium.com/x' }]
  assert.deepEqual(marked(text, linkRanges([shortAt(2)], words)), [
    { text: 'a ', link: false },
    { text: LABEL, link: true },
    { text: ' b ', link: false },
    { text: 'read this', link: true },
    { text: ' c', link: false },
  ])
  assert.deepEqual(marked(LABEL, linkRanges([shortAt(0)], [])), [{ text: LABEL, link: true }])
  assert.deepEqual(marked('plain', linkRanges([shortAt(0)], [])), [{ text: 'plain', link: false }])
  assert.deepEqual(marked('plain', linkRanges([], [])), [{ text: 'plain', link: false }])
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

test('a link behind words stays when a letter like its first is typed just before it', () => {
  const link = { start: 3, length: 10, url: 'https://a.com/r' } // "the report"
  let text = 'go the report'
  let links = [link]
  for (const next of ['go athe report', 'go atthe report', 'go at the report']) {
    links = moveLinks(text, next, links)
    text = next
  }
  assert.deepEqual(links, [{ ...link, start: 6 }])
  assert.equal(text.slice(6, 16), 'the report')
  // Doubled letters right after it are typed after it.
  assert.deepEqual(moveLinks('the report', 'the reportt', [{ ...link, start: 0 }]), [{ ...link, start: 0 }])
})

test('a post is sent trimmed, with the label in full and the links moved to match', () => {
  const text = `  look ${LABEL} then read this`
  const words = [{ start: text.indexOf('read this'), length: 9, url: 'https://medium.com/x' }]
  const sent = toPost(text, [shortAt(text.indexOf(LABEL))], words)
  assert.equal(sent.text, `look ${URL} then read this`)
  assert.deepEqual(sent.links, [{ start: sent.text.indexOf('read this'), length: 9, url: 'https://medium.com/x' }])
  assert.deepEqual(toPost(' hi there ', [], [{ start: 4, length: 5, url: 'https://a.com' }]), { text: 'hi there', links: [{ start: 3, length: 5, url: 'https://a.com' }] })
  // Every label before a link moves it on.
  const two = `${LABEL} ${LABEL} read this`
  const twice = toPost(two, [shortAt(0), shortAt(LABEL.length + 1)], [{ start: two.indexOf('read this'), length: 9, url: 'https://medium.com/x' }])
  assert.equal(twice.text, `${URL} ${URL} read this`)
  assert.equal(twice.text.slice(twice.links[0].start, twice.links[0].start + 9), 'read this')
})

test('the words of a link cannot pass for an address', () => {
  assert.equal(wordsRefusal('this article'), null)
  assert.equal(wordsRefusal('e.g. this one'), null)
  for (const bad of ['paypal.com', 'go to www.gtbank.ng', 'https://x.com', 'two\nlines', 'thanks @bayo', '#EndSARS news']) assert.ok(wordsRefusal(bad), bad)
  for (const fine of ['email me at ada@example', 'number #1', 'C# notes']) assert.equal(wordsRefusal(fine), null, fine)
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
