import assert from 'node:assert/strict'
import { JOB_LOCK_KEY_BASE, JobLock, type JobRunner, type LockClient } from './job-lock.js'

// Helpers for tests that run two API processes' jobs side by side (docs/adr/0036).

/** Quick, so a takeover takes a fraction of a second. */
export const FAST_LOCK = { pollMs: 50, heartbeatMs: 100, retryMs: 100 }

/** A key of the tests' own, apart from any API on this machine (which, besides, uses another database). */
export const TEST_LOCK_KEY = JOB_LOCK_KEY_BASE + 99

/** One process's job lock, on a connection of its own from `pool`; `onConnect` hears each connection's backend pid. */
export function testLock(
  pool: { connect(): Promise<LockClient> },
  runners: JobRunner[],
  onConnect?: (pid: number) => void,
): JobLock {
  return new JobLock(
    async () => {
      const client = await pool.connect()
      const { rows } = await client.query('select pg_backend_pid() as pid')
      onConnect?.(Number(rows[0]!.pid))
      return client
    },
    TEST_LOCK_KEY,
    () => runners,
    FAST_LOCK,
  )
}

/** A Redis database of the tests' own (15), apart from the queues of any API running on this machine; undefined without Redis. */
export function testRedisUrl(): string | undefined {
  const base = process.env.REDIS_URL
  if (!base) return undefined
  const url = new URL(base)
  url.pathname = '/15'
  return url.toString()
}

export const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))

/** Waits until `check` holds, failing after `ms`. */
export async function until(check: () => boolean | Promise<boolean>, what: string, ms = 10_000): Promise<void> {
  const end = Date.now() + ms
  while (!(await check())) {
    if (Date.now() > end) assert.fail(`timed out waiting until ${what}`)
    await sleep(20)
  }
}
