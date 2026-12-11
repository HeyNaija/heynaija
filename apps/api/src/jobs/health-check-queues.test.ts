import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { Queue } from 'bullmq'
import { Redis } from 'ioredis'
import { sleep, testRedisUrl } from './testing.js'

/*
 * infra/deploy/health-check.sh reads BullMQ's keys in Redis itself, with redis-cli, so it
 * works while the API is down (docs/adr/0038). Here its Lua script runs against queues
 * that real BullMQ filled, so an upgrade that moves BullMQ's keys fails this test rather
 * than leaving the oldest-waiting-job alert blind.
 */

const script = readFileSync(new URL('../../../../infra/deploy/health-check.sh', import.meta.url), 'utf8')
const lua = /^queue_lua='([^']*)'$/m.exec(script)?.[1]
const redisUrl = testRedisUrl()

type Row = Awaited<ReturnType<typeof read>>[number]

/** What health-check.sh reads, per queue: next in line, when it was added, the earliest delayed job's due time, paused. */
async function read(redis: Redis, ...queues: string[]) {
  const rows = (await redis.eval(lua!, 0, ...queues)) as string[]
  return rows.map((row) => {
    const [queue, head, added, due, paused] = row.split(' ')
    return { queue, head, added, due, paused }
  })
}

test('health-check.sh has its queue script', () => {
  assert.ok(lua, 'queue_lua not found in health-check.sh')
})

test('the script finds each queue by its meta key, the job next in line, delayed jobs’ due times and paused queues', { skip: !redisUrl }, async () => {
  const redis = new Redis(redisUrl!)
  const name = (kind: string) => `test-health-${kind}-${randomUUID()}`
  const waiting = new Queue(name('waiting'), { connection: { url: redisUrl! } })
  const delayed = new Queue(name('delayed'), { connection: { url: redisUrl! } })
  const paused = new Queue(name('paused'), { connection: { url: redisUrl! } })
  const empty = new Queue(name('empty'), { connection: { url: redisUrl! } })
  try {
    // No worker anywhere: what is added stays where BullMQ put it.
    const first = await waiting.add('send', {})
    await sleep(5)
    await waiting.add('send', {})
    const later = await delayed.add('sweep', {}, { delay: 60_000 })
    const sooner = await delayed.add('sweep', {}, { delay: 20 })
    await paused.pause()
    await paused.add('send', {})
    await empty.waitUntilReady()

    // health-check.sh lists queues by SCAN of bull:*:meta.
    const metas: string[] = []
    for (let cursor = '0'; ; ) {
      const [next, keys] = await redis.scan(cursor, 'MATCH', 'bull:test-health-*:meta', 'COUNT', 1000)
      metas.push(...keys)
      if ((cursor = next) === '0') break
    }
    for (const queue of [waiting, delayed, paused]) assert.ok(metas.includes(`bull:${queue.name}:meta`), `${queue.name} has a meta key`)

    await sleep(40)
    const rows = await read(redis, waiting.name, delayed.name, paused.name, empty.name)
    assert.equal(rows.length, 4, 'one row per queue asked about')
    const [w, d, p, e] = rows as [Row, Row, Row, Row]
    // The oldest is next in line, with the time it was added.
    assert.deepEqual(w, { queue: waiting.name, head: first.id, added: String(first.timestamp), due: '-', paused: '0' })
    // A delayed job past its time stays delayed when no worker runs: the script gives the earliest due time.
    assert.equal(d.head, '-')
    assert.equal(d.due, String(sooner.timestamp + 20))
    assert.ok(Number(d.due) < Date.now() && Number(d.due) < later.timestamp + 60_000)
    assert.equal(p.paused, '1')
    assert.deepEqual(e, { queue: empty.name, head: '-', added: '-', due: '-', paused: '0' })
  } finally {
    for (const queue of [waiting, delayed, paused, empty]) {
      await queue.obliterate({ force: true })
      await queue.close()
    }
    redis.disconnect()
  }
})
