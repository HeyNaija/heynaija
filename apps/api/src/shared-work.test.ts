import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, test } from 'node:test'
import { Redis } from 'ioredis'
import { sleep, testRedisUrl, until } from './jobs/testing.js'
import { RedisSharedWork, type SharedWorkTiming } from './shared-work.js'

// Work shared by several API processes through Redis (docs/adr/0039): one does it,
// the others read its result, and without Redis each does it alone.

const redisUrl = testRedisUrl()
const skip = redisUrl ? false : 'needs REDIS_URL'

const opened: RedisSharedWork[] = []
let redis: Redis | undefined
after(async () => {
  for (const shared of opened) await shared.onModuleDestroy()
  redis?.disconnect()
})

/** One process's shared work. */
async function apiProcess(timing?: SharedWorkTiming): Promise<RedisSharedWork> {
  const shared = new RedisSharedWork(redisUrl!, timing)
  opened.push(shared)
  await shared.ready()
  return shared
}

/** A Redis connection of the test's own, to look at what the processes keep. */
const look = () => (redis ??= new Redis(redisUrl!))

/** A key no other test or run uses. */
const freshKey = () => `hn:test:shared-work:${randomUUID()}`

/** Work that waits until `release` is called, counting how often it starts. */
function gated(value: string) {
  let release = () => {}
  const gate = new Promise<void>((done) => (release = done))
  const work = {
    started: 0,
    release,
    run: async () => {
      work.started++
      await gate
      return Buffer.from(value)
    },
  }
  return work
}

test('asked at once by several processes, the work is done once and each gets its result', { skip }, async () => {
  const key = freshKey()
  const work = gated('ranking')
  const [a, b, c] = await Promise.all([apiProcess(), apiProcess(), apiProcess()])
  const asked = [a, b, c].map((shared) => shared.once(key, 10_000, work.run))
  await until(() => work.started === 1, 'one process starts the work')
  await sleep(250)
  assert.equal(work.started, 1)
  work.release()
  const got = await Promise.all(asked)
  assert.deepEqual(got.map(String), ['ranking', 'ranking', 'ranking'])
  assert.equal(work.started, 1)
  // The result is kept for the time asked, and the claim let go.
  assert.equal(await look().get(key), 'ranking')
  const ttl = await look().pttl(key)
  assert.ok(ttl > 9_000 && ttl <= 10_000, `kept for ${ttl} ms`)
  assert.equal(await look().exists(`${key}:working`), 0)
})

test('a result already kept is read, and no work is done', { skip }, async () => {
  const key = freshKey()
  await look().set(key, 'kept', 'PX', 10_000)
  const got = await (await apiProcess()).once(key, 10_000, async () => assert.fail('no work while a result is kept'))
  assert.equal(String(got), 'kept')
})

test('when the process doing the work fails, the caller hears of it and another process does it', { skip }, async () => {
  const key = freshKey()
  const failing = gated('never')
  const failed = (await apiProcess()).once(key, 10_000, async () => {
    await failing.run()
    throw new Error('database away')
  })
  await until(() => failing.started === 1, 'the first process starts the work')
  const second = gated('ranking')
  const waiting = (await apiProcess()).once(key, 10_000, second.run)
  await sleep(250)
  assert.equal(second.started, 0, 'the second waits while the first works')
  failing.release()
  await assert.rejects(failed, /database away/)
  // The claim is let go at once, so the second takes the work on without waiting it out.
  await until(() => second.started === 1, 'the second process takes the work on', 2_000)
  second.release()
  assert.equal(String(await waiting), 'ranking')
})

test('a claim left by a process that stopped is taken over when it expires', { skip }, async () => {
  const key = freshKey()
  await look().set(`${key}:working`, 'a process that stopped', 'PX', 300)
  const started = Date.now()
  const got = await (await apiProcess({ claimMs: 300, waitMs: 5_000, pollMs: 20 })).once(key, 10_000, async () => Buffer.from('mine'))
  assert.equal(String(got), 'mine')
  assert.ok(Date.now() - started >= 250, 'it waited for the claim to expire')
  assert.equal(await look().get(key), 'mine')
})

test('a process that waits too long for another’s result does the work itself', { skip }, async () => {
  const key = freshKey()
  await look().set(`${key}:working`, 'a process that is stuck', 'PX', 60_000)
  const started = Date.now()
  const got = await (await apiProcess({ claimMs: 60_000, waitMs: 300, pollMs: 20 })).once(key, 10_000, async () => Buffer.from('mine'))
  assert.equal(String(got), 'mine')
  const waited = Date.now() - started
  assert.ok(waited >= 300 && waited < 2_000, `waited ${waited} ms`)
  // The stuck claim is not its own, so it is left alone.
  assert.equal(await look().get(`${key}:working`), 'a process that is stuck')
})

test('a process slower than its claim does not let go of the claim another has taken since', { skip }, async () => {
  const key = freshKey()
  const timing = { claimMs: 150, waitMs: 5_000, pollMs: 20 }
  const slow = gated('slow')
  const first = (await apiProcess(timing)).once(key, 10_000, slow.run)
  await until(() => slow.started === 1, 'the first process starts the work')
  await sleep(250)
  // The first's claim has expired: the next to look takes the work on.
  const next = gated('next')
  const second = (await apiProcess(timing)).once(key, 10_000, next.run)
  await until(() => next.started === 1, 'the second process takes the work on')
  const secondsClaim = await look().get(`${key}:working`)
  assert.ok(secondsClaim)
  slow.release()
  assert.equal(String(await first), 'slow')
  assert.equal(await look().get(`${key}:working`), secondsClaim)
  next.release()
  assert.equal(String(await second), 'next')
})

test('without Redis, each process does the work itself', async () => {
  // A port nothing listens on.
  const shared = new RedisSharedWork('redis://127.0.0.1:1')
  try {
    let worked = 0
    const got = await shared.once(freshKey(), 10_000, async () => {
      worked++
      return Buffer.from('alone')
    })
    assert.equal(String(got), 'alone')
    assert.equal(worked, 1)
    await assert.rejects(
      shared.once(freshKey(), 10_000, async () => {
        throw new Error('database away')
      }),
      /database away/,
    )
  } finally {
    await shared.onModuleDestroy()
  }
})
