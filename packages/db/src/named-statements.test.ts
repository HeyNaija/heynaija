import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import pg from 'pg'
import { createDb, MAX_NAMES, NAME_AFTER_RUNS, nameStatements, planRefused, StatementNames } from './index.js'

test('a query is named from its third run, and the same text always gets the same name', () => {
  assert.equal(NAME_AFTER_RUNS, 3)
  const names = new StatementNames()
  assert.equal(names.nameFor('select 1'), undefined)
  assert.equal(names.nameFor('select 1'), undefined)
  const name = names.nameFor('select 1')
  assert.match(name ?? '', /^hn_[0-9a-f]{24}$/)
  assert.equal(names.nameFor('select 1'), name)
  assert.equal(new StatementNames(1).nameFor('select 1'), name, 'another process names it the same')
  assert.equal(names.nameFor('select 2'), undefined, 'another text counts its own runs')
  assert.equal(names.size, 1)
})

test('past the most names, a new query goes without one, and that is said once', () => {
  assert.equal(MAX_NAMES, 300)
  const warnings: string[] = []
  const names = new StatementNames(1, 2, (message) => warnings.push(message))
  assert.ok(names.nameFor('a'))
  assert.ok(names.nameFor('b'))
  assert.equal(names.nameFor('c'), undefined)
  assert.equal(names.nameFor('d'), undefined)
  assert.ok(names.nameFor('a'), 'the named ones keep their names')
  assert.equal(warnings.length, 1)
  assert.match(warnings[0] ?? '', /2 queries already have a name/)
})

test('a refused name is not given again', () => {
  const names = new StatementNames(1)
  const name = names.nameFor('select *')
  assert.ok(name)
  names.refuse(name)
  assert.equal(names.size, 0)
  assert.equal(names.nameFor('select *'), undefined)
  assert.equal(names.nameFor('select *'), undefined)
})

test('planRefused knows only the refusal of a kept plan', () => {
  assert.equal(planRefused({ code: '0A000', message: 'cached plan must not change result type' }), true)
  assert.equal(planRefused({ code: '0A000', message: 'cannot do something else' }), false)
  assert.equal(planRefused({ code: '23505', message: 'cached plan must not change result type' }), false)
  assert.equal(planRefused(new Error('cached plan must not change result type')), false)
  assert.equal(planRefused(null), false)
})

// The rest need Postgres (run via `pnpm --filter @heynaija/db test`).
const testUrl = process.env.TEST_DATABASE_URL
const table = `named_statements_test_${process.pid}`
const pools: pg.Pool[] = []

after(async () => {
  if (!testUrl) return
  const c = new pg.Client({ connectionString: testUrl })
  await c.connect()
  await c.query(`drop table if exists ${table}`)
  await c.end()
  await Promise.all(pools.map((p) => p.end()))
})

const prepared = async (pool: pg.Pool): Promise<string[]> =>
  (await pool.query<{ name: string }>("select name from pg_prepared_statements where name like 'hn\\_%' order by name")).rows.map((r) => r.name)

test('createDb prepares a query that keeps coming back once on its connection, and DATABASE_NAMED_STATEMENTS=off stops it', { skip: !testUrl }, async () => {
  const on = createDb(testUrl as string, { max: 1 })
  pools.push(on.pool)
  for (let i = 0; i < 5; i++) {
    const { rows } = await on.db.execute<{ n: number }>(sql`select ${i}::int as n`)
    assert.deepEqual(rows, [{ n: i }])
  }
  assert.equal((await prepared(on.pool)).length, 1)

  const before = process.env.DATABASE_NAMED_STATEMENTS
  try {
    process.env.DATABASE_NAMED_STATEMENTS = 'off'
    const off = createDb(testUrl as string, { max: 1 })
    pools.push(off.pool)
    for (let i = 0; i < 5; i++) await off.db.execute(sql`select ${i}::int as n`)
    assert.deepEqual(await prepared(off.pool), [])
    process.env.DATABASE_NAMED_STATEMENTS = 'sometimes'
    assert.throws(() => createDb(testUrl as string), /DATABASE_NAMED_STATEMENTS must be on or off, got sometimes/)
  } finally {
    if (before === undefined) delete process.env.DATABASE_NAMED_STATEMENTS
    else process.env.DATABASE_NAMED_STATEMENTS = before
  }
})

test('named queries work inside a transaction', { skip: !testUrl }, async () => {
  const { db, pool } = createDb(testUrl as string, { max: 1 })
  pools.push(pool)
  const seen = await db.transaction(async (tx) => {
    const out: number[] = []
    for (let i = 0; i < 5; i++) out.push((await tx.execute<{ n: number }>(sql`select ${i}::int + 1 as n`)).rows[0]!.n)
    return out
  })
  assert.deepEqual(seen, [1, 2, 3, 4, 5])
  assert.equal((await prepared(pool)).length, 1)
})

test('a query whose kept plan Postgres refuses after a migration fails once, then runs without a name', { skip: !testUrl }, async () => {
  const names = new StatementNames(2)
  const pool = new pg.Pool({ connectionString: testUrl, max: 1 })
  pools.push(pool)
  nameStatements(pool, names)
  const db = drizzle(pool)
  await pool.query(`create table ${table} (a int)`)
  await pool.query(`insert into ${table} values (1)`)

  // Through the pool, as most of the API's queries go: pg-pool hands the client a callback.
  const read = () => db.execute(sql`select * from ${sql.identifier(table)}`)
  await read()
  await read()
  assert.equal(names.size, 1)
  await pool.query(`alter table ${table} add column b int default 2`)
  await assert.rejects(read(), (err: Error) => planRefused(err.cause))
  assert.equal(names.size, 0)
  assert.deepEqual((await read()).rows, [{ a: 1, b: 2 }])

  // On a client of its own, as a transaction goes: the query returns a promise.
  const client = await pool.connect()
  try {
    const query = { text: `select a, * from ${table}` }
    await client.query(query)
    await client.query(query)
    assert.equal(names.size, 1)
    await client.query(`alter table ${table} add column c int default 3`)
    await assert.rejects(client.query(query), planRefused)
    assert.equal(names.size, 0)
    assert.deepEqual((await client.query(query)).rows, [{ a: 1, b: 2, c: 3 }])
  } finally {
    client.release()
  }
})
