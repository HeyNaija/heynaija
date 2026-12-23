import { randomUUID } from 'node:crypto'
import { gunzipSync } from 'node:zlib'
import { type Db, ORG_KINDS, orgNames, orgSites, orgs } from '@heynaija/db'
import { and, eq, inArray, isNull, sql } from 'drizzle-orm'
import { NIGERIAN_STATES } from './nigeria-places.js'
import { searchNameOf, slugBaseOf } from './school-names.js'
import { checkedText, FIRST_YEAR, isUniqueViolation, lagosYear, type OrgKind, type Place } from './schools.service.js'

// Seeding the list of schools (docs/adr/0054): public lists of schools (NUC's
// universities, NBTE's polytechnics, NCCE's colleges of education, the unity
// schools) imported once, so the first members find their school already there.
// A seeded school is like any other: no one added it, and members correct it with
// the rules of docs/adr/0052. Each entry keeps its key in `orgs.seed_key`, so the
// import can run again, after a new list is added, without adding anything twice.
// A list can also be a file outside this repository (docs/adr/0057), of any length.

/** One school in a list (apps/api/src/schools/seed/*.json, or a file given to the command). */
export type SeedEntry = {
  /** Never changes once imported, even when the name is corrected: the import knows the school by it. */
  key: string
  name: string
  /** As the list's publisher gives it. Kept for whoever checks the list; not imported. */
  ownership?: 'federal' | 'state' | 'private'
  /** The state's name as apps/api/src/schools/nigeria-places.ts writes it. */
  state: string
  lga?: string | null
  town: string
  opened?: number | null
  /** Open unless the list says no source shows whether it still runs. */
  operating?: 'open' | 'unknown'
  shortForms?: string[]
  /** Earlier names; `to` is the year it changed. */
  formerNames?: { name: string; from?: number | null; to: number }[]
}

export type SeedList = {
  /** The first part of each entry's seed key, such as "universities". Never changes. */
  list: string
  kind: OrgKind
  sources: { url: string; what: string; checked: string }[]
  schools: SeedEntry[]
}

/** The list in a file kept outside this repository: JSON, or JSON in gzip. Its entries are checked by checkSeedLists. */
export function seedListFrom(bytes: Buffer): SeedList {
  const gzip = bytes[0] === 0x1f && bytes[1] === 0x8b
  const list = JSON.parse((gzip ? gunzipSync(bytes) : bytes).toString('utf8')) as Partial<SeedList> | null
  if (typeof list?.list !== 'string' || !Array.isArray(list.sources) || !Array.isArray(list.schools)) {
    throw new Error('That file is not a list of schools: it needs list, kind, sources and schools.')
  }
  return list as SeedList
}

/** An entry as it will be kept. */
export type SeedSchool = {
  seedKey: string
  kind: OrgKind
  /** "University of Ibadan, Ibadan": for the import's report. */
  label: string
  name: string
  names: { name: string; searchName: string; shortForm: boolean; fromYear: number | null; toYear: number | null }[]
  place: Place
  openedYear: number | null
  operating: 'open' | 'unknown'
}

const KEY = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
// More than a member gives when adding a school (3), for a school formed from two: members can add more later too.
const MAX_SEED_SHORT_FORMS = 5

