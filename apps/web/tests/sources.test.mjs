import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  anchorFor,
  calendarDay,
  contentsTree,
  isSourceContents,
  isSourceParam,
  isSourceSummary,
  isUnitPage,
  noteText,
  siteName,
  slips,
  textLines,
  unitHeading,
  unitKind,
  unitLine,
} from '../lib/sources.ts'

// Real units of the Constitution, copied unchanged from the file the API serves.
const fixture = JSON.parse(readFileSync(new URL('./fixtures/constitution-units.json', import.meta.url), 'utf8'))
const unit = (slug) => fixture.units.find((u) => u.slug === slug)
const link = ({ slug, ref, cite, title, group }) => ({ slug, ref, cite, title, group })
const lineOf = (lines, start) => lines.find((l) => l.text.startsWith(start))

test('a unit is headed by its name and title, and listed in the contents by its number', () => {
  assert.equal(unitHeading(unit('134')), 'Section 134: Election: two or more Presidential candidates')
  assert.equal(unitLine(unit('134')), '134. Election: two or more Presidential candidates')
  assert.equal(unitLine(unit('254C')), '254C. Jurisdiction')
  // A schedule part is named from its citation, without "the".
  assert.equal(unitHeading(unit('schedule-3-part-i-c')), 'Third Schedule, Part I, C: Federal Character Commission')
  assert.equal(unitLine(unit('schedule-2-part-ii-a')), 'Second Schedule, Part II, A: Allocation of revenue, etc.')
  assert.equal(unitHeading(unit('schedule-4')), 'Fourth Schedule: Functions of a Local Government Council')
  // The Preamble's title and name are the same word, said once.
  assert.equal(unitHeading(unit('preamble')), 'Preamble')
  assert.equal(unitLine(unit('preamble')), 'Preamble')
  assert.equal(unitKind(unit('134')), 'section')
  assert.equal(unitKind(unit('schedule-4')), 'part')
})

// A history (apps/api/src/keke/sources/country-study.json): its sections are named by title, not by number.
const history = { ...fixture.source, id: 'country-study', kind: 'history', speaker: 'a 1991 study by the US Library of Congress', title: 'Nigeria: A Country Study', units: 38 }
const civilWar = {
  ref: 'Civil War',
  slug: 'civil-war',
  cite: '“Civil War”',
  title: 'Civil War',
  group: ['Independent Nigeria'],
  text: 'On May 30, Ojukwu answered the federal decree with the proclamation of the independent Republic of Biafra.\nInitially the FMG launched "police measures".',
  notes: [],
  corrected: 1,
  contested: 'who was right or to blame',
}

test('a section of a history is headed and listed by its title alone', () => {
  assert.equal(unitHeading(civilWar), 'Civil War')
  assert.equal(unitLine(civilWar), 'Civil War')
  assert.equal(unitHeading({ cite: '“Foreign Policy” (The Gowon Regime)', title: 'Foreign Policy' }), 'Foreign Policy')
  assert.equal(unitKind(civilWar), 'section')
  // Its paragraphs have no labels, so none is set in.
  assert.ok(textLines(civilWar.text).every((l) => l.level === 0 && !l.title))
})

test('the Electoral Act’s sections and rules are named as the Constitution’s are', () => {
  assert.equal(unitHeading({ cite: 'section 60', title: 'Counting of votes and forms' }), 'Section 60: Counting of votes and forms')
  assert.equal(unitHeading({ cite: 'the First Schedule, paragraph 2', title: 'Security for Costs' }), 'First Schedule, paragraph 2: Security for Costs')
  assert.equal(unitKind({ cite: 'the First Schedule, paragraph 2' }), 'part')
})

test('the text is shown exactly as it is, one entry a line', () => {
  for (const u of fixture.units) {
    const lines = textLines(u.text, u.paragraphTitles)
    assert.deepEqual(lines.map((l) => l.text), u.text.split('\n'), u.slug)
  }
})

