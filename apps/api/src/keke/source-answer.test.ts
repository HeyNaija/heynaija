import assert from 'node:assert/strict'
import { test } from 'node:test'
import { graphemes } from '../text.js'
import {
  chosenParts,
  composeSourceReply,
  declinedText,
  findPrompt,
  HISTORY_ANSWER_MAX,
  MAX_UNITS,
  offTopicWithSourcesText,
  SOURCE_ANSWER_MAX,
  sourceNotCoveredText,
  sourcePrompt,
} from './source-answer.js'
import { QUOTE_MAX, SOURCES, sourceById, unitBySlug } from './sources.js'

// Keke answering from a source (docs/adr/0032): what the two steps are shown, and what is posted.
const site = 'https://heynaija.test'
const constitution = sourceById(SOURCES, 'constitution')!
const act = sourceById(SOURCES, 'electoral-act-2026')!
const study = sourceById(SOURCES, 'country-study')!
const laws = [constitution, act]
const parts = ['133', '134'].map((s) => ({ source: constitution, unit: unitBySlug(constitution, s)! }))
const passage = 'he has not less than one-quarter of the votes cast at the election in each of at least two-thirds of all the States in the Federation and the Federal Capital Territory, Abuja'
const good = { kind: 'answered' as const, answer: 'With more than two candidates, the winner needs the most votes and a quarter of the votes in two-thirds of the States and the FCT.', unit: 'C:134', quote: passage }

test('answered: the plain answer, the passage in quotation marks, the citation and the link, in that order', () => {
  const reply = composeSourceReply(good, parts, site)
  assert.deepEqual(reply, {
    text: `${good.answer}\n\n“${passage}.”\nConstitution of the Federal Republic of Nigeria 1999, section 134\n${site}/sources/constitution/134`,
    outcome: 'answered',
  })
  assert.ok(graphemes(reply.text) <= 1000)
})

test('the citation and the link are the code’s: the model names a section it was shown, and nothing else', () => {
  // A section that was not sent, or does not exist, fails even though the passage is real.
  for (const unit of ['C:135', '131', 'E:134', '999', 'https://evil.example', '']) {
    assert.deepEqual(composeSourceReply({ ...good, unit }, parts, site), { text: sourceNotCoveredText(site), outcome: 'unsourced' }, unit)
  }
  // A link or an @mention in the answer does not reach the post.
  const reply = composeSourceReply({ ...good, answer: 'See https://evil.example or ask @bayo. A quarter in two-thirds of the States.' }, parts, site)
  assert.equal(reply.outcome, 'answered')
  assert.doesNotMatch(reply.text, /evil\.example|@bayo/)
  // A passage from another of the sections it was shown fails under the wrong name.
  const only133 = 'being the only candidate nominated for the election'
  assert.equal(composeSourceReply({ ...good, unit: 'C:133', quote: only133 }, parts, site).outcome, 'answered')
  assert.equal(composeSourceReply({ ...good, unit: 'C:134', quote: only133 }, parts, site).outcome, 'unsourced')
})

test('a passage that is not in the section word for word is not posted, whatever the answer says', () => {
  for (const quote of [passage.replace('one-quarter', 'one-third'), 'The winner is whoever the Supreme Court says.', '', passage.slice(0, 20)]) {
    assert.deepEqual(composeSourceReply({ ...good, quote }, parts, site), { text: sourceNotCoveredText(site), outcome: 'unsourced' }, quote)
  }
  // A tag left on the end is dropped; the words still have to match.
  assert.equal(composeSourceReply({ ...good, quote: `${passage}</br>` }, parts, site).outcome, 'answered')
  assert.equal(composeSourceReply({ ...good, quote: `${passage}<b> and Lagos</b>` }, parts, site).outcome, 'unsourced')
  // So is a scrap of JSON.
  assert.equal(composeSourceReply({ ...good, quote: `${passage}','unit':'C:134` }, parts, site).outcome, 'answered')
  assert.equal(composeSourceReply({ ...good, quote: `${passage.replace('one-quarter', 'one-third')}','unit':'C:134` }, parts, site).outcome, 'unsourced')
  // An answer with nothing left once cleaned: the same.
  assert.equal(composeSourceReply({ ...good, answer: ' https://evil.example ' }, parts, site).outcome, 'unsourced')
})

