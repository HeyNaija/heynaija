// Signs the seeded load-test users in, the way a browser does (emailed code
// through the web app's /kratos proxy), and writes their session cookies to
// loadtest/.sessions.json for k6. Sign-in is passwordless, so the codes are read
// from Mailpit: the throwaway stack must send its email there, never to a real
// mail provider (docs/loadtest.md).
//
//   pnpm --filter @heynaija/loadtest sessions --count=500
//
// Sessions last 14 days (infra/kratos/kratos.yml), so this runs once per stack,
// not once per test. Signing in is its own load test: --concurrency raises it.
import { writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { signIn } from './lib/sign-in.mjs'
import { connectToThrowaway, die } from './lib/target.mjs'

const { values: args } = parseArgs({
  options: {
    count: { type: 'string', default: '500' },
    concurrency: { type: 'string', default: '10' },
    out: { type: 'string', default: fileURLToPath(new URL('.sessions.json', import.meta.url)) },
  },
})

const pool = await connectToThrowaway()
const { rows: users } = await pool.query(
  `select idx, id from loadtest_members where kratos order by idx limit $1`,
  [Number(args.count)],
)
await pool.end()
if (!users.length) die('no load-test users with Kratos identities; run seed.mjs first')

const sessions = []
const queue = [...users]
const t = Date.now()
await Promise.all(
  Array.from({ length: Number(args.concurrency) }, async () => {
    for (let u = queue.shift(); u; u = queue.shift()) {
      sessions.push(await signIn(u.idx))
      if (sessions.length % 100 === 0) console.log(`${sessions.length}/${users.length} signed in`)
    }
  }),
)
await writeFile(args.out, JSON.stringify(sessions))
console.log(`${sessions.length} sessions in ${((Date.now() - t) / 1000).toFixed(0)}s -> ${args.out}`)
