import assert from 'node:assert/strict'
import { test } from 'node:test'
import { electionReportsFirst } from './election-days.js'

// Nigerian time is UTC+1 all year.
const wat = (s: string) => new Date(`${s}+01:00`)

test('false election information comes first from the quiet day before each polling day until results are in', () => {
  // Presidential: Friday 15 to Wednesday 20 January 2027.
  assert.equal(electionReportsFirst(wat('2027-01-14T23:59:59')), false)
  assert.equal(electionReportsFirst(wat('2027-01-15T00:00:00')), true)
  assert.equal(electionReportsFirst(wat('2027-01-16T12:00:00')), true)
  assert.equal(electionReportsFirst(wat('2027-01-20T23:59:59')), true)
  assert.equal(electionReportsFirst(wat('2027-01-21T00:00:00')), false)
  // Governorship: Friday 5 to Tuesday 9 February 2027.
  assert.equal(electionReportsFirst(wat('2027-02-04T23:59:59')), false)
  assert.equal(electionReportsFirst(wat('2027-02-05T00:00:00')), true)
  assert.equal(electionReportsFirst(wat('2027-02-09T23:59:59')), true)
  assert.equal(electionReportsFirst(wat('2027-02-10T00:00:00')), false)
})

test('midnight in Lagos is 23:00 the evening before in UTC', () => {
  assert.equal(electionReportsFirst(new Date('2027-01-14T22:59:59Z')), false)
  assert.equal(electionReportsFirst(new Date('2027-01-14T23:00:00Z')), true)
})

test('outside the windows, and with none, it waits its turn', () => {
  assert.equal(electionReportsFirst(wat('2026-12-17T12:00:00')), false)
  assert.equal(electionReportsFirst(wat('2027-01-30T12:00:00')), false)
  assert.equal(electionReportsFirst(wat('2027-01-16T12:00:00'), []), false)
})