test('sub-paragraphs are set in by their label: (1) not at all, (a) one step, (i) two', () => {
  const s134 = textLines(unit('134').text)
  assert.equal(lineOf(s134, '(1) A candidate').level, 0)
  assert.equal(lineOf(s134, '(a) he has the majority').level, 1)

  // (i) after (h) is the ninth letter; (i) under (a) or (k) is a numeral.
  const s4 = textLines(unit('schedule-4').text)
  assert.equal(lineOf(s4, '1. The main functions').level, 0)
  assert.equal(lineOf(s4, '(i) the economic development').level, 2)
  assert.equal(lineOf(s4, '(ii) proposals made').level, 2)
  assert.equal(lineOf(s4, '(b) collection of rates').level, 1)
  assert.equal(lineOf(s4, '(i) registration of all births').level, 1)
  assert.equal(lineOf(s4, '(k) control and regulation').level, 1)
  assert.equal(lineOf(s4, '(i) out-door advertising').level, 2)
  assert.equal(lineOf(s4, '(v) laundries').level, 2)

  const s254c = textLines(unit('254C').text)
  assert.equal(lineOf(s254c, '(i) connected with or related to child labour').level, 1)
  assert.equal(lineOf(s254c, '(i) collective agreement').level, 2)
  assert.equal(lineOf(s254c, '(v) trade union dispute').level, 2)
  assert.equal(lineOf(s254c, '(m) relating to').level, 1)
  // A line with no label, such as a proviso, is never set in.
  assert.equal(lineOf(s254c, 'Provided that').level, 0)

  // (via) and (vib), put in between (vi) and (vii), are numerals too.
  const e = textLines(unit('schedule-3-part-i-e').text)
  assert.equal(lineOf(e, '(via)').level, 2)
  assert.equal(lineOf(e, '(vib)').level, 2)
})

test("a schedule's paragraph titles go above the paragraph that starts with their number, once", () => {
  const c = unit('schedule-3-part-i-c')
  const lines = textLines(c.text, c.paragraphTitles)
  assert.deepEqual(
    lines.filter((l) => l.title).map((l) => [l.title, l.text.slice(0, 6)]),
    [
      ['Federal Character Commission', '7. (1)'],
      ['Duty of Board of Directors', '9. It '],
    ],
  )
  // Paragraph 8 has no title in the edition, and a section has none at all.
  assert.equal(lineOf(lines, '8. (1)').title, undefined)
  assert.ok(textLines(unit('134').text).every((l) => l.title === undefined))
})

test('the contents follow the document: each unit under its chapter, part and heading', () => {
  const tree = contentsTree(fixture.units.map(link))
  assert.deepEqual(tree[0], { unit: link(unit('preamble')) })

  const chapter6 = tree.find((item) => item.group?.title === 'Chapter VI: The Executive').group
  assert.equal(chapter6.id, 'chapter-vi-the-executive')
  const heading = chapter6.items[0].group.items[0].group
  assert.equal(heading.title, 'A - The President of the Federation')
  assert.equal(heading.id, anchorFor(unit('134').group))
  assert.deepEqual(heading.items.map((item) => item.unit.slug), ['132', '133', '134'])

  // Part III of the Second Schedule comes after its Part II, back at the schedule's own level.
  const second = tree.find((item) => item.group?.title === 'Second Schedule: Legislative Powers').group
  assert.deepEqual(
    second.items.map((item) => item.unit?.slug ?? item.group.title),
    ['schedule-2-part-i', 'Part II: Concurrent Legislative List', 'schedule-2-part-iii'],
  )

  // A path that comes round again later gets a place of its own, with an id of its own.
  const again = contentsTree([unit('1'), unit('134'), unit('1')].map(link))
  assert.deepEqual(again.map((item) => item.group.id), ['chapter-i-general-provisions', 'chapter-vi-the-executive', 'chapter-i-general-provisions-2'])
})

