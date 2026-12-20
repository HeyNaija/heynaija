import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  circleComposerText,
  circleDoneText,
  circleHref,
  circleMembersText,
  circlePeopleHref,
  circlePlaceholder,
  circlePostRefusal,
  circlePrivacyText,
  circleRefusalText,
  circlesAt,
  circleShortName,
  isCircleId,
  sortCircles,
} from '../lib/circles.ts'
import { schoolBackPath } from '../lib/schools.ts'

const ID = '0b4a3c1e-7d2f-4a8b-9c6d-1e2f3a4b5c6d'
const school = { slug: 'sda-eleyi', name: 'SDA Secondary School, Eleyi' }
const circle = (over) => ({
  id: ID,
  kind: 'set',
  year: 2009,
  name: 'SDA Secondary School, Eleyi · 2009 set',
  school,
  members: 3,
  joined: true,
  inFollowing: true,
  lastPostAt: null,
  ...over,
})

test('a circle is addressed by its ID, and nothing else is a circle', () => {
  assert.equal(isCircleId(ID), true)
  assert.equal(isCircleId('sda-eleyi'), false)
  assert.equal(isCircleId(`${ID}/people`), false)
  assert.equal(isCircleId(undefined), false)
  assert.equal(circleHref(ID), `/circles/${ID}`)
  assert.equal(circlePeopleHref(ID), `/circles/${ID}/people`)
})

test('a circle says plainly who can see it, and that anyone can add a school', () => {
  const set = circlePrivacyText(circle())
  assert.match(set, /^Only people who added SDA Secondary School, Eleyi and finished there in 2009 can see/)
  assert.match(set, /HeyNaija doesn’t check who went where, so anyone can add a school\.$/)
  assert.match(circlePrivacyText(circle({ kind: 'all_years', year: null })), /chose Anyone from this school/)
})

test('counts, short names and the box say the circle’s own words', () => {
  assert.equal(circleMembersText(1), 'Just you so far')
  assert.equal(circleMembersText(1200), '1,200 people')
  // Someone who left is not in the count.
  assert.equal(circleMembersText(0, false), 'No one now')
  assert.equal(circleMembersText(1, false), '1 person')
  assert.equal(circleMembersText(3, false), '3 people')
  assert.equal(circleShortName(circle()), '2009 set')
  assert.equal(circleShortName(circle({ kind: 'all_years', year: null })), 'All years')
  assert.equal(circlePlaceholder(circle()), 'Say something to your 2009 set')
  assert.equal(circlePlaceholder(circle({ kind: 'all_years', year: null })), 'Say something to everyone from SDA Secondary School, Eleyi')
  assert.equal(circleComposerText('X · 2009 set', 'post'), 'This post stays in X · 2009 set. Only the people in it can see it.')
  assert.equal(circleComposerText('X · 2009 set', 'reply'), 'Replies here stay in X · 2009 set. Only the people in it can see them.')
  assert.equal(circleComposerText('X · 2009 set', 'update'), 'Updates stay in X · 2009 set. Only the people in it can see them.')
})

test('refusals have words, and other codes are left to the caller', () => {
  for (const code of ['not_in_circle', 'left_circle', 'adults_only', 'circle_quote', 'circle_community', 'circle_mismatch', 'circle_repost']) {
    assert.equal(typeof circlePostRefusal(code), 'string', code)
  }
  assert.equal(circlePostRefusal('reply_not_allowed'), null)
  assert.equal(circlePostRefusal(undefined), null)
  assert.equal(circleRefusalText('not_in_circle').title, 'You’re not in this circle')
  assert.equal(circleRefusalText('left_circle').detail, 'Join it again to see its posts and people.')
})

test('the notices after an action, and nothing for anything else', () => {
  assert.match(circleDoneText('left'), /^You left this circle/)
  assert.match(circleDoneText('following_off'), /won’t show in your Following feed/)
  assert.equal(circleDoneText('<script>'), null)
  assert.equal(circleDoneText(undefined), null)
})

test('your circles: the ones you are in, newest post first, then the ones you left', () => {
  const a = circle({ id: 'a', name: 'A · 2009 set', lastPostAt: '2026-12-01T10:00:00Z' })
  const b = circle({ id: 'b', name: 'B · 2010 set', lastPostAt: '2026-12-20T10:00:00Z' })
  const c = circle({ id: 'c', name: 'C · 2011 set' })
  const d = circle({ id: 'd', name: 'D · all years', joined: false })
  const { joined, left } = sortCircles([c, a, d, b])
  assert.deepEqual(joined.map((x) => x.id), ['b', 'a', 'c'])
  assert.deepEqual(left.map((x) => x.id), ['d'])
})

test("a school's circles, its set's first", () => {
  const all = circle({ id: 'all', kind: 'all_years', year: null })
  const set = circle({ id: 'set' })
  const other = circle({ id: 'other', school: { slug: 'fgc-enugu', name: 'FGC Enugu' } })
  assert.deepEqual(circlesAt([all, other, set], 'sda-eleyi').map((x) => x.id), ['set', 'all'])
})

test('"I don’t know this person" on a circle’s People goes back there, and nowhere else', () => {
  assert.equal(schoolBackPath(`/circles/${ID}/people`, 'sda-eleyi'), `/circles/${ID}/people`)
  assert.equal(schoolBackPath(`/circles/${ID}/people?hidden=x#people`, 'sda-eleyi'), `/circles/${ID}/people`)
  assert.equal(schoolBackPath(`/circles/${ID}`, 'sda-eleyi'), '/schools/sda-eleyi')
  assert.equal(schoolBackPath('https://evil.example/circles/x/people', 'sda-eleyi'), '/schools/sda-eleyi')
})