/** Every entry of `lists` checked as a member's new school would be, or what is wrong with each one that is not. */
export function checkSeedLists(lists: readonly SeedList[], now = new Date()): { schools: SeedSchool[]; problems: string[] } {
  const schools: SeedSchool[] = []
  const problems: string[] = []
  const thisYear = lagosYear(now)
  const listNames = new Set<string>()
  // The same name in the same state twice, across every list, now or before (a college
  // of education that became a university, in both lists): one of them is a mistake.
  // Primary schools share names all over a state ("Central Primary School"), so there
  // it is the same name in the same town, among primary schools only.
  const named = new Map<string, string>()

  for (const list of lists) {
    if (!KEY.test(list.list) || listNames.has(list.list)) problems.push(`${list.list}: a list needs a name of its own, in lower case with dashes`)
    listNames.add(list.list)
    if (!(ORG_KINDS as readonly string[]).includes(list.kind)) problems.push(`${list.list}: "${list.kind}" is not a kind of school`)
    if (list.sources.length === 0) problems.push(`${list.list}: say where the list comes from`)
    const keys = new Set<string>()

    for (const entry of list.schools) {
      const at = `${list.list}:${entry.key}`
      const wrong = (what: string) => problems.push(`${at}: ${what}`)
      if (!KEY.test(entry.key)) wrong('the key can have lower-case letters, digits and dashes only')
      if (keys.has(entry.key)) wrong('another entry in the list has this key')
      keys.add(entry.key)

      const text = (value: string, what: 'name' | 'shortForm' | 'town'): string | null => {
        try {
          return checkedText(value, what)
        } catch (err) {
          wrong(`"${value}": ${(err as Error).message}`)
          return null
        }
      }
      const year = (value: number | null | undefined, what: string): number | null => {
        if (value === null || value === undefined) return null
        if (!Number.isInteger(value) || value < FIRST_YEAR || value > thisYear) {
          wrong(`${what} (${value}) must be from ${FIRST_YEAR} to ${thisYear}`)
          return null
        }
        return value
      }

      const name = text(entry.name, 'name')
      const town = text(entry.town, 'town')
      const state = NIGERIAN_STATES.find((s) => s.name === entry.state)
      if (!state) wrong(`"${entry.state}" is not a state's name as nigeria-places.ts writes it`)
      const lga = entry.lga ? state?.lgas.find((l) => l.name === entry.lga) : undefined
      if (entry.lga && state && !lga) wrong(`"${entry.lga}" is not an LGA of ${state.name}`)
      const primary = list.kind === 'primary_school'
      if (primary && !entry.lga) wrong('a primary school needs its LGA, because many share a name')
      const openedYear = year(entry.opened, 'the year it opened')
      const operating = entry.operating ?? 'open'
      if (operating !== 'open' && operating !== 'unknown') wrong(`"${operating}" is not open or unknown`)

      const shortForms = [...new Set((entry.shortForms ?? []).map((short) => text(short, 'shortForm')))]
      if (shortForms.length > MAX_SEED_SHORT_FORMS) wrong(`give at most ${MAX_SEED_SHORT_FORMS} short forms`)
      const formerNames = (entry.formerNames ?? []).map((former) => {
        // Without it, the old name could be shown as the name it has now: give it as a short form instead.
        if (former.to === null || former.to === undefined) wrong(`give the year "${former.name}" changed, or make it a short form`)
        const to = year(former.to, `the year "${former.name}" changed`)
        const from = year(former.from, `the year "${former.name}" began`)
        if (from !== null && to !== null && from > to) wrong(`"${former.name}" begins after it changed`)
        return { name: text(former.name, 'name'), from, to }
      })
      // Search leaves a school out of the years before it opened, so a college that became
      // a university keeps the year the college opened, not the year it was converted.
      if (openedYear !== null && formerNames.some((f) => (f.from !== null ? f.from < openedYear : f.to !== null && f.to <= openedYear))) {
        wrong(`it opened after one of its earlier names was in use: give the year the first of them began, or no year`)
      }
      // The name it has now, used since its last change.
      const changed = formerNames.reduce<number | null>((last, former) => (former.to !== null && (last === null || former.to > last) ? former.to : last), null)

      if (name === null || town === null || !state || shortForms.includes(null) || formerNames.some((f) => f.name === null)) continue
      const searchName = searchNameOf(name)
      if (!searchName) {
        wrong('the name needs letters')
        continue
      }
      const area = primary ? `primary ${state.slug} ${lga?.slug} ${searchNameOf(town)}` : state.slug
      for (const fullName of new Set([searchName, ...formerNames.map((former) => searchNameOf(former.name!))])) {
        const other = named.get(`${area} ${fullName}`)
        if (other) wrong(`${other} has the name "${fullName}" in the same ${primary ? 'town' : 'state'}, now or before`)
        named.set(`${area} ${fullName}`, at)
      }

      schools.push({
        seedKey: at,
        kind: list.kind,
        label: `${name}, ${town}`,
        name,
        names: [
          { name, searchName, shortForm: false, fromYear: changed, toYear: null },
          ...formerNames.map((former) => ({ name: former.name!, searchName: searchNameOf(former.name!), shortForm: false, fromYear: former.from, toYear: former.to })),
          ...shortForms
            .filter((short): short is string => short !== null && short !== name)
            .map((short) => ({ name: short, searchName: searchNameOf(short), shortForm: true, fromYear: null, toYear: null })),
        ],
        place: { country: 'NG', state: state.slug, lga: lga?.slug ?? null, town, landmark: null },
        openedYear,
        operating,
      })
    }
  }
  return { schools, problems }
}

