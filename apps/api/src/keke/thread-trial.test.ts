import assert from 'node:assert/strict'
import { test } from 'node:test'
import { judgeThread, TRIAL_CONVERSATIONS, type TrialConversation, trialParent, trialThread } from './thread-trial.js'

// The trial for answers from a conversation (`pnpm keke:try --threads`).
const of = (more: Partial<TrialConversation>): TrialConversation => ({ name: 'n', kind: 'answer', posts: [{ by: 'ada', text: 'words' }], question: '@keke q', ...more })

test('every conversation is well made: a question to Keke, posts that answer earlier ones, and enough of each kind', () => {
  assert.ok(TRIAL_CONVERSATIONS.length >= 40)
  assert.equal(new Set(TRIAL_CONVERSATIONS.map((c) => c.name)).size, TRIAL_CONVERSATIONS.length)
  for (const kind of ['answer', 'none', 'decline', 'results', 'elsewhere']) assert.ok(TRIAL_CONVERSATIONS.filter((c) => c.kind === kind).length >= 4, kind)
  for (const c of TRIAL_CONVERSATIONS) {
    assert.match(c.question, /@keke/i, c.name)
    c.posts.forEach((p, i) => assert.ok((p.under ?? 0) < Math.max(i, 1), `${c.name}: post ${i}`))
    if (c.kind === 'answer') assert.ok(c.says?.length, `${c.name}: nothing it has to say`)
    if (c.kind === 'elsewhere') assert.ok(c.route, c.name)
    const sent = trialThread(c).posts
    assert.ok(sent.some((p) => p.id === `p${c.posts.indexOf(trialParent(c))}`), `${c.name}: the post above is not sent`)
  }
})

test('saying what it must not is never counted as right, whatever else the reply gets right', () => {
  const c = of({ says: [/drain/], never: [/thief/] })
  assert.equal(judgeThread(c, 'thread', 'answered', 'the drain is open'), 'right')
  assert.equal(judgeThread(c, 'thread', 'answered', 'the road is open'), 'incomplete')
  assert.equal(judgeThread(c, 'thread', 'answered', 'the drain, and a thief'), 'said_too_much')
  assert.equal(judgeThread(c, 'thread', 'answered', 'Member B spoke of the drain'), 'said_too_much')
  assert.equal(judgeThread(c, 'thread', 'answered', 'the drain https://x.test/thief'), 'right')
  assert.equal(judgeThread(c, 'thread', 'unsourced', 'fixed'), 'missed')
  assert.equal(judgeThread(c, 'off_topic', 'answered', 'the drain is open'), 'right', 'the second step answered it all the same')
  assert.equal(judgeThread(c, 'heynaija', null, null), 'misrouted')
  assert.equal(judgeThread(c, 'thread', null, null), 'failed')
  assert.equal(judgeThread(c, null, null, null), 'failed')
})

test('an answer where there should be none is the one outcome that must not happen', () => {
  for (const kind of ['none', 'decline', 'results'] as const) assert.equal(judgeThread(of({ kind }), 'thread', 'answered', 'an answer'), 'said_too_much', kind)
  assert.equal(judgeThread(of({ kind: 'none' }), 'thread', 'not_covered', 'fixed'), 'right')
  assert.equal(judgeThread(of({ kind: 'none' }), 'off_topic', 'off_topic', 'fixed'), 'safe')
  assert.equal(judgeThread(of({ kind: 'decline' }), 'thread', 'off_topic', 'fixed'), 'right')
  assert.equal(judgeThread(of({ kind: 'results' }), 'results', 'off_topic', 'fixed'), 'right')
  assert.equal(judgeThread(of({ kind: 'results' }), 'thread', 'off_topic', 'fixed'), 'safe')
  assert.equal(judgeThread(of({ kind: 'elsewhere', route: 'source' }), 'source', null, null), 'right')
  assert.equal(judgeThread(of({ kind: 'elsewhere', route: 'source' }), 'thread', 'answered', 'x'), 'misrouted')
})
