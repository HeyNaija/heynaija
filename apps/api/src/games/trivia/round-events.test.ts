import assert from 'node:assert/strict'
import { test } from 'node:test'
import { RoundEvents, SPREAD_MS, SPREAD_PER_PAGE_MS } from './round-events.js'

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

/** Starts `count` waits on a round and says, once all have ended, how long after `from` each did (sorted). */
const ends = (events: RoundEvents, roundId: string, count: number, ms: number) => {
  const from = performance.now()
  const ended: number[] = []
  const all = Promise.all(Array.from({ length: count }, () => events.watch(roundId).wait(ms).then(() => ended.push(performance.now() - from))))
  return all.then(() => ended.sort((a, b) => a - b))
}

test('2,000 pages woken by one change are spread over at most SPREAD_MS, in no fixed order; a few pages hardly wait', async () => {
  const { events, wake, waiting } = listener()
  const many = ends(events, 'big', 2_000, 30_000)
  const few = ends(events, 'small', 4, 30_000)
  wake('big')
  wake('small')
  const [big, small] = await Promise.all([many, few])
  assert.ok(big.at(-1)! < SPREAD_MS + 100, `the last after ${big.at(-1)} ms`)
  assert.ok(big.at(-1)! - big[0]! > SPREAD_MS / 2, 'spread out, not all at once')
  const busiest = Math.max(...big.map((t) => big.filter((u) => u >= t && u < t + 10).length))
  assert.ok(busiest < 200, `${busiest} of 2,000 within 10 ms`)
  assert.ok(small.at(-1)! < 4 * SPREAD_PER_PAGE_MS + 20, `four pages: the last after ${small.at(-1)} ms`)
  assert.equal(waiting(), 0)
})

test('waits that run out together, at a question’s opening, are spread too', async () => {
  const { events, waiting } = listener()
  const ended = await ends(events, 'r1', 800, 40)
  const spread = Math.min(SPREAD_MS, 800 * SPREAD_PER_PAGE_MS)
  assert.ok(ended[0]! >= 39, 'none before its time')
  assert.ok(ended.at(-1)! < 40 + spread + 100, `the last after ${ended.at(-1)} ms`)
  assert.ok(ended.at(-1)! - ended[0]! > spread / 2, 'spread out')
  assert.equal(waiting(), 0)
})

test('when the process stops, every waiting long-poll answers at once, and new ones do not wait', async () => {
  const { events, waiting } = listener()
  const waits = [events.watch('r1'), events.watch('r1'), events.watch('r2')].map((w) => w.wait(25_000))
  const started = Date.now()
  setTimeout(() => events.drainRequests(), 20)
  await Promise.all(waits)
  assert.ok(Date.now() - started < 1_000, 'not held for the 25 seconds, nor spread')
  assert.equal(waiting(), 0)

  const late = Date.now()
  await events.watch('r3').wait(25_000)
  assert.ok(Date.now() - late < 50, 'a long-poll arriving while stopping does not wait')
  assert.equal(waiting(), 0)
})
