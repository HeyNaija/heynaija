import assert from 'node:assert/strict'
import { test } from 'node:test'
import { GameEvents } from './game-events.js'

// The listening alone, without Postgres: what a NOTIFY on `chess_game` does to a watch.
const listener = () => {
  const events = new GameEvents({} as never)
  const inside = events as unknown as { wake(gameId: string): void; waiters: Map<string, unknown> }
  return { events, wake: (gameId: string) => inside.wake(gameId), waiting: () => inside.waiters.size }
}

test('a change before the wait starts ends it at once; with no change it waits its time', async () => {
  const { events, wake, waiting } = listener()
  const told = events.watch('gm000001')
  const other = events.watch('gm000002')
  wake('gm000001')
  let started = Date.now()
  await told.wait(5_000)
  assert.ok(Date.now() - started < 50, 'woken before it waited')

  started = Date.now()
  await other.wait(120)
  assert.ok(Date.now() - started >= 100, 'another game’s change does not wake it')
  assert.equal(waiting(), 0)
})

test('a change while waiting ends the wait; a stopped watch leaves nothing listening', async () => {
  const { events, wake, waiting } = listener()
  const one = events.watch('gm000001')
  const two = events.watch('gm000001')
  const started = Date.now()
  setTimeout(() => wake('gm000001'), 20)
  await Promise.all([one.wait(5_000), two.wait(5_000)])
  assert.ok(Date.now() - started < 1_000)
  assert.equal(waiting(), 0)

  const unused = events.watch('gm000001')
  unused.stop()
  unused.stop()
  assert.equal(waiting(), 0)
  await unused.wait(5_000) // already stopped: nothing to wait for
})
