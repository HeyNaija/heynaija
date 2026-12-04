// Makes one load-test member a Trivia host, as the site requires: a site moderator
// (what `pnpm mod:grant` sets) who has given an age of 18 or over (an
// age_assurances row, as /join writes one). Then signs them in and writes their
// session cookie to loadtest/.trivia-host.json for k6/trivia.js.
//
//   pnpm --filter @heynaija/loadtest trivia-host
//
// The host is the last member with a Kratos identity: sessions.mjs hands out the
// first ones, and k6/trivia.js leaves the host out of the players either way (a
// host may not answer). On a throwaway stack (cluster heynaija-loadtest) it also
// turns the games and trivia flags on for everyone, since production's defaults
// may have them off; a dev database already has every flag on, so it is left alone.
// clean.mjs undoes all of it with the rest of the load-test data.
import { writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { signIn } from './lib/sign-in.mjs'
import { connectToThrowaway, die } from './lib/target.mjs'

const { values: args } = parseArgs({
  options: { out: { type: 'string', default: fileURLToPath(new URL('.trivia-host.json', import.meta.url)) } },
})

const pool = await connectToThrowaway()
const { rows: [host] } = await pool.query(`select idx, id from loadtest_members where kratos order by idx desc limit 1`)
if (!host) die('no load-test users with Kratos identities; run seed.mjs first')

await pool.query(`update members set role = 'moderator' where id = $1`, [host.id])
await pool.query(
  `insert into restricted.age_assurances (member_id, band, method, birth_date)
   values ($1, '18_plus', 'self_declared', '1990-01-01') on conflict do nothing`,
  [host.id],
)
const { rows: [{ cluster }] } = await pool.query(`select current_setting('cluster_name') as cluster`)
if (cluster === 'heynaija-loadtest') {
  await pool.query(
    `insert into feature_flags (key, enabled) values ('games', true), ('trivia', true)
     on conflict (key) do update set enabled = true, updated_at = now()`,
  )
  // The API reads flags from a snapshot it refreshes every few seconds.
  console.log('games and trivia are on for everyone (the API sees it within 5 s)')
}
await pool.end()

const session = await signIn(host.idx)
await writeFile(args.out, JSON.stringify(session))
console.log(`@${session.handle} hosts -> ${args.out}`)
