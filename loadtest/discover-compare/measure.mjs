// Compares signed-in Discover before and after, on the same database and moment.
//
//   node measure.mjs <before checkout> <after checkout> <database url> [viewers.json]
//
// Loads PostsService from each checkout's build, times discover() for each viewer
// (wall time, and the time spent waiting on Postgres), and compares the two
// lists of 100: the same posts in the same order, with the same reasons.
import { readFile, writeFile } from 'node:fs/promises'
import { performance } from 'node:perf_hooks'

const [, , beforeRoot, afterRoot, url, viewersFile] = process.argv

async function load(root, label) {
  const { createDb } = await import(`${root}/packages/db/dist/index.js`)
  const { PostsService } = await import(`${root}/apps/api/dist/posts/posts.service.js`)
  const { db, pool } = createDb(url, { max: 6 })
  const timing = { ms: 0, n: 0 }
  const query = pool.query.bind(pool)
  pool.query = (...args) => {
    const t = performance.now()
    timing.n++
    const p = query(...args)
    const done = () => (timing.ms += performance.now() - t)
    p.then(done, done)
    return p
  }
  return { label, db, pool, service: new PostsService(db), timing }
}

async function timed(side, fn) {
  side.timing.ms = 0
  side.timing.n = 0
  const t = performance.now()
  const result = await fn()
  return { result, wall: performance.now() - t, db: side.timing.ms, queries: side.timing.n }
}

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]
const entry = (p) => `${p.id} ${p.reason}${p.via ? ` ${p.via.handle} ${p.via.action} +${p.via.others}` : ''}`

const before = await load(beforeRoot, 'before')
const after = await load(afterRoot, 'after')
const { rows: viewers } = viewersFile
  ? { rows: JSON.parse(await readFile(viewersFile, 'utf8')) }
  : { rows: [] }

// The moment both rank as of: the start of this minute.
const moment = new Date(Math.floor(Date.now() / 60_000) * 60_000).toISOString()
console.log(`moment ${moment}, ${viewers.length} viewers\n`)

const shared = await timed(after, () => after.service.discoverRankings.of(moment))
console.log(
  `after: the minute's shared ranking: ${shared.result.ids.length} posts in the window, ${shared.wall.toFixed(0)} ms (${shared.db.toFixed(0)} ms in Postgres, including reading the rows)`,
)
const mem = process.memoryUsage()
console.log(`  process heap ${(mem.heapUsed / 1e6).toFixed(0)} MB\n`)

const results = []
for (const v of viewers) {
  const runs = { before: [], after: [], afterPage: [] }
  let lists
  for (let run = 0; run < 3; run++) {
    const b = await timed(before, () => before.service.discover(v.id, 100, { at: moment }))
    const a = await timed(after, () => after.service.discover(v.id, 100, { at: moment }))
    const p = await timed(after, () => after.service.discover(v.id, 30, { at: moment }))
    runs.before.push(b)
    runs.after.push(a)
    runs.afterPage.push(p)
    lists ??= { before: b.result.posts.map(entry), after: a.result.posts.map(entry) }
  }
  const same = JSON.stringify(lists.before) === JSON.stringify(lists.after)
  const firstDiff = same ? -1 : lists.before.findIndex((e, i) => e !== lists.after[i])
  const row = {
    viewer: v.label,
    follows: v.follows,
    communities: v.communities,
    beforeMs: median(runs.before.map((r) => r.wall)),
    beforeDbMs: median(runs.before.map((r) => r.db)),
    afterMs: median(runs.after.map((r) => r.wall)),
    afterDbMs: median(runs.after.map((r) => r.db)),
    afterPageMs: median(runs.afterPage.map((r) => r.wall)),
    afterPageDbMs: median(runs.afterPage.map((r) => r.db)),
    posts: lists.after.length,
    same,
    firstDiff,
    diff: same ? null : { before: lists.before.slice(firstDiff, firstDiff + 3), after: lists.after.slice(firstDiff, firstDiff + 3) },
    reasons: Object.entries(
      lists.after.reduce((acc, e) => ({ ...acc, [e.split(' ')[1]]: (acc[e.split(' ')[1]] ?? 0) + 1 }), {}),
    ),
  }
  results.push(row)
  console.log(
    `${v.label.padEnd(28)} before ${row.beforeMs.toFixed(0).padStart(6)} ms (db ${row.beforeDbMs.toFixed(0).padStart(6)})  after ${row.afterMs
      .toFixed(1)
      .padStart(6)} ms (db ${row.afterDbMs.toFixed(1).padStart(5)})  page of 30: ${row.afterPageMs.toFixed(1)} ms (db ${row.afterPageDbMs.toFixed(1)})  ${
      same ? 'same list' : `differs at ${firstDiff}`
    }`,
  )
}
await writeFile(new URL('./results.json', import.meta.url), JSON.stringify({ moment, sharedMs: shared.wall, sharedDbMs: shared.db, window: shared.result.ids.length, results }, null, 2))
await before.pool.end()
await after.pool.end()
