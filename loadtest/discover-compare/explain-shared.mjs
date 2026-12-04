// EXPLAIN (ANALYZE, BUFFERS) of one checkout's queries for a Discover moment.
//
//   node explain-shared.mjs <checkout> <database url> <moment> [method] [viewer]
//
// method: sharedDiscover (default), discoverReader (needs viewer), or rankDiscover
// (the staging checkout's per-reader statement; needs viewer).
const [, , root, url, moment, method = 'sharedDiscover', viewer] = process.argv
const { sql } = await import(`${root}/apps/api/node_modules/drizzle-orm/index.js`)
const { createDb } = await import(`${root}/packages/db/dist/index.js`)
const { PostsService } = await import(`${root}/apps/api/dist/posts/posts.service.js`)
const { db, pool } = createDb(url, { max: 2 })
const service = new PostsService(db)
const execute = db.execute.bind(db)
class Explained extends Error {}
const explainNext = () => {
  db.execute = async (q) => {
    const { rows } = await execute(sql`explain (analyze, buffers) ${q}`)
    console.log(rows.map((r) => r['QUERY PLAN']).join('\n'))
    throw new Explained()
  }
}
try {
  if (method === 'sharedDiscover') {
    explainNext()
    await service.sharedDiscover(moment)
  } else if (method === 'discoverReader') {
    const shared = await service.discoverRankings.of(moment)
    explainNext()
    await service.discoverReader(viewer, shared)
  } else {
    explainNext()
    await service.rankDiscover(viewer, moment, 31, null)
  }
} catch (e) {
  if (!(e instanceof Explained)) throw e
}
await pool.end()
