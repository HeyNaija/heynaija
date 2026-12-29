import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { sql } from 'drizzle-orm'
import pg from 'pg'
import { createDb } from './index.js'
import { surviveLostConnections } from './lost-connections.js'

const testUrl = process.env.TEST_DATABASE_URL
const pools: pg.Pool[] = []
after(() => Promise.all(pools.map((p) => p.end())))

/** Ends the given connections as a stopping Postgres does (57P01). */
async function endConnections(pids: number[]): Promise<void> {
  const admin = new pg.Client({ connectionString: testUrl })
  await admin.connect()
  try {
    await admin.query('select pg_terminate_backend(pid) from unnest($1::int[]) as pid', [pids])
  } finally {
    await admin.end()
  }
}

const pidOf = async (client: Pick<pg.Pool, 'query'>): Promise<number> =>
  (await client.query<{ pid: number }>('select pg_backend_pid() as pid')).rows[0]!.pid

async function until(done: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 5_000
  while (!done()) {
    if (Date.now() > deadline) assert.fail(`still waiting for ${what} after 5 s`)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

// In all of these, an 'error' event without a listener would be an uncaught exception,
// which fails the test run as it stops the API.

test('idle connections ended by Postgres are dropped, said once, and replaced', { skip: !testUrl }, async () => {
  const pool = new pg.Pool({ connectionString: testUrl, max: 3 })
  pools.push(pool)
  const said: string[] = []
  surviveLostConnections(pool, (message) => said.push(message))
  const clients = await Promise.all([pool.connect(), pool.connect(), pool.connect()])
  const pids = await Promise.all(clients.map((c) => pidOf(c as unknown as pg.Pool)))
  clients.forEach((c) => c.release())
  assert.equal(pool.idleCount, 3)

  await endConnections(pids)
  await until(() => pool.totalCount === 0, 'the pool to drop its connections')
  assert.equal(said.length, 1)
  assert.match(said[0]!, /lost a connection to Postgres \(terminating connection due to administrator command\)/)

  assert.ok(!pids.includes(await pidOf(pool)), 'the next query runs on a new connection')
})

test("createDb's pool survives losing a connection between two queries of a transaction", { skip: !testUrl }, async () => {
  const { db, pool } = createDb(testUrl as string, { max: 1 })
  pools.push(pool)
  await assert.rejects(
    db.transaction(async (tx) => {
      const { rows } = await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`)
      await endConnections([rows[0]!.pid])
      await new Promise((resolve) => setTimeout(resolve, 200))
      await tx.execute(sql`select 1`)
    }),
  )
  assert.deepEqual((await db.execute(sql`select 1 as n`)).rows, [{ n: 1 }])
})

test("createDb's pool survives losing a connection while a transaction's query runs", { skip: !testUrl }, async () => {
  const { db, pool } = createDb(testUrl as string, { max: 1 })
  pools.push(pool)
  await assert.rejects(
    db.transaction(async (tx) => {
      const { rows } = await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`)
      const running = tx.execute(sql`select pg_sleep(30)`)
      await Promise.all([running, endConnections([rows[0]!.pid])])
    }),
  )
  assert.deepEqual((await db.execute(sql`select 1 as n`)).rows, [{ n: 1 }])
})