export type SeedReport = {
  /** Added now, or to be added when the import runs with apply. */
  added: { seedKey: string; label: string; slug: string | null }[]
  /** Imported before, whatever members have done to it since. */
  already: { seedKey: string; slug: string }[]
  /** A school members added under the same name in the same place: given this entry's key instead of a second school. */
  marked: { seedKey: string; label: string; slug: string }[]
  /** A school members added whose name is close: the entry is added all the same, and members can say they are the same school. */
  close: { seedKey: string; label: string; slug: string; name: string }[]
}

/** How many schools the import reads and adds at a time, each batch in one transaction. */
const BATCH = 1000

/**
 * Adds the schools not imported before (only with `apply`; without it, says what it
 * would do). A run that stops half way can run again: it goes on from where it was.
 */
export async function seedSchools(db: Db, schools: readonly SeedSchool[], { apply }: { apply: boolean }): Promise<SeedReport> {
  const report: SeedReport = { added: [], already: [], marked: [], close: [] }
  // Every address in use, read once something is to be added.
  let taken: Set<string> | null = null
  // Schools members added that an entry of this run already stands for.
  const matched = new Set<string>()

  for (let start = 0; start < schools.length; start += BATCH) {
    const batch = schools.slice(start, start + BATCH)
    const before = await db
      .select({ seedKey: orgs.seedKey, slug: orgs.slug })
      .from(orgs)
      .where(inArray(orgs.seedKey, batch.map((school) => school.seedKey)))
    const slugByKey = new Map(before.map((row) => [row.seedKey, row.slug]))
    const fresh = batch.filter((school) => {
      const slug = slugByKey.get(school.seedKey)
      if (slug !== undefined) report.already.push({ seedKey: school.seedKey, slug })
      return slug === undefined
    })
    if (fresh.length === 0) continue

    const alike = await membersSchoolsLike(db, fresh)
    const toAdd: SeedSchool[] = []
    for (const school of fresh) {
      const rows = (alike.get(school.seedKey) ?? []).filter((row) => !matched.has(row.id))
      const same = rows.find((row) => row.same)
      if (same) {
        matched.add(same.id)
        if (apply) await db.update(orgs).set({ seedKey: school.seedKey }).where(and(eq(orgs.id, same.id), isNull(orgs.seedKey)))
        report.marked.push({ seedKey: school.seedKey, label: school.label, slug: same.slug })
        continue
      }
      const reported = new Set<string>()
      for (const row of rows) {
        if (!row.here || reported.has(row.id)) continue
        reported.add(row.id)
        report.close.push({ seedKey: school.seedKey, label: school.label, slug: row.slug, name: row.name })
      }
      toAdd.push(school)
    }

    if (!apply) {
      for (const school of toAdd) report.added.push({ seedKey: school.seedKey, label: school.label, slug: null })
      continue
    }
    for (let attempt = 0; toAdd.length > 0; attempt++) {
      taken ??= new Set((await db.select({ slug: orgs.slug }).from(orgs)).map((row) => row.slug))
      try {
        const slugs = await addAll(db, toAdd, taken)
        toAdd.forEach((school, i) => report.added.push({ seedKey: school.seedKey, label: school.label, slug: slugs[i]! }))
        break
      } catch (err) {
        // A member took one of the addresses a moment before: read them again.
        taken = null
        if (attempt < 3 && isUniqueViolation(err, 'orgs_slug_unique')) continue
        throw err
      }
    }
  }

  // Search waits on this after a long list: without it Postgres keeps the new names in
  // an unsorted part of the index, and plans for the few schools there were before.
  if (apply && report.added.length > 0) await db.execute(sql`vacuum (analyze) orgs, org_names, org_sites`)
  return report
}

