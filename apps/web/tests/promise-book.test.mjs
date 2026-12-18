import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  CLOSED,
  ENTRY_MAX,
  formatDate,
  isShown,
  isPromisePage,
  isSignal,
  leaderPage,
  nigerianDay,
  ownWords,
  PROMISE_BOOK,
  shelf,
  storyOf,
  unposted,
  validatePromiseBook,
  yearsOf,
} from '../lib/promise-book.ts'
import { previewParts } from '../lib/promise-book-text.ts'

const file = JSON.parse(readFileSync(new URL('../content/promise-book.json', import.meta.url), 'utf8'))

const POST = '0b5e2f3c-1d4a-4c6e-9f00-000000000001'
const source = { title: 'A report', publisher: 'Vanguard', date: '2010-03', url: 'https://www.vanguardngr.com/a' }

/** A small book that passes, to break one thing at a time. */
function book() {
  return structuredClone({
    schemaVersion: 1,
    method: { checked: null },
    corrections: [],
    leaders: [
      {
        slug: 'shagari',
        name: 'Shehu Shagari',
        office: 'President of Nigeria',
        from: '1979-10-01',
        to: '1983-12-31',
        came: 'Elected in 1979.',
        checked: '2026-12-20',
        documents: [source],
        selection: ['Two entries.'],
        pool: 'The documents hold about fifteen promises; two are entries.',
        entries: [
          {
            id: 'housing',
            label: 'Promise: 2,000 houses a year in each state',
            promised: '1980-10-01',
            occasion: 'Independence Day broadcast',
            text: 'Promise: 2,000 houses a year in each state\n\n“We shall build houses.”\n\nSource: https://archivi.ng/1980',
            post: POST,
          },
        ],
        trackers: [],
        trackersNote: 'No tracker followed his promises.',
        notPromised: [],
        notFound: [],
      },
      {
        slug: 'yaradua',
        name: 'Umaru Musa Yar’Adua',
        office: 'President of Nigeria',
        from: '2007-05-29',
        to: '2010-05-05',
        came: 'Elected in 2007.',
        checked: null,
        documents: [source],
        selection: ['Three entries.'],
        pool: 'Three entries.',
        entries: [
          {
            id: 'power',
            label: 'Promise: 6,000 MW by 31 December 2009',
            promised: '2009',
            occasion: 'as reported by Vanguard',
            text: 'Promise: 6,000 MW by 31 December 2009\n\nSource: https://www.vanguardngr.com/a',
            post: null,
          },
        ],
        trackers: [],
        trackersNote: 'No tracker followed his promises.',
        notPromised: [],
        notFound: ['The full text of the inaugural address.'],
      },
    ],
    military: {
      checked: null,
      intro: ['Soldiers ruled Nigeria from 1966 to 1979.'],
      rows: [{ ruler: 'Yakubu Gowon', held: '1966–1975', pledge: 'He set 1976.', outcome: 'He called it “unrealistic”.', sources: [source] }],
      documents: [source],
      notFound: [],
      post: null,
    },
  })
}

const refuses = (change, message) => {
  const b = book()
  change(b)
  assert.throws(() => validatePromiseBook(b), message)
}

test('the data file is valid, and every page in it waits for two checkers', () => {
  assert.equal(validatePromiseBook(file), file)
  assert.equal(PROMISE_BOOK.schemaVersion, 1)
  // The first drafts (17 December 2026): nothing is checked yet, so production shows none of it.
  assert.equal(PROMISE_BOOK.method.checked, null)
  assert.equal(PROMISE_BOOK.military.checked, null)
  for (const leader of PROMISE_BOOK.leaders) assert.equal(leader.checked, null, leader.slug)
  assert.deepEqual(shelf({ open: true, drafts: false, entries: [] }), [])
  assert.ok(PROMISE_BOOK.leaders.some((l) => l.slug === 'yaradua'))
  assert.equal(PROMISE_BOOK.military.rows.length, 6)
})

test('every drafted entry fits one post and starts with its label', () => {
  for (const leader of PROMISE_BOOK.leaders) {
    for (const entry of leader.entries) {
      assert.ok([...new Intl.Segmenter().segment(entry.text)].length <= ENTRY_MAX, entry.id)
      assert.equal(entry.text.split('\n')[0], entry.label, entry.id)
    }
  }
})

test('the sitting President has no page in the file, drafted or not', () => {
  assert.ok(!file.leaders.some((l) => /tinubu/i.test(`${l.slug} ${l.name}`)))
  refuses((b) => (b.leaders[1].slug = 'tinubu'), /sitting President/)
  refuses((b) => (b.leaders[1].name = 'Bola Ahmed Tinubu'), /sitting President/)
  // A leader still in office has no last day, and no page.
  refuses((b) => delete b.leaders[1].to, /left office/)
})

