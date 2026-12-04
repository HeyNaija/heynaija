// node --expose-gc shared.mjs <checkout> <database url> [minutes]
// Times the shared ranking for `minutes` consecutive minutes (the first cold if
// Postgres was just restarted) and the heap each kept ranking holds.
import { performance } from 'node:perf_hooks'
const [, , root, url, minutes = '10'] = process.argv
const { createDb } = await import(`${root}/packages/db/dist/index.js`)
const { PostsService } = await import(`${root}/apps/api/dist/posts/posts.service.js`)
const { db, pool } = createDb(url, { max: 4 })
let dbMs = 0
const query = pool.query.bind(pool)
pool.query = (...args) => { const t = performance.now(); const p = query(...args); const d = () => (dbMs += performance.now() - t); p.then(d, d); return p }
const service = new PostsService(db)
await db.execute((await import(`${root}/apps/api/node_modules/drizzle-orm/index.js`)).sql`select 1`)
const heap = () => { global.gc(); global.gc(); return process.memoryUsage().heapUsed }
const base = heap()
const now = Math.floor(Date.now() / 60_000) * 60_000
const out = []
for (let m = 0; m < Number(minutes); m++) {
  const asOf = new Date(now - m * 60_000).toISOString()
  dbMs = 0
  const t = performance.now()
  const r = await service.discoverRankings.of(asOf)
  const wall = performance.now() - t
  const h = heap()
  out.push({ asOf, posts: r.ids.length, authors: r.byAuthor.size, wall: Math.round(wall), db: Math.round(dbMs), heapMB: +((h - base) / 1e6).toFixed(1) })
  console.log(JSON.stringify(out.at(-1)))
}
const t = performance.now()
await service.discoverRankings.of(new Date(now).toISOString())
console.log(`kept minute again: ${(performance.now() - t).toFixed(2)} ms; rss ${(process.memoryUsage().rss / 1e6).toFixed(0)} MB`)
await pool.end()
