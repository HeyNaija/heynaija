import assert from 'node:assert/strict'
import { test } from 'node:test'
import { contentsList, locateQuote, QUOTE_MAX, SOURCES, sourceById, unitBySlug, unitWithNeighbours } from './sources.js'

// Keke's sources (docs/adr/0032): the copy of the Constitution in the repository, and the quotation check.
const constitution = sourceById('constitution')!
const s134 = unitBySlug(constitution, '134')!

test('the Constitution: every section and schedule part once, each with words, and the tables left out', () => {
  assert.equal(SOURCES.length, 1)
  assert.equal(constitution.title, 'Constitution of the Federal Republic of Nigeria 1999')
  assert.equal(constitution.units.length, 368)
  assert.equal(new Set(constitution.units.map((u) => u.slug.toLowerCase())).size, 368)
  for (const u of constitution.units) {
    assert.ok(u.text.trim().length >= 40, `${u.ref} has words`)
    assert.ok(u.title && u.cite, `${u.ref} has a title and a citation`)
    assert.match(u.slug, /^[A-Za-z0-9-]+$/, `${u.ref}: a slug safe in an address`)
  }
  for (const n of [1, 9, 134, 291, 320]) assert.ok(unitBySlug(constitution, String(n)), `section ${n}`)
  assert.deepEqual(constitution.omitted, ['First Schedule'])
  assert.equal(constitution.units.some((u) => u.ref.startsWith('Schedule 1')), false)
  // Not yet compared with the originals by a person: the pages say so until it is.
  assert.equal(constitution.checked, null)
})

test('a unit is found by its slug in any case, with its neighbours', () => {
  assert.equal(unitBySlug(constitution, '254c')!.ref, '254C')
  assert.equal(unitBySlug(constitution, 'SCHEDULE-3-PART-I-F')!.cite, 'the Third Schedule, Part I, F')
  assert.equal(unitBySlug(constitution, '999'), null)
  const found = unitWithNeighbours(constitution, '134')!
  assert.deepEqual([found.prev!.slug, found.unit.slug, found.next!.slug], ['133', '134', '135'])
  assert.equal(unitWithNeighbours(constitution, 'preamble')!.prev, null)
})

test('the words are the law as corrected: a slip the edition printed is not in the copy', () => {
  // The edition prints "cast at the election each of"; the 1999 print has "in each of".
  assert.match(s134.text, /not less than one-quarter of the votes cast at the election in each of at least two-thirds of all the States/)
  // Section 291 as the Fifth Alteration (No. 37) Act, 2023 replaced it.
  assert.match(unitBySlug(constitution, '291')!.text, /any of the superior courts of record[\s\S]*cease to hold office when he attains the age of seventy years/)
  // A schedule paragraph's title is kept beside its words, not in them.
  const code = unitBySlug(constitution, 'schedule-5-part-i')!
  assert.equal(code.paragraphTitles!['1'], 'Conflict of interest with duty')
  assert.match(code.text, /\n1\. A public officer shall not put himself in a position/)
})

test('the contents list for the first step: one line a unit, under its heading', () => {
  const list = contentsList(constitution)
  assert.match(list, /# Chapter VI: The Executive > Part I: Federal Executive > A - The President of the Federation\n130 \| /)
  assert.match(list, /\n134 \| Election: two or more Presidential candidates\n/)
  assert.match(list, /\nschedule-2-part-i \| Exclusive Legislative List\n/)
  assert.match(list, /\nschedule-2-part-ii-d \| Collection of taxes \(holds: Correctional Services\)\n/)
  assert.equal(list.split('\n').filter((l) => !l.startsWith('#')).length, 368)
  assert.ok(list.length < 30_000, 'small enough to send with every question')
})

test('the quotation check: the passage comes back in the source’s own words', () => {
  const real = 'he has not less than one-quarter of the votes cast at the election in each of at least two-thirds of all the States in the Federation and the Federal Capital Territory, Abuja'
  assert.equal(locateQuote(s134.text, real), `${real}.`)
  // Spacing, line breaks, capitals, punctuation and the style of quotation marks do not matter.
  assert.equal(locateQuote(s134.text, real.toUpperCase().replace(/,/g, '').replace(/ /g, '\n ')), `${real}.`)
  assert.equal(locateQuote('(2) In this section, “cause” includes any matter before the court.', '"cause" includes any matter before the court'), '“cause” includes any matter before the court.')
  // A label at the start is kept with its bracket.
  assert.match(locateQuote(s134.text, '(1) A candidate for an election to the office of President shall be deemed to have been duly elected')!, /^\(1\) A candidate/)
})

test('the quotation check fails: a changed word, words from elsewhere, part of a word, too short or too long', () => {
  assert.equal(locateQuote(s134.text, 'he has not less than one-third of the votes cast at the election in each of at least two-thirds of all the States'), null)
  assert.equal(locateQuote(s134.text, 'he has the highest number of votes ... in each of at least two-thirds of all the States'), null)
  assert.equal(locateQuote(s134.text, 'A person shall be qualified for election to the office of President if he is a citizen of Nigeria by birth'), null)
  assert.equal(locateQuote(s134.text, 'andidate for an election to the office of President shall be deemed'), null)
  assert.equal(locateQuote(s134.text, 'the majority of votes'), null)
  assert.equal(locateQuote(s134.text, s134.text.slice(0, QUOTE_MAX + 200)), null)
  assert.equal(locateQuote(s134.text, '   '), null)
})