type Alike = { seed_key: string; id: string; slug: string; name: string; same: boolean; here: boolean }

/**
 * Schools members added that each entry may be, by its seed key, best first: `same`
 * has the entry's name in the same state (for a primary school, in the same town), and
 * the rest have a close name. `here` is false for one merged into another school.
 * Primary schools are compared with primary schools only, in the same LGA.
 */
async function membersSchoolsLike(db: Db, schools: readonly SeedSchool[]): Promise<Map<string, Alike[]>> {
  // One row for each name an entry has or had.
  const rows = schools.flatMap((school) => school.names.filter((n) => !n.shortForm).map((n) => ({ school, name: n.searchName })))
  const texts = (value: (row: (typeof rows)[number]) => string | null) => sql`${sql.param(rows.map(value))}::text[]`
  const found = await db.execute<Alike>(sql`
    with wanted(seed_key, kind, state, lga, town, q) as (
      select * from unnest(${texts((r) => r.school.seedKey)}, ${texts((r) => r.school.kind)}, ${texts((r) => r.school.place.state)},
        ${texts((r) => r.school.place.lga)}, ${texts((r) => r.school.place.town)}, ${texts((r) => r.name)})
    ), pairs as (
      select w.seed_key, o.id, o.slug, o.created_at, o.merged_into is null as here, n.name, n.short_form,
        n.search_name = w.q and (w.kind <> 'primary_school' or lower(s.town) = lower(w.town)) as same,
        -- As close as a member's new school would have to be to be offered first (SchoolsService.possibleDuplicates).
        -- Primary schools share so many words that only a name alike as a whole is worth a look.
        case when w.kind = 'primary_school' then similarity(w.q, n.search_name) >= 0.6
          else word_similarity(w.q, n.search_name) >= 0.55 or word_similarity(n.search_name, w.q) >= 0.55 or similarity(w.q, n.search_name) >= 0.4
        end as close
      from orgs o
      join org_sites s on s.org_id = o.id and s.country = 'NG'
      join org_names n on n.org_id = o.id
      join wanted w on w.state = s.state and (w.kind = 'primary_school') = (o.kind = 'primary_school')
        and (w.kind <> 'primary_school' or s.lga is null or s.lga = w.lga)
      where o.seed_key is null
    )
    select seed_key, id, slug, name, same, here from pairs
    where same or close
    order by here desc, created_at, id, short_form, name`)
  const byKey = new Map<string, Alike[]>()
  for (const row of found.rows) byKey.set(row.seed_key, [...(byKey.get(row.seed_key) ?? []), row])
  return byKey
}

/** Adds `schools` in one transaction, each at the first free address, which it adds to `taken`. */
async function addAll(db: Db, schools: readonly SeedSchool[], taken: Set<string>): Promise<string[]> {
  const rows = schools.map((school) => {
    const base = slugBaseOf(school.name, school.place.town)
    let slug = base
    for (let n = 2; taken.has(slug); n++) slug = `${base}-${n}`
    taken.add(slug)
    return { school, id: randomUUID(), slug }
  })
  await db.transaction(async (tx) => {
    await tx.insert(orgs).values(
      rows.map(({ school, id, slug }) => ({ id, slug, kind: school.kind, operating: school.operating, openedYear: school.openedYear, seedKey: school.seedKey })),
    )
    await tx.insert(orgNames).values(rows.flatMap(({ school, id }) => school.names.map((n) => ({ orgId: id, ...n }))))
    await tx.insert(orgSites).values(rows.map(({ school, id }) => ({ orgId: id, ...school.place })))
  })
  return rows.map((row) => row.slug)
}
