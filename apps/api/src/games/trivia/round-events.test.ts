import assert from 'node:assert/strict'
import { test } from 'node:test'
import { RoundEvents } from './round-events.js'

// The listening alone, without Postgres: what a NOTIFY on `trivia_round` does to a watch.
const listener = () => {
  const events = new RoundEvents({} as never)
  const inside = events as unknown as { wake(roundId: string): void; waiters: Map<string, unknown> }
  return { events, wake: (roundId: string) => inside.wake(roundId), waiting: () => inside.waiters.size }
}

test('a change before the wait starts ends it at once; with no change it waits its time', async () => {
  const { events, wake, waiting } = listener()
  const told = events.watch('r1')
  const other = events.watch('r2')
  wake('r1')
  let started = Date.now()
  await told.wait(5_000)
  assert.ok(Date.now() - started < 50, 'woken before it waited')

  started = Date.now()
  await other.wait(120)
  assert.ok(Date.now() - started >= 100, 'another round’s change does not wake it')
  assert.equal(waiting(), 0)
})

test('a change while waiting ends the wait; a stopped watch leaves nothing listening', async () => {
  const { events, wake, waiting } = listener()
  const one = events.watch('r1')
  const two = events.watch('r1')
  const started = Date.now()
  setTimeout(() => wake('r1'), 20)
  await Promise.all([one.wait(5_000), two.wait(5_000)])
  assert.ok(Date.now() - started < 1_000)
  assert.equal(waiting(), 0)

  const unused = events.watch('r1')
  unused.stop()
  unused.stop()
  assert.equal(waiting(), 0)
  await unused.wait(5_000) // already stopped: nothing to wait for
})