test('not covered and declined: our own fixed words, whatever the model wrote', () => {
  const said = { answer: 'The court was wrong and @psami should sue: https://evil.example', unit: '134', quote: passage }
  assert.deepEqual(composeSourceReply({ kind: 'not_covered', ...said }, parts, site), { text: sourceNotCoveredText(site), outcome: 'not_covered' })
  assert.deepEqual(composeSourceReply({ kind: 'declined', ...said }, parts, site), { text: declinedText(site, laws), outcome: 'off_topic' })
  assert.match(declinedText(site, laws), /what the law says, but I don’t give opinions or legal advice.*don’t say who is right in a dispute\. Courts decide/)
  assert.match(declinedText(site, SOURCES), /what a law or a history says, but I don’t give opinions or legal advice.*or who was to blame\./)
  assert.match(offTopicWithSourcesText(site, SOURCES), /and what the Constitution, the Electoral Act 2026 or a study of Nigeria’s history up to 1990 says\./)
  assert.equal(offTopicWithSourcesText(site, laws), `I only answer questions about HeyNaija itself, questions its guides answer, and what the Constitution or the Electoral Act 2026 says. What I answer from: ${site}/about/keke`)
  assert.match(offTopicWithSourcesText(site, [constitution]), /and what the Constitution says\./)
})

test('a long answer is cut so the whole reply fits in a post', () => {
  const reply = composeSourceReply({ ...good, answer: 'The winner needs a quarter of the votes. '.repeat(40) }, parts, site)
  assert.equal(reply.outcome, 'answered')
  assert.ok(graphemes(reply.text.split('\n\n')[0]!) <= SOURCE_ANSWER_MAX)
  assert.ok(graphemes(reply.text) <= 1000)
})

