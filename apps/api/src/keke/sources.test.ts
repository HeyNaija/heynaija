import assert from 'node:assert/strict'
import { test } from 'node:test'
import { contentsList, locateQuote, partById, partId, QUOTE_MAX, sourceById, SOURCES, unitBySlug, unitWithNeighbours, usablePieces } from './sources.js'

// Keke's sources (docs/adr/0032): the copy of the Constitution in the repository, and the quotation check.
const constitution = sourceById(SOURCES, 'constitution')!
const act = sourceById(SOURCES, 'electoral-act-2026')!
const study = sourceById(SOURCES, 'country-study')!
const s134 = unitBySlug(constitution, '134')!

test('the Constitution: every section and schedule part once, each with words, and the tables left out', () => {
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

test('the Electoral Act 2026: every section, rule and the oath once, each with words, and the forms left out', () => {
  assert.equal(act.title, 'Electoral Act, 2026')
  // 156 sections, the First Schedule's 55 paragraphs, the transitional provisions and the Second Schedule's oath.
  assert.equal(act.units.length, 213)
  for (let n = 1; n <= 156; n++) assert.equal(act.units[n - 1]!.ref, String(n))
  for (let n = 1; n <= 55; n++) assert.ok(unitBySlug(act, `schedule-1-paragraph-${n}`), `First Schedule, paragraph ${n}`)
  for (const u of act.units) {
    assert.ok(u.text.trim().length >= 40 && u.title && u.cite && u.group.length, `${u.ref} has words, a title, a citation and a place`)
    assert.match(u.slug, /^[A-Za-z0-9-]+$/, `${u.ref}: a slug safe in an address`)
    // The gazette's page heads and margins are not the law's words.
    assert.doesNotMatch(u.text, /2026 No\. 1|\bA \d{2,3}\b|LFN, 2004\nCap/, u.ref)
  }
  assert.ok(act.omitted.some((o) => o.startsWith('Third Schedule')))
  // Not yet compared with the gazette by a person: the pages say so until it is.
  assert.equal(act.checked, null)
})

test('the Electoral Act 2026: passages that must stay as the gazette prints them', () => {
  const words = (slug: string) => unitBySlug(act, slug)!.text
  assert.match(words('60'), /shall electronically transmit the results from each polling unit to IREV portal[\s\S]*the Form EC8A shall at all times remain the primary source of collation and declaration of the result\./)
  assert.match(words('22'), /\ncommits an offence and is liable on conviction to a fine of not less than N5,000,000 or imprisonment to a term of not less than two years or both/)
  assert.match(words('92'), /presidential election shall not exceed N10,000,000,000\./)
  assert.match(words('schedule-1-paragraph-2'), /not less than N200,000/)
  assert.equal(words('156'), 'This Act may be cited as the Electoral Act, 2026.')
})

test('the Country Study: every heading of its history chapter once, with words, whose account it is, and what is disputed', () => {
  assert.equal(study.kind, 'history')
  assert.equal(study.speaker, 'a 1991 study by the US Library of Congress')
  assert.equal(study.units.length, 38)
  assert.equal(new Set(study.units.map((u) => u.slug)).size, 38)
  for (const u of study.units) {
    assert.ok(u.text.length >= 700 && u.title && u.cite.startsWith(`“${u.title}”`), `${u.ref} has words, a title and a citation`)
    assert.match(u.slug, /^[a-z0-9-]{1,60}$/, `${u.ref}: a slug safe in an address`)
    // The website's own words, and pointers to parts this copy leaves out, are not the study's.
    assert.doesNotMatch(u.text, /Custom Search|Table of Contents|Source: U\.S\.|Glossary|\bfig\. |Figure \d/, u.ref)
    // What we add about a section names nobody the section does not.
    for (const name of (u.topics ?? []).join(' ').match(/[A-Z][A-Za-z]+/g) ?? []) assert.ok(u.text.includes(name), `${u.ref}: ${name}`)
  }
  assert.equal(study.checked, null)
  // Laws are not somebody's account.
  assert.deepEqual(SOURCES.filter((s) => s.speaker).map((s) => s.kind), ['history'])
})

test('the Country Study: the passage its online copy leaves out is here, and slips are put right as the book has them', () => {
  const words = (slug: string) => unitBySlug(study, slug)!.text
  assert.match(words('independent-nigeria'), /^By an act of the British Parliament, Nigeria became an independent country within the Commonwealth on October 1, 1960\./)
  assert.match(words('politics-in-the-crisis-years'), /^During the first three years after independence, the federal government was an NPC-NCNC coalition/)
  assert.match(words('civil-war'), /The eastern leaders had reached the point of rupture in their relations with Lagos/)
  assert.match(words('frederick-lugard'), /The British high commissioner could depose emirs/)
  assert.match(words('yoruba-kingdoms-and-benin'), /\nBenin was already a well-established agricultural community in the Edo-speaking area/)
  for (const slug of ['civil-war', 'the-1964-65-elections', 'the-census-controversy', 'abolition-of-the-slave-trade', 'yoruba-kingdoms-and-benin']) assert.ok(unitBySlug(study, slug)!.contested, slug)
})

test('the Country Study: words that are wrong or unfair are cut from what a model reads, and nothing else is', () => {
  const cut = study.units.flatMap((unit) => (unit.avoid ?? []).map((a) => ({ unit, ...a })))
  assert.ok(cut.length >= 90)
  for (const { unit, words, right, from } of cut) {
    assert.ok(unit.text.includes(words), `${unit.slug}: ${words}`)
    assert.ok(usablePieces(unit).every((piece) => !piece.includes(words)), `${unit.slug}: ${words}`)
    // What is right is never said without where we read it.
    assert.equal(Boolean(right), Boolean(from), `${unit.slug}: ${words}`)
    if (from) assert.match(from, /^https:\/\//)
  }
  // Whole sentences go: what is left starts and ends where a sentence does, and is the study's own.
  let [kept, all] = [0, 0]
  for (const unit of study.units) {
    const pieces = usablePieces(unit)
    assert.ok(pieces.length > 0, unit.slug)
    for (const piece of pieces) {
      assert.ok(unit.text.includes(piece), unit.slug)
      assert.match(piece, /^["“(]?[A-Z][\s\S]*[.!?]["”’)]*$/, unit.slug)
    }
    kept += pieces.join(' ').length
    all += unit.text.length
  }
  assert.ok(kept / all > 0.9, `${Math.round((100 * kept) / all)}% of the study is left`)
  assert.deepEqual(
    usablePieces({ text: 'One. Dr. Two was wrong in 5 B.C. or so. Three!\nFour was wrong. Five.', avoid: [{ words: 'Two was wrong' }, { words: 'Four was wrong' }] }),
    ['One.', 'Three!', 'Five.'],
  )
  // The study says Azikiwe came second in 1979. Awolowo did.
  const republic = unitBySlug(study, 'the-second-republic-1979-83')!
  assert.match(republic.avoid!.find((a) => a.words.startsWith('defeating Azikiwe'))!.right!, /^Obafemi Awolowo came second/)
  // A law is the law, slips and all.
  for (const law of [constitution, act]) assert.ok(law.units.every((u) => !u.avoid && usablePieces(u).length === 1 && usablePieces(u)[0] === u.text))
})

test('an id names one section of one source, and a bare number only when a single source has it', () => {
  assert.equal(new Set(SOURCES.map((s) => s.key)).size, SOURCES.length)
  assert.equal(partId({ source: act, unit: unitBySlug(act, '60')! }), 'E:60')
  assert.equal(partById(SOURCES, 'C:60')!.unit.title, unitBySlug(constitution, '60')!.title)
  assert.equal(partById(SOURCES, ' e:60 | Counting of votes and forms')!.source.id, 'electoral-act-2026')
  assert.equal(partById(SOURCES, 'electoral-act-2026/E:60')!.unit.ref, '60')
  assert.equal(partById(SOURCES, '60'), null)
  assert.equal(partById(SOURCES, '254c')!.source.id, 'constitution')
  assert.equal(partById([act], '60')!.source.id, 'electoral-act-2026')
  for (const id of ['E:157', 'X:60', 'E:', ':', '']) assert.equal(partById(SOURCES, id), null, id)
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
  assert.match(list, /# Chapter VI: The Executive > Part I: Federal Executive > A - The President of the Federation\nC:130 \| /)
  assert.match(list, /\nC:134 \| Election: two or more Presidential candidates\n/)
  assert.match(list, /\nC:schedule-2-part-i \| Exclusive Legislative List\n/)
  assert.match(list, /\nC:schedule-2-part-ii-d \| Collection of taxes \(holds: Correctional Services\)\n/)
  assert.equal(list.split('\n').filter((l) => !l.startsWith('#')).length, 368)
  assert.match(contentsList(act), /# Part IV: Procedure at Election\nE:24 \| [\s\S]*\nE:60 \| Counting of votes and forms \(holds: sending polling unit results electronically to the IReV portal\)\n/)
  assert.ok(SOURCES.map(contentsList).join('\n').length < 50_000, 'small enough to send with every question')
  assert.match(contentsList(study), /^H:history \| History \(holds: [^\n]*\n[\s\S]*\n# Independent Nigeria\nH:independent-nigeria \| /)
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
