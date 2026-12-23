// Adds the public lists of schools (docs/adr/0054) that are not on the list yet.
// Usage:
//   pnpm schools:seed                        says what it would add, and writes nothing
//   pnpm schools:seed --apply                adds them
//   pnpm schools:seed --list universities    one list only (--list can be given more than once)
//   pnpm schools:seed --file <path>          a list kept outside this repository (docs/adr/0057), alone;
//                                            JSON, or JSON in gzip, and "-" reads it from standard input
// In a deployment: docker compose exec api node dist/cli/school-seed.js [--apply]
import { readFile } from 'node:fs/promises'
import { buffer } from 'node:stream/consumers'
import { parseArgs } from 'node:util'
import { createDb } from '@heynaija/db'
import { checkSeedLists, type SeedList, seedListFrom, seedSchools } from '../schools/school-seed.js'
import { SEED_LISTS } from '../schools/seed/index.js'

const { values } = parseArgs({
  options: { apply: { type: 'boolean', default: false }, list: { type: 'string', multiple: true }, file: { type: 'string' } },
})
const lists = [...SEED_LISTS]
if (values.file) lists.push(await listIn(values.file))
const names = lists.map((list) => list.list)
const chosen = values.list?.length ? values.list : values.file ? names.slice(-1) : names
const unknown = chosen.filter((name) => !names.includes(name))
if (unknown.length > 0) {
  console.error(`No list called ${unknown.join(', ')}. The lists are: ${names.join(', ')}.`)
  process.exit(1)
}

// Every list is checked, even when one is chosen: two lists can hold the same school.
const { schools, problems } = checkSeedLists(lists)
if (problems.length > 0) {
  console.error(`The lists need fixing first (${problems.length}):`)
  for (const problem of problems) console.error(`  ${problem}`)
  process.exit(1)
}

const url = process.env.DATABASE_URL
if (!url) throw new Error('DATABASE_URL is not set')
const { db, pool } = createDb(url)
try {
  const apply = values.apply
  const report = await seedSchools(
    db,
    schools.filter((school) => chosen.includes(school.seedKey.split(':')[0]!)),
    { apply },
  )
  for (const name of chosen) {
    const inList = <T extends { seedKey: string }>(rows: T[]) => rows.filter((row) => row.seedKey.startsWith(`${name}:`))
    const added = inList(report.added)
    const marked = inList(report.marked)
    const same = marked.length > 0 ? `, ${marked.length} added by members under the same name` : ''
    console.log(`${name}: ${added.length} ${apply ? 'added' : 'to add'}, ${inList(report.already).length} already here${same}`)
    for (const row of marked) console.log(`  same name: ${row.label} is /schools/${row.slug}`)
    for (const row of inList(report.close)) {
      console.log(`  check: ${row.label} may be /schools/${row.slug} ("${row.name}"), which members added`)
    }
  }
  if (report.close.length > 0) {
    console.log('A school to check is added all the same. If it is the same school, its members can say so on its page.')
  }
  if (!apply) console.log('Nothing was written. Run again with --apply to add them.')
} catch (err) {
  console.error((err as Error).message)
  process.exitCode = 1
} finally {
  await pool.end()
}

/** The list in a file, or from standard input for "-". */
async function listIn(path: string): Promise<SeedList> {
  return seedListFrom(path === '-' ? await buffer(process.stdin) : await readFile(path))
}