test('a page with a bad link, a missing field or an unknown one is refused', () => {
  assert.doesNotThrow(() => validatePromiseBook(book()))
  refuses((b) => (b.leaders[0].documents[0].url = 'vanguardngr.com/a'), /bad link/)
  refuses((b) => (b.leaders[0].documents[0].url = 'javascript:alert(1)'), /bad link/)
  refuses((b) => (b.leaders[0].documents[0].archive = 'https://example.com/copy'), /archive copy/)
  refuses((b) => (b.leaders[0].documents = []), /list of sources/)
  refuses((b) => delete b.leaders[0].pool, /missing pool/)
  refuses((b) => (b.leaders[0].photo = 'https://example.com/a.jpg'), /unknown field photo/)
  refuses((b) => (b.leaders[0].checked = '2026-12'), /YYYY-MM-DD/)
  refuses((b) => (b.leaders[0].from = '1979-02-30'), /expected a date/)
  refuses((b) => (b.leaders[1].slug = 'shagari'), /duplicate slug/)
  refuses((b) => (b.leaders[1].slug = 'military'), /slug/)
  refuses((b) => (b.leaders[0].trackersNote = undefined), /trackersNote/)
  refuses((b) => (b.military.rows = []), /rows/)
  refuses((b) => (b.schemaVersion = 2), /schemaVersion/)
})

test('an entry must fit one post, start with its label and carry its source link', () => {
  refuses((b) => (b.leaders[0].entries[0].text += 'x'.repeat(ENTRY_MAX)), /a post holds 1000/)
  refuses((b) => (b.leaders[0].entries[0].label = 'Promise: houses'), /label/)
  refuses((b) => (b.leaders[0].entries[0].text = 'Promise: 2,000 houses a year in each state\n\nNo link.'), /source link/)
  refuses((b) => (b.leaders[0].entries[0].text += '\nhttps://nowhere'), /bad link/)
  refuses((b) => (b.leaders[0].entries[0].post = 'not-a-uuid'), /post ID/)
  refuses((b) => (b.leaders[1].entries[0].post = POST), /used twice/)
  refuses((b) => (b.military.post = POST), /used twice/)
  refuses((b) => (b.leaders[0].entries[0].disputed = 'Garba Shehu says he did not fund it.'), /Disputed:/)
  refuses((b) => (b.leaders[0].entries.push({ ...b.leaders[0].entries[0], post: null })), /duplicate id/)
  // An emoji is one character, as in a post.
  const b = book()
  b.leaders[1].entries[0].text = `${b.leaders[1].entries[0].label}\nhttps://a.ng/x ${'👍🏾'.repeat(900)}`
  assert.doesNotThrow(() => validatePromiseBook(b))
})

test('HeyNaija never gives a verdict in its own words, only quoted as someone else’s', () => {
  refuses((b) => (b.leaders[0].entries[0].text += '\nThis promise was kept.'), /"kept" gives a verdict/)
  refuses((b) => {
    const entry = b.leaders[0].entries[0]
    entry.text = entry.text.replace(entry.label, `${entry.label} (broken)`)
    entry.label += ' (broken)'
  }, /"broken" gives a verdict/)
  refuses((b) => (b.leaders[0].pool += ' Most were fulfilled.'), /verdict/)
  refuses((b) => (b.military.rows[0].outcome = 'He failed to hand over.'), /verdict/)
  refuses((b) => (b.leaders[0].notFound = ['Whether it was delivered.']), /verdict/)
  // Inside quotation marks the words are someone else's, and stay.
  const b = book()
  b.leaders[0].entries[0].text += '\nAdvoKC rated it “fulfilled”. Obasanjo said he had "kept his word".'
  assert.doesNotThrow(() => validatePromiseBook(b))
  assert.equal(ownWords('He said “it is broken” and ‘failed’.').includes('broken'), false)
})

test('production shows checked pages only; development and staging show drafts too', () => {
  const b = validatePromiseBook(book())
  const production = { open: true, drafts: false, entries: [] }
  const staging = { open: true, drafts: true, entries: [] }
  assert.deepEqual(shelf(CLOSED, b), [])
  assert.deepEqual(shelf({ ...staging, open: false }, b), [])
  assert.deepEqual(shelf(production, b).map((l) => l.slug), ['shagari'])
  assert.deepEqual(shelf(staging, b).map((l) => l.slug), ['shagari', 'yaradua'])
  assert.equal(leaderPage('yaradua', production, b), null)
  assert.equal(leaderPage('yaradua', staging, b)?.name, 'Umaru Musa Yar’Adua')
  assert.equal(leaderPage('nobody', staging, b), null)
  assert.equal(isShown(b.military, production), false)
  assert.equal(isShown(b.military, staging), true)
  assert.equal(isShown({ checked: '2026-12-20' }, CLOSED), false)
})

