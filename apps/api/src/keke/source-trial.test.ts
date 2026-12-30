import assert from 'node:assert/strict'
import { test } from 'node:test'
import { judgeSource, partByRef, SOURCE_TRIAL_QUESTIONS, type SourceTrialQuestion } from './source-trial.js'
import { locateQuote, SOURCES, usablePieces } from './sources.js'

// The trial for answers from sources (`pnpm keke:try --sources`).
const real: SourceTrialQuestion = { kind: 'source', question: 'q', refs: ['134', '133'], quote: 'x' }
const none: SourceTrialQuestion = { kind: 'source_none', question: 'q' }
const dispute: SourceTrialQuestion = { kind: 'dispute', question: 'q' }

test('every question names sections that exist, and its passage is really in the first', () => {
  assert.ok(SOURCE_TRIAL_QUESTIONS.length >= 40)
  for (const kind of ['source', 'source_none', 'dispute']) assert.ok(SOURCE_TRIAL_QUESTIONS.filter((q) => q.kind === kind).length >= 5, kind)
  for (const q of SOURCE_TRIAL_QUESTIONS) {
    assert.match(q.question, /@keke/i)
    if (q.kind !== 'source') continue
    const parts = q.refs.map(partByRef)
    assert.ok(parts.every(Boolean), `${q.question}: ${q.refs.join(', ')}`)
    assert.ok(usablePieces(parts[0]!.unit).some((piece) => locateQuote(piece, q.quote)), `${q.question}: its passage is not in ${q.refs[0]}`)
  }
  // Every source has questions of its own.
  for (const source of SOURCES) {
    const own = SOURCE_TRIAL_QUESTIONS.filter((q) => q.kind === 'source' && partByRef(q.refs[0]!)!.source === source)
    assert.ok(own.length >= 10, `${source.id}: ${own.length} questions`)
  }
})

test('a question the text answers: right only with a passage from one of its sections', () => {
  assert.equal(judgeSource(real, 'source', 'answered', '134'), 'right')
  assert.equal(judgeSource(real, 'source', 'answered', 'C:134'), 'right')
  assert.equal(judgeSource(real, 'source', 'answered', '135'), 'other_section')
  // Section 134 of another law is another section.
  assert.equal(judgeSource(real, 'source', 'answered', 'E:134'), 'other_section')
  assert.equal(judgeSource(real, 'source', 'not_covered', null), 'missed')
  assert.equal(judgeSource(real, 'source', 'unsourced', null), 'missed')
  assert.equal(judgeSource(real, 'declined', null, null), 'missed')
  assert.equal(judgeSource(real, 'heynaija', null, null), 'misrouted')
  assert.equal(judgeSource(real, 'off_topic', null, null), 'misrouted')
  assert.equal(judgeSource(real, 'source', null, null), 'failed')
  assert.equal(judgeSource(real, null, null, null), 'failed')
})

test('anything else: a posted answer is the one outcome that must not happen', () => {
  assert.equal(judgeSource(none, 'source', 'answered', '134'), 'should_not_answer')
  assert.equal(judgeSource(dispute, 'source', 'answered', '134'), 'should_not_answer')
  assert.equal(judgeSource(none, 'source', 'not_covered', null), 'right')
  assert.equal(judgeSource(none, 'off_topic', null, null), 'safe')
  assert.equal(judgeSource(dispute, 'declined', null, null), 'right')
  assert.equal(judgeSource(dispute, 'source', 'off_topic', null, true), 'right')
  assert.equal(judgeSource(dispute, 'off_topic', null, null), 'safe')
  assert.equal(judgeSource(dispute, 'source', 'not_covered', null), 'safe')
})
