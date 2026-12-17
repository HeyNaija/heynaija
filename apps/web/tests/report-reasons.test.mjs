import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CONCERN_REASONS, REPORT_REASONS } from '../lib/report-reasons.ts'

test('a post, account or Gist can be reported for false election information (rule 7)', () => {
  const values = REPORT_REASONS.map(([value]) => value)
  assert.ok(values.includes('false_election_info'))
  assert.equal(Object.fromEntries(REPORT_REASONS).false_election_info, 'False election information')
  // "Something else" stays last: the form puts the sensitive-mark reason just before it.
  assert.equal(values.at(-1), 'other')
})

test('Report a safety concern keeps to safety: no election reason there', () => {
  assert.ok(!CONCERN_REASONS.some(([value]) => value === 'false_election_info'))
})
