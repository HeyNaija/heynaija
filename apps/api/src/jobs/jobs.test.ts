import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Queue, Worker } from 'bullmq'
import { pool } from '../test-db.js'
import { JOB_LOCK_KEY_BASE, type JobRunner, jobLockKey } from './job-lock.js'
import { sleep, testLock, testRedisUrl, until } from './testing.js'
import { processorFor, stopWorker } from './worker.js'

const quiet = { warn: () => undefined }

/** A stand-in for one process's background jobs, writing what it does to a shared log. */
class Runner implements JobRunner {
  running = false
  private readonly stopMs: number
  private failures: number

  constructor(
    private readonly name: string,
    private readonly log: string[],
    { stopMs = 0, failStarts = 0 } = {},
  ) {
    this.stopMs = stopMs
    this.failures = failStarts
  }

  async startJobs() {
    if (this.failures-- > 0) throw new Error('Redis is away')
    this.running = true
    this.log.push(`${this.name} start`)
  }

  async stopJobs() {
    await sleep(this.stopMs)
    this.running = false
    this.log.push(`${this.name} stop`)
  }
}

test('one lock per Redis database, whatever address reaches it', () => {
  assert.equal(jobLockKey('redis://redis:6379'), JOB_LOCK_KEY_BASE)
  assert.equal(jobLockKey('redis://10.0.0.1:6379/0'), JOB_LOCK_KEY_BASE)
  assert.equal(jobLockKey('redis://:secret@127.0.0.1:6379/5'), JOB_LOCK_KEY_BASE + 5)
})

test('one process runs the jobs; when it stops, another takes over, never both at once', async () => {
  const log: string[] = []
  const a = new Runner('a', log, { stopMs: 150 })
  const b = new Runner('b', log)
  const lockA = testLock(pool, [a])
  const lockB = testLock(pool, [b])
  try {
    lockA.start()
    await until(() => a.running, 'a runs the jobs')
    lockB.start()
    await sleep(300)
    assert.equal(b.running, false, 'b waits while a holds the lock')

    const stopping = lockA.stop()
    await until(() => b.running, 'b takes over')
    await stopping
    assert.deepEqual(log, ['a start', 'a stop', 'b start'], 'a stopped its jobs before b started its own')
    assert.equal(lockA.running, false)
    assert.equal(lockB.running, true)
  } finally {
    await lockA.stop()
    await lockB.stop()
  }
})

test('a process whose connection drops stops its jobs before it asks for the lock again', async () => {
  const log: string[] = []
  const a = new Runner('a', log, { stopMs: 150 })
  const b = new Runner('b', log)
  const pidsA: number[] = []
  const lockA = testLock(pool, [a], (pid) => {
    pidsA.push(pid)
    log.push('a connects')
  })
  const lockB = testLock(pool, [b])
  try {
    lockA.start()
    await until(() => a.running, 'a runs the jobs')
    lockB.start()
    await sleep(200)

    // Postgres drops a's connection (a restart, a network fault): it lets go of the lock with it.
    await pool.query('select pg_terminate_backend($1)', [pidsA[0]])
    await until(() => b.running, 'b takes over')
    await until(() => pidsA.length >= 2, 'a connects again')
    const own = log.filter((line) => line.startsWith('a'))
    assert.deepEqual(own.slice(0, 4), ['a connects', 'a start', 'a stop', 'a connects'], 'a stopped its jobs before connecting again')
    await sleep(400)
    assert.equal(a.running, false, 'a does not run jobs again while b holds the lock')
  } finally {
    await lockA.stop()
    await lockB.stop()
  }
})

test('a start that fails part-way stops what did start, lets go of the lock and tries again', async () => {
  const log: string[] = []
  const first = new Runner('first', log)
  const broken = new Runner('broken', log, { failStarts: 1 })
  const lock = testLock(pool, [first, broken])
  try {
    lock.start()
    await until(() => broken.running, 'every part started on the next try')
    assert.deepEqual(log.slice(0, 1), ['first start'])
    assert.deepEqual(log.slice(1, 3).sort(), ['broken stop', 'first stop'], 'both stopped after the failed start')
    assert.deepEqual(log.slice(3), ['first start', 'broken start'])
  } finally {
    await lock.stop()
  }
})

// What the jobs themselves do across a handover, on a real Redis (the dev stack has one; so does CI).
const redisUrl = testRedisUrl()
const connection = () => ({ url: redisUrl!, maxRetriesPerRequest: null })

