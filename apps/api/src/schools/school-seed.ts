import { type Db, ORG_KINDS, orgNames, orgSites, orgs } from '@heynaija/db'
import { sql } from 'drizzle-orm'
import { NIGERIAN_STATES } from './nigeria-places.js'
import { searchNameOf, slugBaseOf } from './school-names.js'
import { checkedText, FIRST_YEAR, freeSlugIn, isUniqueViolation, lagosYear, type OrgKind, type Place } from './schools.service.js'

// Seeding the list of schools (docs/adr/0054): public lists of schools (NUC's
// universities, NBTE's polytechnics, NCCE's colleges of education, the unity
// schools) imported once, so the first members find their school already there.
// A seeded school is like any other: no one added it, and members correct it with
// the rules of docs/adr/0052. Each entry keeps its key in `orgs.seed_key`, so the
// import can run again, after a new list is added, without adding anything twice.

/** One school in a list file (apps/api/src/schools/seed/*.json). */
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
      for (const fullName of new Set([searchName, ...formerNames.map((former) => searchNameOf(former.name!))])) {
        const other = named.get(`${state.slug} ${fullName}`)
        if (other) wrong(`${other} has the name "${fullName}" in the same state, now or before`)
        named.set(`${state.slug} ${fullName}`, at)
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
  /** A school members added under the same name in the same state: given this entry's key instead of a second school. */
  marked: { seedKey: string; label: string; slug: string }[]
  /** A school members added whose name is close: the entry is added all the same, and members can say they are the same school. */
  close: { seedKey: string; label: string; slug: string; name: string }[]
}

/** Adds the schools not imported before (only with `apply`; without it, says what it would do). */
export async function seedSchools(db: Db, schools: readonly SeedSchool[], { apply }: { apply: boolean }): Promise<SeedReport> {
  const report: SeedReport = { added: [], already: [], marked: [], close: [] }
  for (const school of schools) {
    const [before] = (await db.execute<{ slug: string }>(sql`select slug from orgs where seed_key = ${school.seedKey}`)).rows
    if (before) {
      report.already.push({ seedKey: school.seedKey, slug: before.slug })
      continue
    }

    const fullNames = school.names.filter((n) => !n.shortForm).map((n) => n.searchName)
    const inState = sql`exists (select 1 from org_sites s where s.org_id = o.id and s.country = 'NG' and s.state = ${school.place.state})`
    // Search names hold only letters, digits and spaces, so "|" can join them.
    const names = sql`string_to_array(${fullNames.join('|')}::text, '|')`
    const [same] = (
      await db.execute<{ id: string; slug: string }>(sql`
        select o.id, o.slug from orgs o
        where o.seed_key is null and ${inState}
          and exists (select 1 from org_names n where n.org_id = o.id and n.search_name = any(${names}))
        order by (o.merged_into is null) desc, o.created_at
        limit 1`)
    ).rows
    if (same) {
      if (apply) await db.update(orgs).set({ seedKey: school.seedKey }).where(sql`${orgs.id} = ${same.id} and ${orgs.seedKey} is null`)
      report.marked.push({ seedKey: school.seedKey, label: school.label, slug: same.slug })
      continue
    }

    // As close as a member's new school would have to be to be offered first (SchoolsService.possibleDuplicates).
    const close = (
      await db.execute<{ slug: string; name: string }>(sql`
        select distinct on (o.id) o.slug, n.name from org_names n join orgs o on o.id = n.org_id, unnest(${names}) as q
        where o.seed_key is null and o.merged_into is null and ${inState}
          and (word_similarity(q, n.search_name) >= 0.55 or word_similarity(n.search_name, q) >= 0.55 or similarity(q, n.search_name) >= 0.4)
        order by o.id, n.short_form, n.name`)
    ).rows
    for (const row of close) report.close.push({ seedKey: school.seedKey, label: school.label, slug: row.slug, name: row.name })

    report.added.push({ seedKey: school.seedKey, label: school.label, slug: apply ? await add(db, school) : null })
  }
  return report
}

async function add(db: Db, school: SeedSchool): Promise<string> {
  const base = slugBaseOf(school.name, school.place.town)
  for (let attempt = 0; ; attempt++) {
    const slug = await freeSlugIn(db, base)
    try {
      await db.transaction(async (tx) => {
        const [org] = await tx
          .insert(orgs)
          .values({ slug, kind: school.kind, operating: school.operating, openedYear: school.openedYear, seedKey: school.seedKey })
          .returning({ id: orgs.id })
        const orgId = org!.id
        await tx.insert(orgNames).values(school.names.map((n) => ({ orgId, ...n })))
        await tx.insert(orgSites).values({ orgId, ...school.place })
      })
      return slug
    } catch (err) {
      // Someone took the same address a moment before: try the next one.
      if (attempt < 3 && isUniqueViolation(err, 'orgs_slug_unique')) continue
      throw err
    }
  }
}