test("the edition's notes lose their square brackets and nothing else", () => {
  assert.equal(
    noteText(unit('134').notes[0]),
    'Section 134 (4) is altered by Constitution of the Federal Republic of Nigeria, 1999 (Fourth Alteration No.9) Act 2017',
  )
  assert.equal(
    noteText(unit('132').notes[0]),
    'Section 132 (1) and (2) are altered by Constitution of the Federal Republic of Nigeria, 1999 (First Alteration Act) 2010;',
  )
  assert.equal(noteText('No brackets here'), 'No brackets here')
})

test('days are written out, and anything else is left as it is', () => {
  assert.equal(calendarDay('2026-11-29'), '29 November 2026')
  assert.equal(calendarDay(unit('291').replacedBy.assented), '8 June 2023')
  assert.equal(calendarDay('soon'), 'soon')
  assert.equal(slips(1), '1 slip')
  assert.equal(slips(3), '3 slips')
})

test("only an answer of the API's shape becomes a page, and only a plain id or slug is asked about", () => {
  const source = fixture.source
  const page = { source, unit: unit('134'), prev: link(unit('133')), next: null }
  assert.ok(isSourceSummary(source))
  assert.ok(isUnitPage(page))
  assert.ok(isUnitPage({ ...page, unit: unit('291') }), 'replaced by a later Act')
  assert.ok(isUnitPage({ ...page, unit: unit('schedule-3-part-i-c') }), 'with paragraph titles')
  assert.ok(isSourceContents({ ...source, contents: fixture.units.map(link) }))
  assert.ok(isSourceSummary({ ...source, checked: { by: 'A checker', on: '2026-12-01' } }))

  assert.ok(isUnitPage({ ...page, source: history, unit: civilWar }), 'a history')
  assert.equal(isSourceSummary({ ...source, kind: 'poem' }), false)
  assert.equal(isUnitPage({ ...page, unit: { ...civilWar, contested: 1 } }), false)
  const avoid = [{ words: 'five jet trainers', right: 'They were not jets.', from: 'https://example.org/planes' }, { words: 'unfair words' }]
  assert.ok(isUnitPage({ ...page, source: history, unit: { ...civilWar, avoid } }), 'with mistakes we know of')
  assert.equal(isUnitPage({ ...page, unit: { ...civilWar, avoid: ['five jet trainers'] } }), false)
  assert.equal(isUnitPage({ ...page, unit: { ...civilWar, avoid: [{ ...avoid[0], from: 'not an address' }] } }), false)
  assert.equal(siteName('https://en.wikipedia.org/wiki/Biafra'), 'Wikipedia')
  assert.equal(siteName('https://www.wikipedia.org/'), 'Wikipedia')
  assert.equal(siteName('https://notwikipedia.org/wiki/Biafra'), 'notwikipedia.org', 'another site whose name ends the same')
  assert.equal(siteName('https://www.withinnigeria.com/2026/10/11/x/'), 'withinnigeria.com')

  assert.equal(isUnitPage({ ...page, unit: { ...unit('134'), text: undefined } }), false)
  assert.equal(isUnitPage({ ...page, unit: { ...unit('291'), replacedBy: { act: 'An Act' } } }), false)
  assert.equal(isUnitPage({ source, unit: unit('134') }), false, 'no prev or next')
  assert.equal(isSourceContents(source), false, 'no contents')
  assert.equal(isSourceSummary({ ...source, checked: 'yes' }), false)
  assert.equal(isSourceSummary(null), false)

  for (const ok of ['constitution', '134', '254C', 'schedule-3-part-i-f', 'preamble']) assert.ok(isSourceParam(ok), ok)
  for (const bad of ['', '..', '.', 'a/b', '-1', 'x y', '134%2F..', 'x'.repeat(101)]) assert.equal(isSourceParam(bad), false, bad)
})
