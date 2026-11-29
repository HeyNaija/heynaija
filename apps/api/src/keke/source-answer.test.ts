import assert from 'node:assert/strict'
import { test } from 'node:test'
import { graphemes } from '../text.js'
import {
  chosenUnits,
  composeSourceReply,
  declinedText,
  findPrompt,
  MAX_UNITS,
  offTopicWithSourcesText,
  SOURCE_ANSWER_MAX,
  sourceNotCoveredText,
  sourcePrompt,
} from './source-answer.js'
import { SOURCES, sourceById, unitBySlug } from './sources.js'

// Keke answering from a source (docs/adr/0032): what the two steps are shown, and what is posted.
const site = 'https://heynaija.test'
const constitution = sourceById('constitution')!
const units = ['133', '134'].map((s) => unitBySlug(constitution, s)!)
const passage = 'he has not less than one-quarter of the votes cast at the election in each of at least two-thirds of all the States in the Federation and the Federal Capital Territory, Abuja'
const good = { kind: 'answered' as const, answer: 'With more than two candidates, the winner needs the most votes and a quarter of the votes in two-thirds of the States and the FCT.', unit: '134', quote: passage }

test('answered: the plain answer, the passage in quotation marks, the citation and the link, in that order', () => {
  const reply = composeSourceReply(good, constitution, units, site)
  assert.deepEqual(reply, {
    text: `${good.answer}\n\n“${passage}.”\nConstitution of the Federal Republic of Nigeria 1999, section 134\n${site}/sources/constitution/134`,
    outcome: 'answered',
  })
  assert.ok(graphemes(reply.text) <= 1000)
})

test('the citation and the link are the code’s: the model names a section it was shown, and nothing else', () => {
  // A section that was not sent, or does not exist, fails even though the passage is real.
  for (const unit of ['135', '131', '999', 'https://evil.example', '']) {
    assert.deepEqual(composeSourceReply({ ...good, unit }, constitution, units, site), { text: sourceNotCoveredText(site), outcome: 'unsourced' }, unit)
  }
  // A link or an @mention in the answer does not reach the post.
  const reply = composeSourceReply({ ...good, answer: 'See https://evil.example or ask @bayo. A quarter in two-thirds of the States.' }, constitution, units, site)
  assert.equal(reply.outcome, 'answered')
  assert.doesNotMatch(reply.text, /evil\.example|@bayo/)
  // A passage from another of the sections it was shown fails under the wrong name.
  const only133 = 'being the only candidate nominated for the election'
  assert.equal(composeSourceReply({ ...good, unit: '133', quote: only133 }, constitution, units, site).outcome, 'answered')
  assert.equal(composeSourceReply({ ...good, unit: '134', quote: only133 }, constitution, units, site).outcome, 'unsourced')
})

test('a passage that is not in the section word for word is not posted, whatever the answer says', () => {
  for (const quote of [passage.replace('one-quarter', 'one-third'), 'The winner is whoever the Supreme Court says.', '', passage.slice(0, 20)]) {
    assert.deepEqual(composeSourceReply({ ...good, quote }, constitution, units, site), { text: sourceNotCoveredText(site), outcome: 'unsourced' }, quote)
  }
  // An answer with nothing left once cleaned: the same.
  assert.equal(composeSourceReply({ ...good, answer: ' https://evil.example ' }, constitution, units, site).outcome, 'unsourced')
})

test('not covered and declined: our own fixed words, whatever the model wrote', () => {
  const said = { answer: 'The court was wrong and @psami should sue: https://evil.example', unit: '134', quote: passage }
  assert.deepEqual(composeSourceReply({ kind: 'not_covered', ...said }, constitution, units, site), { text: sourceNotCoveredText(site), outcome: 'not_covered' })
  assert.deepEqual(composeSourceReply({ kind: 'declined', ...said }, constitution, units, site), { text: declinedText(site), outcome: 'off_topic' })
  assert.match(declinedText(site), /don’t give opinions or legal advice.*don’t say who is right in a dispute/)
  assert.equal(offTopicWithSourcesText(site, SOURCES), `I only answer questions about HeyNaija itself, questions its guides answer, and what the Constitution says. What I answer from: ${site}/about/keke`)
})

test('a long answer is cut so the whole reply fits in a post', () => {
  const reply = composeSourceReply({ ...good, answer: 'The winner needs a quarter of the votes. '.repeat(40) }, constitution, units, site)
  assert.equal(reply.outcome, 'answered')
  assert.ok(graphemes(reply.text.split('\n\n')[0]!) <= SOURCE_ANSWER_MAX)
  assert.ok(graphemes(reply.text) <= 1000)
})

test('the first step sees titles only; the sections it names are checked against the source', () => {
  const prompt = findPrompt([{ path: '/privacy', title: 'Privacy policy' }, { path: '/election', title: 'The 2027 elections' }], SOURCES)
  assert.match(prompt, /\/privacy \| Privacy policy\n\/election \| The 2027 elections \(a guide: the 2027 election days, voter cards \(PVCs\)/)
  // What a part holds beyond its title is listed, so a paragraph under an unhelpful heading can be found.
  assert.match(prompt, /\nschedule-2-part-ii-h \| Industrial, commercial and agricultural development \(holds: Railways\)\n/)
  assert.match(prompt, /\nschedule-7 \| Oaths \(holds: Oaths of Allegiance; Oath of office of President; /)
  assert.match(prompt, /<source id="constitution" title="Constitution of the Federal Republic of Nigeria 1999">/)
  assert.match(prompt, /\n134 \| Election: two or more Presidential candidates\n/)
  // No section's words: the first step cannot answer from them.
  assert.doesNotMatch(prompt, /one-quarter of the votes cast/)

  const named = { route: 'source' as const, units: ['134', '134', 'made-up', '254c | Jurisdiction', '133', '135', '136', '137', '138'] }
  assert.deepEqual(chosenUnits(named, constitution).map((u) => u.ref), ['134', '254C', '133', '135', '136'])
  assert.equal(chosenUnits(named, constitution).length, MAX_UNITS)
  // Two long units do not both fit; the first always does.
  assert.deepEqual(chosenUnits({ route: 'source', units: ['schedule-5-part-i', '318', 'schedule-7', '36', '134'] }, constitution).map((u) => u.ref), ['Schedule 5, Part I', '318', '36', '134'])
})

test('the second step is shown the chosen sections’ words and told to use nothing else', () => {
  const prompt = sourcePrompt(constitution, units)
  assert.match(prompt, /<section id="134" cite="section 134" title="Election: two or more Presidential candidates">/)
  assert.match(prompt, /one-quarter of the votes cast at the election in each of/)
  assert.match(prompt, /They are your only source/)
  assert.doesNotMatch(prompt, /<section id="135"/)
})
