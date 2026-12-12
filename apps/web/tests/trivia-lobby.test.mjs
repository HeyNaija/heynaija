import assert from 'node:assert/strict'
import { test } from 'node:test'
import { justYou, lobbyMore, lobbyTitle, nextRound, roundAsk } from '../lib/trivia-lobby.ts'

const person = (handle, you = false) => ({ handle, displayName: null, avatar: null, you })
const lobby = (stamp, waiting, people) => ({ stamp, waiting, people })
const round = (extra = {}) => ({ id: 'r1', version: 3, current: null, lobby: lobby(5, 1, [person('ada', true)]), ...extra })

test('the waiting room says how many are waiting, and how many beyond the faces', () => {
  assert.equal(lobbyTitle(lobby(1, 0, [])), 'Nobody waiting yet')
  assert.equal(lobbyTitle(lobby(1, 12, [])), '12 waiting')
  assert.equal(lobbyTitle(lobby(1, 2500, [])), '2,500 waiting')
  assert.equal(lobbyMore(lobby(1, 15, Array.from({ length: 12 }, (_, i) => person(`p${i}`)))), 3)
  assert.equal(lobbyMore(lobby(1, 2, [person('ada', true), person('bayo')])), 0)
  assert.equal(justYou(lobby(1, 1, [person('ada', true)])), true)
  assert.equal(justYou(lobby(1, 1, [person('bayo')])), false, 'a host sees one player, not themselves')
  assert.equal(justYou(lobby(1, 2, [person('ada', true), person('bayo')])), false)
})

test('a newer waiting room alone changes only the waiting room: an answer on the page stays', () => {
  const have = round({ marked: 'answered' })
  const next = round({ lobby: lobby(6, 2, [person('ada', true), person('bayo')]) })
  const shown = nextRound(have, next)
  assert.equal(shown.marked, 'answered')
  assert.equal(shown.lobby.stamp, 6)
  assert.equal(nextRound(have, round()), have, 'nothing new: the same round, so the page does not draw again')
  const reread = nextRound(have, round({ lobby: lobby(5, 2, [person('ada', true), person('chidi')]) }))
  assert.deepEqual(reread.lobby.people.map((p) => p.handle), ['ada', 'chidi'], 'the same stamp read again with someone new is taken too')
  assert.equal(nextRound(have, round({ version: 4, lobby: null })).version, 4, 'a new version replaces it')
  const started = nextRound(have, round({ lobby: null, current: { id: 'q1', prompt: null } }))
  assert.equal(nextRound(started, round({ lobby: null, current: { id: 'q1', prompt: 'Which river?' } })).current.prompt, 'Which river?')
})

test('the long-poll says which waiting room the page shows, once it has one', () => {
  assert.equal(roundAsk(round()), '/api/v1/games/trivia/rounds/r1?after=3&has=&lobby=5')
  assert.equal(roundAsk(round({ lobby: null })), '/api/v1/games/trivia/rounds/r1?after=3&has=')
  assert.equal(roundAsk(round({ lobby: undefined, current: { id: 'q 1', prompt: 'Which?' } })), '/api/v1/games/trivia/rounds/r1?after=3&has=q%201')
})