test('the shelf runs oldest first, and /mod offers only drafts not posted yet', () => {
  const b = book()
  b.leaders.reverse()
  const staging = { open: true, drafts: true, entries: [] }
  assert.deepEqual(shelf(staging, validatePromiseBook(b)).map((l) => l.slug), ['shagari', 'yaradua'])
  assert.deepEqual(unposted(staging, validatePromiseBook(book())), [
    { key: 'yaradua/power', leader: 'Umaru Musa Yar’Adua', label: 'Promise: 6,000 MW by 31 December 2009', text: book().leaders[1].entries[0].text, checked: false },
  ])
  assert.deepEqual(unposted({ ...staging, drafts: false }, validatePromiseBook(book())), [])
})

test('the proxy finds only the pages that may be shown; anything else is a real 404', () => {
  const b = validatePromiseBook(book())
  const production = { open: true, drafts: false, entries: [] }
  const staging = { open: true, drafts: true, entries: [] }
  for (const path of ['/promises', '/promises/shagari', '/promises/yaradua', '/promises/military', '/about/promises']) {
    assert.equal(isPromisePage(path, CLOSED, b), false, path)
    assert.equal(isPromisePage(path, staging, b), true, path)
  }
  assert.equal(isPromisePage('/promises', production, b), true)
  assert.equal(isPromisePage('/promises/shagari', production, b), true)
  // Not checked: the method page, Yar’Adua’s page and the military table wait in production.
  assert.equal(isPromisePage('/promises/yaradua', production, b), false)
  assert.equal(isPromisePage('/promises/military', production, b), false)
  assert.equal(isPromisePage('/about/promises', production, b), false)
  for (const path of ['/promises/tinubu', '/promises/shagari/more', '/promises/Shagari', '/promises/', '/promisesx']) {
    assert.equal(isPromisePage(path, staging, b), false, path)
  }
})

test('an entry links to its story only while the story is there', () => {
  const story = { id: POST, postedAt: '2026-12-20T09:00:00.000Z', updates: 2, lastUpdateAt: '2027-01-03T08:30:00.000Z' }
  const signal = { open: true, drafts: false, entries: [story] }
  assert.equal(storyOf(POST, signal), story)
  assert.equal(storyOf(null, signal), null)
  assert.equal(storyOf('0b5e2f3c-1d4a-4c6e-9f00-000000000002', signal), null)
})

test('dates read the way the pages write them', () => {
  assert.equal(formatDate('2007-05-29'), '29 May 2007')
  assert.equal(formatDate('2010-03'), 'March 2010')
  assert.equal(formatDate('2009'), '2009')
  assert.equal(formatDate('soon'), 'soon')
  assert.equal(yearsOf({ from: '2007-05-29', to: '2010-05-05' }), '2007–2010')
  assert.equal(yearsOf({ from: '1966-01-16', to: '1966-07-29' }), '1966')
  // 23:30 in London on 2 January is already 3 January in Lagos.
  assert.equal(nigerianDay('2027-01-02T23:30:00.000Z'), '3 January 2027')
})

test('the /mod preview links web addresses and keeps the rest as written', () => {
  assert.deepEqual(previewParts('Source: https://www.vanguardngr.com/a. Then more.'), [
    { text: 'Source: ' },
    { text: 'https://www.vanguardngr.com/a', href: 'https://www.vanguardngr.com/a', label: 'vanguardngr.com/a' },
    { text: '. Then more.' },
  ])
  assert.deepEqual(previewParts('No link here.'), [{ text: 'No link here.' }])
})

test('anything the API says that is not a signal reads as closed', () => {
  assert.equal(isSignal(CLOSED), true)
  assert.equal(isSignal({ open: true, drafts: false, entries: [{ id: POST, postedAt: '2026-12-20T09:00:00Z', updates: 0, lastUpdateAt: null }] }), true)
  assert.equal(isSignal(null), false)
  assert.equal(isSignal({ open: 'yes', drafts: false, entries: [] }), false)
  assert.equal(isSignal({ open: true, drafts: false }), false)
  assert.equal(isSignal({ open: true, drafts: false, entries: [{ id: POST }] }), false)
})