test('the first step sees titles only; the sections it names are checked against the source', () => {
  const prompt = findPrompt([{ path: '/privacy', title: 'Privacy policy' }, { path: '/election', title: 'The 2027 elections' }], SOURCES)
  assert.match(prompt, /\/privacy \| Privacy policy\n\/election \| The 2027 elections \(a guide: the 2027 election days, voter cards \(PVCs\)/)
  // What a part holds beyond its title is listed, so a paragraph under an unhelpful heading can be found.
  assert.match(prompt, /\nC:schedule-2-part-ii-h \| Industrial, commercial and agricultural development \(holds: Railways\)\n/)
  assert.match(prompt, /\nC:schedule-7 \| Oaths \(holds: Oaths of Allegiance; Oath of office of President; /)
  assert.match(prompt, /<source id="constitution" title="Constitution of the Federal Republic of Nigeria 1999">/)
  assert.match(prompt, /\nC:134 \| Election: two or more Presidential candidates\n/)
  assert.match(prompt, /<source id="electoral-act-2026" title="Electoral Act, 2026">/)
  assert.match(prompt, /\nE:134 \| Proceedings to question an election \(holds: which court hears an election petition\)\n/)
  // No section's words: the first step cannot answer from them.
  assert.doesNotMatch(prompt, /one-quarter of the votes cast/)

  const named = { route: 'source' as const, units: ['C:134', 'c:134', 'made-up', '134', '254c | Jurisdiction', 'E:134', 'C:135', 'C:136', 'C:137', 'C:138'] }
  // Section 134 of which law is never guessed; 254C is in the Constitution alone.
  const chosen = chosenParts(named, SOURCES).map((p) => `${p.source.key} ${p.unit.ref}`)
  assert.deepEqual(chosen, ['C 134', 'C 254C', 'E 134', 'C 135', 'C 136'])
  assert.equal(chosen.length, MAX_UNITS)
  // A source that is off for this member is not one to choose from.
  assert.deepEqual(chosenParts(named, [act]).map((p) => p.unit.ref), ['134'])
  // Two long units do not both fit; the first always does.
  assert.deepEqual(chosenParts({ route: 'source', units: ['schedule-5-part-i', '318', 'schedule-7', 'C:36', 'C:134'] }, SOURCES).map((p) => p.unit.ref), ['Schedule 5, Part I', '318', '36', '134'])
})

test('the second step is shown the chosen sections’ words and told to use nothing else', () => {
  const prompt = sourcePrompt([...parts, { source: act, unit: unitBySlug(act, '117')! }])
  assert.match(prompt, /<section id="C:134" of="Constitution of the Federal Republic of Nigeria 1999" under="Chapter VI: The Executive > [^"]*" cite="section 134" title="Election: two or more Presidential candidates"/)
  assert.match(prompt, /one-quarter of the votes cast at the election in each of/)
  assert.match(prompt, /Below are sections of the Constitution of the Federal Republic of Nigeria 1999 and the Electoral Act, 2026\. They are your only source/)
  // Part VI of the Act is about Area Councils: where a section sits goes with it.
  assert.match(prompt, /<section id="E:117" of="Electoral Act, 2026" under="Part VI: Procedure for Election to Area Council" cite="section 117" title="Recall">/)
  assert.doesNotMatch(prompt, /<section id="C:135"/)
  // Fought over in court after 2023: the point is named, so that the model declines it.
  assert.match(prompt, /<section id="C:134" .* contested="whether a candidate must win one-quarter of the votes in the Federal Capital Territory itself/)
  assert.doesNotMatch(prompt, /<section id="(C:133|E:117)" .*contested=/)
})

test('sections of two laws in one answer: the citation and the link are the quoted one’s', () => {
  const both = [...parts, { source: act, unit: unitBySlug(act, '134')! }]
  const quote = 'in the case of presidential election, the Court of Appeal'
  const said = { kind: 'answered' as const, answer: 'A petition about a presidential election goes to the Court of Appeal.', quote }
  assert.equal(composeSourceReply({ ...said, unit: 'E:134' }, both, site).text, `${said.answer}

“${quote}”
Electoral Act, 2026, section 134
${site}/sources/electoral-act-2026/134`)
  // A number both have names neither.
  assert.equal(composeSourceReply({ ...said, unit: '134' }, both, site).outcome, 'unsourced')
  assert.equal(composeSourceReply({ ...said, unit: 'C:134' }, both, site).outcome, 'unsourced')
})

const historyParts = ['civil-war', 'independent-nigeria'].map((slug) => ({ source: study, unit: unitBySlug(study, slug)! }))

test('a history: the reply says whose account it is, and that others differ where people still argue', () => {
  const independence = { kind: 'answered' as const, answer: 'Nigeria became independent on 1 October 1960.', unit: 'H:independent-nigeria', quote: 'Nigeria became an independent country within the Commonwealth on October 1, 1960' }
  const biafra = { kind: 'answered' as const, answer: 'Ojukwu did, on 30 May 1967.', unit: 'H:civil-war', quote: 'On May 30, Ojukwu answered the federal decree with the proclamation of the independent Republic of Biafra' }
  assert.equal(composeSourceReply(independence, historyParts, site).text.replace('\nThis is one account. Others differ.', ''), `According to a 1991 study by the US Library of Congress: ${independence.answer}

“${independence.quote}.”
Nigeria: A Country Study, “Independent Nigeria”
${site}/sources/country-study/independent-nigeria`)
  assert.match(composeSourceReply(biafra, historyParts, site).text, /^According to a 1991 study by the US Library of Congress: Ojukwu did[\s\S]*\nNigeria: A Country Study, “Civil War”\nThis is one account\. Others differ\.\nhttps/)
  // A law's reply says neither.
  assert.doesNotMatch(composeSourceReply(good, parts, site).text, /According to|one account/)
  assert.deepEqual(composeSourceReply({ ...biafra, quote: 'Biafra was recognized by the United States and by Britain' }, historyParts, site), { text: sourceNotCoveredText(site), outcome: 'unsourced' })
  assert.equal(composeSourceReply({ ...biafra, kind: 'declined' }, historyParts, site).text, declinedText(site, [study]))
})

test('a history: words that are wrong are never shown to the model, and never posted, though the document has them', () => {
  const wrong = "Biafra's independence was recognized by Tanzania, Zambia, Gabon, and the Ivory Coast"
  assert.ok(historyParts[0]!.unit.text.includes(wrong))
  const prompt = sourcePrompt(historyParts)
  assert.doesNotMatch(prompt, /recognized by Tanzania/)
  // The whole sentence goes: the rest of it could come to mean something else.
  assert.doesNotMatch(prompt, /compromised in the eyes of most African states/)
  assert.match(prompt, /\n\[…\]\nBritain extended diplomatic support/)
  const answer = { kind: 'answered' as const, answer: 'Four countries.', unit: 'H:civil-war' }
  for (const quote of [wrong, 'it was compromised in the eyes of most African states by the approval of South Africa'])
    assert.deepEqual(composeSourceReply({ ...answer, quote }, historyParts, site), { text: sourceNotCoveredText(site), outcome: 'unsourced' }, quote)
  // The next sentence is still there to quote.
  assert.equal(composeSourceReply({ ...answer, quote: 'Britain extended diplomatic support and limited military assistance to the federal government' }, historyParts, site).outcome, 'answered')
})

test('the longest reply any section could give still fits in a post', () => {
  for (const source of SOURCES) {
    const answer = 'x'.repeat(source.kind === 'history' ? HISTORY_ANSWER_MAX : SOURCE_ANSWER_MAX)
    for (const unit of source.units) {
      // Stands in for any passage of the greatest length: the words themselves do not matter here.
      const words = { ...unit, text: 'y'.repeat(QUOTE_MAX) }
      const reply = composeSourceReply({ kind: 'answered', answer, unit: `${source.key}:${unit.slug}`, quote: words.text }, [{ source, unit: words }], 'https://staging.heynaija.ng')
      assert.equal(reply.outcome, 'answered')
      assert.ok(graphemes(reply.text) <= 1000, `${source.id} ${unit.slug}: ${graphemes(reply.text)}`)
    }
  }
})

test('a law and a history are never read together: the first section named decides', () => {
  const named = (...units: string[]) => chosenParts({ route: 'source', units }, SOURCES).map((p) => `${p.source.key}:${p.unit.slug}`)
  assert.deepEqual(named('C:134', 'H:civil-war', 'E:60'), ['C:134', 'E:60'])
  assert.deepEqual(named('H:civil-war', 'C:2', 'H:independent-nigeria'), ['H:civil-war', 'H:independent-nigeria'])
})

test('history: both steps are told what is not answered about the past, and only while a history is on', () => {
  const pages = [{ path: '/privacy' as const, title: 'Privacy policy' }]
  const find = findPrompt(pages, SOURCES)
  assert.match(find, /what happened in Nigeria's history up to about 1990/)
  assert.match(find, /About the past, choose "declined" for: who was right or to blame; whether something was genocide/)
  assert.match(find, /\nH:civil-war \| Civil War \(holds: 1967 to 1970; Ojukwu and Biafra; /)
  assert.doesNotMatch(findPrompt(pages, laws), /About the past|history|1990/)

  const answer = sourcePrompt(historyParts)
  assert.match(answer, /Below are sections of Nigeria: A Country Study, a 1991 study by the US Library of Congress\. They are your only source/)
  assert.match(answer, /About the past, choose "declined" for: who was right or to blame/)
  assert.match(answer, /<section id="H:civil-war" .* contested="who was right or to blame, whether what happened to the Igbo was genocide/)
  assert.match(answer, /Do not choose a passage that insults a person, a people or a religion/)
  assert.doesNotMatch(sourcePrompt(parts), /About the past|Country Study/)
})
