import assert from 'node:assert/strict'
import { test } from 'node:test'
import { blankQuestion, pictureNotReady, roundBody } from '../app/(main)/games/trivia/_components/round-draft.ts'

// The round form's request (docs/adr/0028): an optional poster for The Arbiter's post.

const picture = (extra = {}) => ({ mediaId: 'm1', preview: 'blob:p', status: 'ready', error: null, alt: 'Anime night in green letters', ...extra })
const draft = (extra = {}) => ({
  title: 'Anime night',
  community: '',
  startsAt: '2030-11-24T20:00',
  secondsPerQuestion: 20,
  autoAdvance: false,
  poster: null,
  questions: [{ ...blankQuestion('typed'), prompt: 'Name the titan anime.', accepted: 'Attack on Titan\n\nShingeki no Kyojin ' }],
  ...extra,
})

test('a round with a poster sends it with its description', () => {
  const body = roundBody(draft({ poster: picture() }))
  assert.deepEqual(body.poster, { id: 'm1', alt: 'Anime night in green letters' })
  assert.equal(body.startsAt, '2030-11-24T20:00:00+01:00')
  assert.equal(body.community, null, 'Game Night')
  assert.deepEqual(body.questions, [{ kind: 'typed', prompt: 'Name the titan anime.', accepted: ['Attack on Titan', 'Shingeki no Kyojin'], explanation: null, image: null }])
})

test('a round without a poster sends none, and the post stays as it is today', () => {
  assert.equal(roundBody(draft()).poster, null)
  // One whose upload never started is no poster either.
  assert.equal(roundBody(draft({ poster: picture({ mediaId: null, status: 'failed' }) })).poster, null)
})

test('saving waits for the poster, as for a question’s picture', () => {
  assert.equal(pictureNotReady(draft()), null)
  assert.equal(pictureNotReady(draft({ poster: picture() })), null)
  assert.equal(pictureNotReady(draft({ poster: picture({ status: 'processing' }) })), 'The poster is not ready. Wait for it to finish, or remove it.')
  assert.equal(pictureNotReady(draft({ poster: picture({ status: 'failed' }) })), 'The poster is not ready. Wait for it to finish, or remove it.')
  const second = { ...blankQuestion('choice'), prompt: 'Who?', image: picture({ mediaId: 'm2', status: 'uploading' }) }
  assert.equal(pictureNotReady(draft({ questions: [draft().questions[0], second] })), 'Question 2’s picture is not ready. Wait for it to finish, or remove it.')
})

test('a choice question keeps its right choice among the boxes filled in', () => {
  const choice = { ...blankQuestion('choice'), prompt: 'Who?', choices: ['', 'Light', '', 'Ryuk'], correctChoice: 3, image: picture({ mediaId: 'm3', alt: 'A notebook' }) }
  const [q] = roundBody(draft({ questions: [choice] })).questions
  assert.deepEqual(q, { kind: 'choice', prompt: 'Who?', choices: ['Light', 'Ryuk'], correctChoice: 1, explanation: null, image: { id: 'm3', alt: 'A notebook' } })
})