/** A process's jobs on one queue: a worker that runs the kinds of job `handlers` names. */
function worker(queue: string, handlers: Parameters<typeof processorFor>[1], { concurrency = 1 } = {}): JobRunner {
  let running: Worker | undefined
  return {
    async startJobs() {
      const processor = processorFor(quiet, handlers, { unknownRetryMs: 300, stoppedRetryMs: 100 })
      running = new Worker(queue, processor, { connection: connection(), concurrency })
    },
    async stopJobs() {
      await stopWorker(running, quiet)
      running = undefined
    },
  }
}

test('a release still running the jobs during a deploy does not swallow a new kind of job; the new release runs it', { skip: !redisUrl }, async () => {
  const name = `test-jobs-${randomUUID()}`
  const queue = new Queue(name, { connection: connection() })
  const ran: string[] = []
  const did = (who: string, kind: string) => async () => void ran.push(`${who} ${kind}`)
  // The old release knows one kind of job; the new one adds a second.
  const lockOld = testLock(pool, [worker(name, { sweep: did('old', 'sweep') })])
  const lockNew = testLock(pool, [worker(name, { sweep: did('new', 'sweep'), digest: did('new', 'digest') })])
  try {
    lockOld.start()
    await until(() => lockOld.running, 'the old release runs the jobs')
    lockNew.start()
    // The new release is answering requests already, and queues both kinds.
    await queue.add('sweep', {})
    const digest = await queue.add('digest', {})
    await until(() => ran.includes('old sweep'), 'the old release runs the kind it knows')
    await until(async () => (await queue.getJobState(digest.id!)) === 'delayed', 'the new kind is put off')
    assert.ok(!ran.some((line) => line.endsWith('digest')))

    await lockOld.stop()
    await until(() => ran.includes('new digest'), 'the new release runs it once it has taken over')
    // BullMQ marks it done just after the handler returns.
    await until(async () => (await queue.getJobState(digest.id!)) === 'completed', 'and it is done')
  } finally {
    await lockOld.stop()
    await lockNew.stop()
    await queue.obliterate({ force: true })
    await queue.close()
  }
})

test('a job stopped part-way goes back in line as it was, and the next process carries it on', { skip: !redisUrl }, async () => {
  const name = `test-jobs-${randomUUID()}`
  const queue = new Queue(name, { connection: connection() })
  const ran: string[] = []
  // Ends a job that a stop did not reach, so a failure here does not leave the test process running.
  const cleanUp = new AbortController()
  // A long job that ends only when told to stop, like following a chess game, on a
  // worker that runs many at once like the chess one: it is already waiting for
  // its next job when the stop puts this one back in line.
  const follower = (who: string) =>
    worker(
      name,
      {
        follow: (_data, stopping: AbortSignal) =>
          new Promise((_, fail) => {
            ran.push(`${who} follows`)
            const end = () => fail(new Error('stopping'))
            stopping.addEventListener('abort', end)
            cleanUp.signal.addEventListener('abort', end)
          }),
      },
      { concurrency: 200 },
    )
  const locks: ReturnType<typeof testLock>[] = []
  try {
    await queue.add('follow', { gameId: 'gm000001' }, { jobId: 'gm000001' })
    // Several handovers in a row: a stopping worker that takes the job back does
    // so some of the time, not every time.
    for (let round = 1; round <= 20; round++) {
      const who = `process ${round}`
      const lock = testLock(pool, [follower(who)])
      locks.push(lock)
      lock.start()
      await until(() => ran.includes(`${who} follows`), `${who} runs the job`)

      const stopped = Date.now()
      await lock.stop()
      assert.ok(Date.now() - stopped < 2_000, 'a job that can stop part-way does not hold the stop up')
      assert.equal(ran.filter((line) => line === `${who} follows`).length, 1, 'the stopping process does not take the job back')
      const job = (await queue.getJob('gm000001'))!
      assert.equal(await job.getState(), 'delayed', 'back in line for a moment later, not done or failed')
      assert.equal(job.failedReason, undefined)
    }

    const next = testLock(pool, [worker(name, { follow: async () => void ran.push('next follows') })])
    locks.push(next)
    next.start()
    await until(() => ran.includes('next follows'), 'the next process carries it on')
    await until(async () => (await queue.getJobState('gm000001')) === 'completed', 'and it is done')
  } finally {
    cleanUp.abort()
    for (const lock of locks) await lock.stop()
    await queue.obliterate({ force: true })
    await queue.close()
  }
})
