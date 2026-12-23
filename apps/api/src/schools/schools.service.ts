import { type Db, memberOrgs, ORG_FINDABLE, ORG_KINDS, ORG_OPERATING, orgNames, orgSites, orgs } from '@heynaija/db'
import { Inject, Injectable } from '@nestjs/common'
import { and, eq, gte, sql, type SQL } from 'drizzle-orm'
import { countsAsAdult } from '../governance/adult-content.js'
import { isAdultFor } from '../governance/age.js'
import { ageStatusOf } from '../governance/governance.service.js'
import { DB } from '../tokens.js'
import { COUNTRY_CODES } from './countries.js'
import { lgaBySlug, NIGERIAN_STATES, stateBySlug, slugify } from './nigeria-places.js'
import { hasBlockedWord } from './blocked-words.js'
import { checkPlaceText, keyWordsOf, searchNameOf, slugBaseOf, TEXT_LIMITS } from './school-names.js'
import { sameSet, setOf, setYearOf } from './sets.js'

// Find your set, step 1 (docs/adr/0050): the list of schools, which members add
// themselves, and each member's own schools with their years. Who can see whom is
// in school-people.ts (step 2, docs/adr/0051).

export type OrgKind = (typeof ORG_KINDS)[number]
export type Findable = (typeof ORG_FINDABLE)[number]
export type Operating = (typeof ORG_OPERATING)[number]

/** How many people, as a page may show it: 0, `a_few` (1 or 2), or the number from 3 up. */
export type People = number | 'a_few'
export const peopleOf = (n: number): People => (n >= 3 ? n : n > 0 ? 'a_few' : 0)

/** At most this many schools per member at once. */
export const MAX_SCHOOLS = 6
/** At most this many new schools per member in NEW_SCHOOLS_WINDOW_DAYS. */
export const MAX_NEW_SCHOOLS = 3
export const NEW_SCHOOLS_WINDOW_DAYS = 30
/** Other names and short forms given with a new school. */
export const MAX_OTHER_NAMES = 3
/** The earliest year anyone may give. */
export const FIRST_YEAR = 1900
/** The longest stay at one school, in years from start to end. */
export const LONGEST_STAY = 15
/** How far ahead a university, polytechnic or college of education's last year may be, for members still there. */
export const YEARS_AHEAD = 7
/** How far from the year you finished the set you pick may be: a class repeated, or one skipped. */
export const SET_FROM_FINISHING = 2
/** How long after the year you left early your class may have finished, as from JSS1 to SS3. */
export const SET_AFTER_LEAVING = 6
/** How far apart your two sets at one school may be: a class repeated, or an extra year. */
export const SETS_APART = 2

export type Place = { country: string; state: string | null; lga: string | null; town: string; landmark: string | null }
export type PlaceView = Place & { id: string; stateName: string | null; lgaName: string | null; fromYear: number | null; toYear: number | null }

/** A school in a list: its name and place as they were in the year asked about, or as they are now. */
export type SchoolSummary = {
  slug: string
  kind: OrgKind
  name: string
  place: PlaceView | null
  operating: Operating
  closedYear: number | null
}

/** A school found by search: with how many people were there in the year asked about (or ever), and whether it is one of yours. */
export type SchoolResult = SchoolSummary & { people: People; mine: boolean }

export type Entry = {
  startYear: number
  endYear: number
  leftEarly: boolean
  siteId: string | null
  findable: Findable
  onProfile: boolean
  /** Who is who (docs/adr/0051): the name you went by there, a maiden name or a nickname. */
  knownAs: string | null
  /** Your class or house (a secondary school), or your course or department. */
  classOrCourse: string | null
  /**
   * The set you picked (docs/adr/0051, picking your set), by the year it finished:
   * the class you were in when you left early, or your set after repeating a class.
   * Null: your set is the year you finished, or none if you left early (setOf).
   */
  setYear: number | null
  /**
   * A second set you were in there, after repeating a class or an extra year: never
   * your set, at most SETS_APART years from it, and only while you have one. Null: none.
   */
  otherSetYear: number | null
}

/**
 * Your years and choices as a member sends them. Who is who and your set left out
 * mean "as they are", so an app that does not know those fields yet never empties
 * them; null or blank empties one.
 */
export type EntryInput = Omit<Entry, 'knownAs' | 'classOrCourse' | 'setYear' | 'otherSetYear'> & {
  knownAs?: string | null
  classOrCourse?: string | null
  setYear?: number | null
  otherSetYear?: number | null
}

/** One of your schools: your years, your choices, and how many of your set and of your years have added it too. */
export type MySchool = SchoolSummary & {
  entry: Entry
  addedAt: string
  /** People in your set, or in either of your two: null if you are in none (you left early and picked none). */
  set: People | null
  /** People whose years overlap with yours, outside your sets: your seniors and juniors, as the Around your years list. */
  years: People
}

export type SchoolPage = SchoolSummary & {
  openedYear: number | null
  /** Its names over the years; each `id` is what a change to it names (docs/adr/0052). */
  names: { id: string; name: string; fromYear: number | null; toYear: number | null }[]
  shortForms: { id: string; name: string }[]
  places: PlaceView[]
  /** Everyone who has added it, other than you. */
  people: People
  /** The sets with 3 or more people in them, newest first. */
  sets: { year: number; people: number }[]
  /**
   * Your years and choices here, how many people you hid from your lists here
   * (docs/adr/0051), and the school you added if a merge brought you here (docs/adr/0052).
   */
  mine: (Entry & { addedAt: string; hidden: number; mergedFrom: { slug: string; name: string } | null }) | null
  /** Site moderators locked its details (docs/adr/0052). */
  locked: boolean
  /** Merged into another school: its address, where the page goes instead. */
  mergedInto: string | null
  /** Changes and merges waiting for answers here. */
  waiting: number
  /** You are a site moderator, who can lock it and undo changes at once. */
  moderator: boolean
}

export type SearchQuery = { country: string; state?: string; lga?: string; town?: string; year?: number; q?: string }

export type NewSchool = {
  kind: OrgKind
  name: string
  otherNames: string[]
  place: Place
  operating: Operating
  closedYear: number | null
  entry: Omit<EntryInput, 'siteId'>
  /** True once the member has seen the schools it may be, and said theirs is different. */
  confirmNew: boolean
}

/**
 * Why a request is refused, in words a member can act on. `status` is the HTTP
 * status the controller answers with.
 */
export class SchoolRefusedError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: 400 | 403 | 404 | 409 | 429 = 400,
  ) {
    super(message)
  }
}

/** The school being added may already be here: the member chooses one of `matches`, or says theirs is different. */
export class PossibleDuplicatesError extends Error {
  constructor(readonly matches: SchoolResult[]) {
    super('This school may already be here.')
  }
}

const ADULTS_ONLY = () => new SchoolRefusedError('adults_only', 'Find your set is for members aged 18 and over.', 403)
const NOT_FOUND = () => new SchoolRefusedError('not_found', 'That school is not here.', 404)

/** This year in Lagos, which is UTC+1 all year. */
export const lagosYear = (now = new Date()) => new Date(now.getTime() + 60 * 60 * 1000).getUTCFullYear()

/**
 * Kinds a member can add only once they have finished there (docs/adr/0050, 0056), as a
 * refusal names them: the people still there are children. A map of every kind, so a new
 * one has to say which it is.
 */
const FINISHED_ONLY: Readonly<Record<OrgKind, string | null>> = {
  primary_school: 'a nursery or primary school',
  secondary_school: 'a secondary school',
  university: null,
  polytechnic: null,
  college_of_education: null,
}

/** Why a member's years at a school of `kind` cannot be right, or null when they can. */
export function yearsRefusal(kind: OrgKind, years: { startYear: number; endYear: number; leftEarly: boolean }, now = new Date()): SchoolRefusedError | null {
  const thisYear = lagosYear(now)
  const { startYear, endYear, leftEarly } = years
  const refuse = (code: string, message: string) => new SchoolRefusedError(code, message)
  if (!Number.isInteger(startYear) || !Number.isInteger(endYear)) return refuse('years', 'Give the years as numbers, such as 2003.')
  if (startYear < FIRST_YEAR || endYear < FIRST_YEAR) return refuse('years', `Give years from ${FIRST_YEAR} on.`)
  if (startYear > thisYear) return refuse('years', 'The year you started cannot be after this year.')
  if (endYear < startYear) return refuse('years', 'The year you finished cannot be before the year you started.')
  if (endYear - startYear > LONGEST_STAY) return refuse('years', `Give at most ${LONGEST_STAY} years at one school.`)
  if (leftEarly && endYear > thisYear) return refuse('years', 'The year you left cannot be after this year.')
  const finishedOnly = FINISHED_ONLY[kind]
  if (finishedOnly && endYear > thisYear) {
    return refuse('not_finished', `You can add ${finishedOnly} once you have finished there.`)
  }
  if (endYear > thisYear + YEARS_AHEAD) return refuse('years', `The year you finish can be at most ${YEARS_AHEAD} years from now.`)
  return null
}

/**
 * The sets an entry keeps (docs/adr/0051, picking your set): the ones sent, or,
 * left out, the ones it had. The year you finished is kept as null, its default,
 * and an other set the same as your set as none. A set kept from before that no
 * longer fits new years (or your new set) is dropped; one sent is refused.
 */
export function setsToKeep(
  kind: OrgKind,
  entry: { startYear: number; endYear: number; leftEarly: boolean; setYear?: number | null; otherSetYear?: number | null },
  before: { setYear: number | null; otherSetYear: number | null } | null,
  now = new Date(),
): { setYear: number | null; otherSetYear: number | null } {
  const setYear = keep(entry.setYear, before?.setYear ?? null, (year) =>
    !entry.leftEarly && year === entry.endYear ? 'default' : setRefusal(kind, { ...entry, setYear: year }, now),
  )
  const set = setOf({ ...entry, setYear })
  const otherSetYear = keep(entry.otherSetYear, before?.otherSetYear ?? null, (year) =>
    year === set ? 'default' : otherSetRefusal(kind, entry, set, year, now),
  )
  return { setYear, otherSetYear }
}

/**
 * A picked year to keep: the one sent, or, left out, the one from before. Null when
 * there is none or `check` says it is the default; a refusal throws for one sent and
 * drops one kept.
 */
function keep(sent: number | null | undefined, before: number | null, check: (year: number) => SchoolRefusedError | 'default' | null): number | null {
  const year = sent === undefined ? before : sent
  if (year === null) return null
  const verdict = check(year)
  if (verdict === null) return year
  if (verdict === 'default' || sent === undefined) return null
  throw verdict
}

/** Why a second set cannot be right next to your set (`set`, null for none) and these years, or null when it can. */
export function otherSetRefusal(
  kind: OrgKind,
  entry: { startYear: number; endYear: number; leftEarly: boolean },
  set: number | null,
  otherSetYear: number,
  now = new Date(),
): SchoolRefusedError | null {
  if (set === null) return new SchoolRefusedError('other_set', 'Give your set first, then your other set.')
  const fits = setRefusal(kind, { ...entry, setYear: otherSetYear }, now, 'other_set')
  if (fits) return fits
  if (Math.abs(otherSetYear - set) > SETS_APART) {
    return new SchoolRefusedError('other_set', `Your two sets can be at most ${SETS_APART} years apart.`)
  }
  return null
}

/** Why a picked set (your set, or your other set) cannot be right for these years, or null when it can. */
export function setRefusal(
  kind: OrgKind,
  entry: { startYear: number; endYear: number; leftEarly: boolean; setYear: number },
  now = new Date(),
  which: 'set' | 'other_set' = 'set',
): SchoolRefusedError | null {
  const { startYear, endYear, leftEarly, setYear } = entry
  const refuse = (message: string) => new SchoolRefusedError(which, message)
  const yours = which === 'set' ? 'your set' : 'your other set'
  const Yours = which === 'set' ? 'Your set' : 'Your other set'
  const pick = which === 'set' ? 'a set' : 'your other set'
  if (!Number.isInteger(setYear)) return refuse(`Give ${yours} as a year, such as 2009.`)
  if (setYear < startYear) return refuse(`${Yours} cannot have finished before the year you started.`)
  if (leftEarly && (setYear < endYear - SET_FROM_FINISHING || setYear > endYear + SET_AFTER_LEAVING)) {
    return refuse(`Pick ${pick} from ${SET_FROM_FINISHING} years before the year you left to ${SET_AFTER_LEAVING} years after it.`)
  }
  if (!leftEarly && Math.abs(setYear - endYear) > SET_FROM_FINISHING) {
    return refuse(`Pick ${pick} within ${SET_FROM_FINISHING} years of the year you finished.`)
  }
  const thisYear = lagosYear(now)
  const finishedOnly = FINISHED_ONLY[kind]
  if (finishedOnly && setYear > thisYear) return refuse(`You can pick ${pick} at ${finishedOnly} once it has finished.`)
  if (setYear > thisYear + YEARS_AHEAD) return refuse(`${Yours} can finish at most ${YEARS_AHEAD} years from now.`)
  return null
}

/** Whether the years from `from` to `to` cover `year`; an unknown end covers anything. */
const covers = (from: SQL, to: SQL, year: SQL) => sql`((${from} is null or ${from} <= ${year}) and (${to} is null or ${to} >= ${year}))`

/** A year as SQL: a number the caller gave, or a column such as a member's end year. */
const yearSql = (year: number | SQL): SQL => (typeof year === 'number' ? sql`${year}::int` : year)

type Row = {
  id: string
  slug: string
  kind: OrgKind
  operating: Operating
  closed_year: number | null
  opened_year?: number | null
  name: string
  site: {
    id: string
    country: string
    state: string | null
    lga: string | null
    town: string
    landmark: string | null
    from_year: number | null
    to_year: number | null
  } | null
}

const placeView = (site: NonNullable<Row['site']>): PlaceView => ({
  id: site.id,
  country: site.country,
  state: site.state,
  lga: site.lga,
  town: site.town,
  landmark: site.landmark,
  stateName: site.state ? (stateBySlug(site.state)?.name ?? null) : null,
  lgaName: site.state && site.lga ? (lgaBySlug(site.state, site.lga)?.name ?? null) : null,
  fromYear: site.from_year,
  toYear: site.to_year,
})

const summaryOf = (row: Row): SchoolSummary => ({
  slug: row.slug,
  kind: row.kind,
  name: row.name,
  place: row.site ? placeView(row.site) : null,
  operating: row.operating,
  closedYear: row.closed_year,
})

/**
 * The school's name in `year`: one whose years cover it, else its name now (one
 * with no end), else its newest. Short forms are never its name.
 */
export const nameIn = (org: SQL, year: number | SQL | null) => sql`(
  select n.name from org_names n
  where n.org_id = ${org} and not n.short_form
  order by
    ${year === null ? sql`` : sql`case when (n.from_year is not null or n.to_year is not null) and ${covers(sql`n.from_year`, sql`n.to_year`, yearSql(year))} then 0 else 1 end,`}
    (n.to_year is null) desc, n.to_year desc, n.created_at
  limit 1)`

/** Its place in `year`, chosen the same way, as JSON. */
export const siteIn = (org: SQL, year: number | SQL | null) => sql`(
  select json_build_object('id', s.id, 'country', s.country, 'state', s.state, 'lga', s.lga, 'town', s.town,
    'landmark', s.landmark, 'from_year', s.from_year, 'to_year', s.to_year)
  from org_sites s
  where s.org_id = ${org}
  order by
    ${year === null ? sql`` : sql`case when (s.from_year is not null or s.to_year is not null) and ${covers(sql`s.from_year`, sql`s.to_year`, yearSql(year))} then 0 else 1 end,`}
    (s.to_year is null) desc, s.to_year desc, s.created_at
  limit 1)`

/**
 * People at a school other than `viewerId`: active adults, whose years include
 * `year` if one is given. Only adults can add schools; a member whose age is
 * corrected to under 18 drops out of every count at once.
 */
const peopleAt = (org: SQL, viewerId: string, extra: SQL = sql`true`) => sql<number>`(
  select count(*)::int from member_orgs mo join members m on m.id = mo.member_id
  where mo.org_id = ${org} and m.active and mo.member_id <> ${viewerId} and ${extra}
    and ${countsAsAdult(sql`mo.member_id`)})`

/** Kinds with so many schools that names repeat all over a state, and a town tells them apart (docs/adr/0057). */
export const SHARED_NAMES: readonly OrgKind[] = ['primary_school', 'secondary_school']

/** The least of a search's telling words a school must hold, so one shared word of three is not an answer. */
const MIN_TOLD = 0.4
/** The same for "Is it one of these?" about a primary or secondary school: both words of two, or two of three. */
const MIN_SAME_TOLD = 0.6
/** How close a name must be to a search that has only words most names share, such as "Federal Government College". */
const MIN_WHOLE = 0.7
/** The most schools a search with only such words is compared with across the country: more than this, and it needs a state. */
const MOST_ALIKE = 2000

/** How much of `keys` the name `n` and its school's places hold: 1 is every word. */
const toldOf = (keys: readonly string[]) => sql`(select avg(greatest(word_similarity(k.word, n.search_name), (
  select coalesce(max(word_similarity(k.word, lower(concat_ws(' ', s.town, s.lga, s.state)))), 0)
  from org_sites s where s.org_id = n.org_id)))
  from unnest(${sql.param(keys)}::text[]) as k(word))`

@Injectable()
export class SchoolsService {
  constructor(@Inject(DB) private readonly db: Db) {}

  /** Refuses anyone who does not count as an adult: rule 4 of the plan (ADR 0050). */
  async mustBeAdult(memberId: string): Promise<void> {
    if (!isAdultFor(await ageStatusOf(this.db, memberId), 'find_your_set')) throw ADULTS_ONLY()
  }

  /**
   * Schools in a place, in a year, by name: those with a place that matches (or
   * any place, for a search by name alone) and that were there in `year` (or whose
   * years are unknown), best name match first, then the ones most people have added.
   * A search by place alone has secondary, then primary schools last: there are so
   * many. At most 20.
   *
   * Most names share "college" or "university", so the words that tell one school
   * from another decide (docs/adr/0055): "Queens College" finds Queen's College and
   * not every college. A name needs one of them, and they count in the school's town,
   * LGA or state too ("Kings College Lagos"). A search with only shared words, such as
   * "Federal Government College", compares whole names: those in the place given, or
   * across the country unless too many are alike ("Community Primary School"), when it
   * asks for the state (docs/adr/0057).
   */
  async search(viewerId: string, query: SearchQuery): Promise<SchoolResult[]> {
    await this.mustBeAdult(viewerId)
    const q = query.q ? searchNameOf(query.q) : ''
    const keys = keyWordsOf(q)
    const year = query.year ?? null
    const { country } = query
    const state = country === 'NG' ? (query.state ?? null) : null
    const lga = state ? (query.lga ?? null) : null
    const town = query.town?.trim() || null
    if (!q && !state && !town && country === 'NG') {
      throw new SchoolRefusedError('search_too_wide', 'Give a name, or choose a state or a town.')
    }

    // Many schools have their ward as their town (docs/adr/0057), so a town is also looked
    // for among the whole words of the LGA and the name: Ikorodu, "Community School Omor".
    const townName = town ? searchNameOf(town) : ''
    const inTown = town
      ? sql`and (s.town ilike ${`%${town.replace(/[\\%_]/g, (c) => `\\${c}`)}%`}
          ${slugify(town) ? sql`or '-' || s.lga || '-' like ${`%-${slugify(town)}-%`}` : sql``}
          ${townName ? sql`or s.org_id in (select tn.org_id from org_names tn where tn.search_name like ${`%${townName}%`} and ' ' || tn.search_name || ' ' like ${`% ${townName} %`})` : sql``})`
      : sql``

    const placeMatches = sql`exists (
      select 1 from org_sites s
      where s.org_id = o.id and s.country = ${country}
        ${state ? sql`and s.state = ${state}` : sql``}
        ${lga ? sql`and (s.lga = ${lga} or s.lga is null)` : sql``}
        ${inTown}
        ${year === null ? sql`` : sql`and ${covers(sql`s.from_year`, sql`s.to_year`, yearSql(year))}`})`
    const thereThatYear =
      year === null ? sql`true` : covers(sql`o.opened_year`, sql`(case when o.operating = 'closed' then o.closed_year end)`, yearSql(year))
    const people = peopleAt(sql`o.id`, viewerId, year === null ? sql`true` : sql`mo.start_year <= ${year} and mo.end_year >= ${year}`)
    const mine = sql<boolean>`exists (select 1 from member_orgs mine where mine.org_id = o.id and mine.member_id = ${viewerId})`
    const inPlace = state !== null || town !== null || country !== 'NG'
    const whole = sql`word_similarity(${q}::text, n.search_name)`
    const alike = sql`max(similarity(${q}::text, n.search_name))`
    const named = !q
      ? sql`named as (
          select distinct s.org_id, 0::real as score, 0::real as whole, 0::real as alike from org_sites s
          where s.country = ${country} ${state ? sql`and s.state = ${state}` : sql``} ${inTown})`
      : keys.length
        ? sql`named as (
            select n.org_id, max(${toldOf(keys)}) as score, max(${whole}) as whole, ${alike} as alike
            from org_names n where ${sql.join(keys.map((key) => sql`${key}::text <% n.search_name`), sql` or `)}
            group by n.org_id having max(${toldOf(keys)}) >= ${MIN_TOLD})`
        : inPlace
          ? // The place first: the index would bring every "nursery and primary school" in the country.
            sql`placed as materialized (
              select distinct s.org_id from org_sites s
              where s.country = ${country} ${state ? sql`and s.state = ${state}` : sql``} ${inTown}
            ), named as (
              select n.org_id, max(${whole}) as score, 0::real as whole, ${alike} as alike
              from placed join org_names n on n.org_id = placed.org_id
              group by n.org_id having max(${whole}) >= ${MIN_WHOLE})`
          : sql`candidates as materialized (
              select n.org_id, n.search_name from org_names n where ${q}::text <% n.search_name limit ${MOST_ALIKE + 1}
            ), named as (
              select n.org_id, max(${whole}) as score, 0::real as whole, ${alike} as alike
              from candidates n group by n.org_id)`

    return this.db.transaction(async (tx) => {
      // A name spelt a little differently still matches: 0.6 is pg_trgm's default.
      await tx.execute(sql`set local pg_trgm.word_similarity_threshold = ${sql.raw(String(keys.length ? 0.45 : MIN_WHOLE))}`)
      if (q && !keys.length && !inPlace) {
        // Through the index, which finds the first few alike without reading every name.
        await tx.execute(sql`set local enable_seqscan = off`)
        const { rows: many } = await tx.execute(sql`select 1 from org_names n where ${q}::text <% n.search_name limit ${MOST_ALIKE + 1}`)
        if (many.length > MOST_ALIKE) {
          throw new SchoolRefusedError('search_too_wide', 'Many schools share that name. Choose the state too, or add the word that names yours.')
        }
      }
      const { rows } = await tx.execute<Row & { people: number; mine: boolean }>(sql`
        with ${named}
        select o.id, o.slug, o.kind, o.operating, o.closed_year,
          ${nameIn(sql`o.id`, year)} as name, ${siteIn(sql`o.id`, year)} as site,
          ${people} as people, ${mine} as mine
        from named join orgs o on o.id = named.org_id
        where o.merged_into is null and ${placeMatches} and ${thereThatYear}
        order by named.score desc, named.whole desc, named.alike = 1 desc, people desc, named.alike desc,
          ${q ? sql`` : sql`array_position(array['secondary_school', 'primary_school'], o.kind) nulls first,`} o.slug
        limit 20`)
      return rows.map((row) => ({ ...summaryOf(row), people: peopleOf(row.people), mine: row.mine }))
    })
  }

  /**
   * Adds a school with the member's years at it, in one step. Unless the member has
   * already seen the schools it may be (`confirmNew`), a school in the same state
   * (or country) whose name is close, or one in the same LGA that shares a telling
   * word with it, is offered instead (PossibleDuplicatesError).
   */
  async create(memberId: string, input: NewSchool, now = new Date()): Promise<{ slug: string }> {
    await this.mustBeAdult(memberId)
    const name = checkedText(input.name, 'name')
    const otherNames = [...new Set(input.otherNames.map((other) => checkedText(other, 'shortForm')))].filter((other) => other !== name)
    if (otherNames.length > MAX_OTHER_NAMES) throw new SchoolRefusedError('names', `Give at most ${MAX_OTHER_NAMES} other names.`)
    const place = checkedPlace(input.place)
    const closedYear = input.operating === 'closed' ? input.closedYear : null
    if (closedYear !== null && (closedYear < FIRST_YEAR || closedYear > lagosYear(now))) {
      throw new SchoolRefusedError('closed_year', 'Give the year it closed, from 1900 to this year, or leave it empty.')
    }
    const refusal = yearsRefusal(input.kind, input.entry, now)
    if (refusal) throw refusal
    const whoIsWho = checkedWhoIsWho(input.entry)
    const sets = setsToKeep(input.kind, input.entry, null, now)
    if (closedYear !== null && input.entry.startYear > closedYear) {
      throw new SchoolRefusedError('closed_year', 'You started after the year it closed. Check both years.')
    }
    const searchNames = [name, ...otherNames].map(searchNameOf).filter(Boolean)
    if (searchNames.length === 0) throw new SchoolRefusedError('name', 'Give the school’s name in letters.')

    await this.mustHaveRoom(memberId)
    const since = new Date(now.getTime() - NEW_SCHOOLS_WINDOW_DAYS * 24 * 60 * 60 * 1000)
    const [made] = await this.db
      .select({ n: sql<number>`count(*)::int` })
      .from(orgs)
      .where(and(eq(orgs.createdBy, memberId), gte(orgs.createdAt, since)))
    if ((made?.n ?? 0) >= MAX_NEW_SCHOOLS) {
      throw new SchoolRefusedError(
        'too_many_new_schools',
        `You have added ${MAX_NEW_SCHOOLS} new schools in the last ${NEW_SCHOOLS_WINDOW_DAYS} days. Choose a school that is already here, or try again later.`,
        429,
      )
    }

    if (!input.confirmNew) {
      const matches = await this.possibleDuplicates(memberId, input.kind, searchNames, place, input.entry.endYear)
      if (matches.length > 0) throw new PossibleDuplicatesError(matches)
    }

    const base = slugBaseOf(name, place.town)
    for (let attempt = 0; ; attempt++) {
      const slug = await this.freeSlug(base)
      try {
        await this.db.transaction(async (tx) => {
          const [org] = await tx
            .insert(orgs)
            .values({ slug, kind: input.kind, operating: input.operating, closedYear, createdBy: memberId })
            .returning({ id: orgs.id })
          const orgId = org!.id
          await tx.insert(orgNames).values([
            { orgId, name, searchName: searchNameOf(name), createdBy: memberId },
            ...otherNames.map((other) => ({ orgId, name: other, searchName: searchNameOf(other), shortForm: true, createdBy: memberId })),
          ])
          await tx.insert(orgSites).values({ orgId, ...place, createdBy: memberId })
          await tx.insert(memberOrgs).values({ memberId, orgId, ...yearsAndChoices({ ...input.entry, siteId: null }), ...sets, ...whoIsWho })
        })
        return { slug }
      } catch (err) {
        // Someone took the same address a moment before: try the next one.
        if (attempt < 3 && isUniqueViolation(err, 'orgs_slug_unique')) continue
        throw err
      }
    }
  }

  /**
   * Close names in the same state (or country), and schools in the same LGA that share a
   * telling word. At most 5. So many primary and secondary schools are alike that a new
   * one must also share the words that tell it apart, and an imported one, whose kind is
   * right, is offered only to someone adding a school of that kind (docs/adr/0057).
   */
  private async possibleDuplicates(viewerId: string, kind: OrgKind, searchNames: string[], place: Place, year: number): Promise<SchoolResult[]> {
    const shared = SHARED_NAMES.includes(kind)
    const told = shared ? sql.join(searchNames.map((name) => toldOf(tellingWordsOf(name, place))), sql`, `) : null
    const keyWords = [...new Set(searchNames.flatMap(keyWordsOf))]
    const sameArea = sql`exists (select 1 from org_sites s where s.org_id = o.id and s.country = ${place.country}
      ${place.state ? sql`and s.state = ${place.state}` : sql``})`
    const sameLgaSharedWord =
      place.lga && keyWords.length > 0
        ? sql`(exists (select 1 from org_sites s where s.org_id = o.id and s.state = ${place.state} and s.lga = ${place.lga})
            and string_to_array(n.search_name, ' ') && string_to_array(${keyWords.join(' ')}::text, ' '))`
        : sql`false`
    // Search names hold only letters, digits and spaces, so "|" can join them.
    const names = sql`string_to_array(${searchNames.join('|')}::text, '|')`
    const { rows } = await this.db.execute<Row & { people: number; mine: boolean }>(sql`
      with close as (
        select n.org_id, max(greatest(word_similarity(q, n.search_name), word_similarity(n.search_name, q), similarity(q, n.search_name))) as score,
          max(${told ? sql`greatest(${told})` : sql`0`}) as told
        from org_names n join orgs o on o.id = n.org_id, unnest(${names}) as q
        where o.merged_into is null and ${sameArea}
          and (o.seed_key is null or o.kind = ${kind} or o.kind not in ${sql`(${sql.join(SHARED_NAMES.map((one) => sql`${one}`), sql`, `)})`})
          ${told ? sql`and greatest(${told}) >= ${MIN_SAME_TOLD}` : sql``}
          and (word_similarity(q, n.search_name) >= 0.55 or word_similarity(n.search_name, q) >= 0.55
            or similarity(q, n.search_name) >= 0.4 or ${sameLgaSharedWord})
        group by n.org_id
      )
      select o.id, o.slug, o.kind, o.operating, o.closed_year,
        ${nameIn(sql`o.id`, year)} as name, ${siteIn(sql`o.id`, year)} as site,
        ${peopleAt(sql`o.id`, viewerId)} as people,
        exists (select 1 from member_orgs mine where mine.org_id = o.id and mine.member_id = ${viewerId}) as mine
      from close join orgs o on o.id = close.org_id
      order by close.told desc, ${shared && place.lga ? sql`exists (select 1 from org_sites s where s.org_id = o.id and s.lga = ${place.lga}) desc,` : sql``}
        close.score desc, o.slug
      limit 5`)
    return rows.map((row) => ({ ...summaryOf(row), people: peopleOf(row.people), mine: row.mine }))
  }

  private freeSlug(base: string): Promise<string> {
    return freeSlugIn(this.db, base)
  }

  private async mustHaveRoom(memberId: string): Promise<void> {
    const [mine] = await this.db.select({ n: sql<number>`count(*)::int` }).from(memberOrgs).where(eq(memberOrgs.memberId, memberId))
    if ((mine?.n ?? 0) >= MAX_SCHOOLS) {
      throw new SchoolRefusedError('too_many_schools', `You can add up to ${MAX_SCHOOLS} schools. Remove one to add another.`, 409)
    }
  }

  /** A school's page: its names and places over time, how many people have added it, and your own years if it is yours. */
  async school(viewerId: string, slug: string): Promise<SchoolPage> {
    await this.mustBeAdult(viewerId)
    const [org] = await this.db.select().from(orgs).where(eq(orgs.slug, slug))
    if (!org) throw NOT_FOUND()
    const [names, sites, mine, counts, everyone, hidden, extra] = await Promise.all([
      this.db
        .select({ id: orgNames.id, name: orgNames.name, shortForm: orgNames.shortForm, fromYear: orgNames.fromYear, toYear: orgNames.toYear })
        .from(orgNames)
        .where(eq(orgNames.orgId, org.id))
        .orderBy(sql`${orgNames.fromYear} nulls first`, orgNames.createdAt),
      this.db
        .select()
        .from(orgSites)
        .where(eq(orgSites.orgId, org.id))
        .orderBy(sql`${orgSites.fromYear} nulls first`, orgSites.createdAt),
      this.db.select().from(memberOrgs).where(and(eq(memberOrgs.orgId, org.id), eq(memberOrgs.memberId, viewerId))),
      // Each set and how many are in it: someone in two sets counts in both.
      this.db.execute<{ year: number; everyone: number }>(sql`
        select s.year, count(*)::int as everyone
        from member_orgs mo join members m on m.id = mo.member_id
        cross join lateral (values (${sql.raw(setYearOf('mo'))}), (mo.other_set_year)) s(year)
        where mo.org_id = ${org.id} and m.active and mo.member_id <> ${viewerId} and ${countsAsAdult(sql`mo.member_id`)}
          and s.year is not null
        group by 1`),
      this.db.execute<{ n: number }>(sql`
        select count(*)::int as n
        from member_orgs mo join members m on m.id = mo.member_id
        where mo.org_id = ${org.id} and m.active and mo.member_id <> ${viewerId} and ${countsAsAdult(sql`mo.member_id`)}`),
      this.db.execute<{ n: number }>(sql`
        select count(*)::int as n from org_unknowns u where u.member_id = ${viewerId} and u.org_id = ${org.id}`),
      // Step 3 (docs/adr/0052): where a merge led, what waits, and whether the viewer moderates.
      this.db.execute<{ into: string | null; waiting: number; moderator: boolean; from_slug: string | null; from_name: string | null }>(sql`
        select
          (with recursive chain(id, merged_into, depth) as (
              select o.id, o.merged_into, 0 from orgs o where o.id = ${org.id}
              union all
              select o.id, o.merged_into, chain.depth + 1 from orgs o join chain on o.id = chain.merged_into where chain.depth < 10)
            select o.slug from chain join orgs o on o.id = chain.id
            where ${org.mergedInto}::uuid is not null and chain.merged_into is null order by chain.depth desc limit 1) as into,
          (select count(*)::int from org_changes c where c.status = 'waiting' and (c.org_id = ${org.id} or c.other_org_id = ${org.id})) as waiting,
          exists(select 1 from members m where m.id = ${viewerId} and m.role = 'moderator' and m.active) as moderator,
          f.slug as from_slug, case when f.id is null then null else ${nameIn(sql`f.id`, null)} end as from_name
        from (select 1) one
        left join member_orgs mo on mo.org_id = ${org.id} and mo.member_id = ${viewerId}
        left join orgs f on f.id = mo.merged_from`),
    ])
    const more = extra.rows[0]
    // A set is the people in it (the year they finished, or a set they picked); everyone counts in the total once.
    const total = everyone.rows[0]?.n ?? 0
    const entry = mine[0]
    const year = entry?.endYear ?? null
    const own = names.filter((n) => !n.shortForm)
    const current = pickByYear(own, year)
    const place = pickByYear(sites, year)
    return {
      slug: org.slug,
      kind: org.kind,
      name: current?.name ?? '',
      place: place ? placeView(siteRow(place)) : null,
      operating: org.operating,
      closedYear: org.closedYear,
      openedYear: org.openedYear,
      names: own.map(({ id, name, fromYear, toYear }) => ({ id, name, fromYear, toYear })),
      shortForms: names.filter((n) => n.shortForm).map(({ id, name }) => ({ id, name })),
      places: sites.map((site) => placeView(siteRow(site))),
      people: peopleOf(total),
      sets: counts.rows
        .flatMap((row) => (row.everyone >= 3 ? [{ year: row.year, people: row.everyone }] : []))
        .sort((a, b) => b.year - a.year),
      mine: entry
        ? {
            ...entryOf(entry),
            addedAt: entry.createdAt.toISOString(),
            hidden: hidden.rows[0]?.n ?? 0,
            mergedFrom: more?.from_slug ? { slug: more.from_slug, name: more.from_name ?? '' } : null,
          }
        : null,
      locked: org.lockedAt !== null,
      mergedInto: org.mergedInto ? (more?.into ?? null) : null,
      waiting: more?.waiting ?? 0,
      moderator: more?.moderator === true,
    }
  }

  /** Your schools, newest first, with how many of your set and of your years have added each. */
  async mine(memberId: string): Promise<MySchool[]> {
    await this.mustBeAdult(memberId)
    const { rows } = await this.db.execute<
      Row & {
        start_year: number
        end_year: number
        left_early: boolean
        site_id: string | null
        findable: Findable
        on_profile: boolean
        known_as: string | null
        class_or_course: string | null
        set_year: number | null
        other_set_year: number | null
        created_at: string
        set: number
        years: number
      }
    >(sql`
      select o.id, o.slug, o.kind, o.operating, o.closed_year,
        ${nameIn(sql`o.id`, sql`e.end_year`)} as name, ${siteIn(sql`o.id`, sql`e.end_year`)} as site,
        e.start_year, e.end_year, e.left_early, e.site_id, e.findable, e.on_profile, e.known_as, e.class_or_course, e.set_year,
        e.other_set_year, e.created_at,
        ${peopleAt(sql`o.id`, memberId, sameSet('e', 'mo'))} as set,
        ${peopleAt(
          sql`o.id`,
          memberId,
          // Around your years, as its list on the school's page: overlapping years, outside your sets.
          sql`mo.start_year <= e.end_year and mo.end_year >= e.start_year and not ${sameSet('e', 'mo')}`,
        )} as years
      from member_orgs e join orgs o on o.id = e.org_id
      where e.member_id = ${memberId}
      order by e.created_at desc`)
    // The name and place each school had in the member's own years.
    return rows.map((row) => {
        const entry: Entry = {
          startYear: row.start_year,
          endYear: row.end_year,
          leftEarly: row.left_early,
          siteId: row.site_id,
          findable: row.findable,
          onProfile: row.on_profile,
          knownAs: row.known_as,
          classOrCourse: row.class_or_course,
          setYear: row.set_year,
          otherSetYear: row.other_set_year,
        }
        return {
          ...summaryOf(row),
          entry,
          addedAt: new Date(row.created_at).toISOString(),
          set: setOf(entry) === null ? null : peopleOf(row.set),
          years: peopleOf(row.years),
        }
      })
  }

  /**
   * Adds a school that is already here to your schools, or changes your years or
   * your choices there. Adding, and changing your years, counts against
   * LIMITS.schoolYears (`countYears`, which may throw 429).
   */
  async setEntry(memberId: string, slug: string, entry: EntryInput, countYears: () => Promise<void>, now = new Date()): Promise<{ added: boolean }> {
    await this.mustBeAdult(memberId)
    const [org] = await this.db.select({ id: orgs.id, kind: orgs.kind, mergedInto: orgs.mergedInto }).from(orgs).where(eq(orgs.slug, slug))
    if (!org) throw NOT_FOUND()
    if (org.mergedInto) throw new SchoolRefusedError('merged', 'This school is now part of another one. Add that one instead.', 409)
    const refusal = yearsRefusal(org.kind, entry, now)
    if (refusal) throw refusal
    const whoIsWho = checkedWhoIsWho(entry)
    if (entry.siteId) {
      const [site] = await this.db
        .select({ id: orgSites.id })
        .from(orgSites)
        .where(and(eq(orgSites.id, entry.siteId), eq(orgSites.orgId, org.id)))
      if (!site) throw new SchoolRefusedError('site', 'Choose one of this school’s places.')
    }
    const [existing] = await this.db
      .select()
      .from(memberOrgs)
      .where(and(eq(memberOrgs.memberId, memberId), eq(memberOrgs.orgId, org.id)))
    const sets = setsToKeep(org.kind, entry, existing ?? null, now)
    if (!existing) {
      await this.mustHaveRoom(memberId)
      await countYears()
      await this.db
        .insert(memberOrgs)
        .values({ memberId, orgId: org.id, ...yearsAndChoices(entry), ...sets, ...whoIsWho })
        .onConflictDoNothing()
      return { added: true }
    }
    // Your sets count as your years: picking another is as limited as changing them.
    const yearsChanged =
      existing.startYear !== entry.startYear ||
      existing.endYear !== entry.endYear ||
      existing.leftEarly !== entry.leftEarly ||
      existing.setYear !== sets.setYear ||
      existing.otherSetYear !== sets.otherSetYear
    if (yearsChanged) await countYears()
    await this.db
      .update(memberOrgs)
      .set({ ...yearsAndChoices(entry), ...sets, ...whoIsWho })
      .where(and(eq(memberOrgs.memberId, memberId), eq(memberOrgs.orgId, org.id)))
    return { added: false }
  }

  /** Takes a school off your list. False if it was not on it. */
  async remove(memberId: string, slug: string): Promise<boolean> {
    const [org] = await this.db.select({ id: orgs.id }).from(orgs).where(eq(orgs.slug, slug))
    if (!org) return false
    const removed = await this.db
      .delete(memberOrgs)
      .where(and(eq(memberOrgs.memberId, memberId), eq(memberOrgs.orgId, org.id)))
      .returning({ orgId: memberOrgs.orgId })
    return removed.length > 0
  }
}

const entryOf = (row: typeof memberOrgs.$inferSelect): Entry => ({
  startYear: row.startYear,
  endYear: row.endYear,
  leftEarly: row.leftEarly,
  siteId: row.siteId,
  findable: row.findable,
  onProfile: row.onProfile,
  knownAs: row.knownAs,
  classOrCourse: row.classOrCourse,
  setYear: row.setYear,
  otherSetYear: row.otherSetYear,
})

/** Your years and choices alone, without who is who or your sets. */
const yearsAndChoices = (entry: EntryInput): Omit<Entry, 'knownAs' | 'classOrCourse' | 'setYear' | 'otherSetYear'> => ({
  startYear: entry.startYear,
  endYear: entry.endYear,
  leftEarly: entry.leftEarly,
  siteId: entry.siteId,
  findable: entry.findable,
  onProfile: entry.onProfile,
})

/**
 * Who is who as it is kept (docs/adr/0051): only the fields that were sent, each
 * checked like a school's name, or null when sent blank. A field left out is not
 * in the result, so it stays as it is.
 */
export function checkedWhoIsWho(entry: Pick<EntryInput, 'knownAs' | 'classOrCourse'>): Partial<Pick<Entry, 'knownAs' | 'classOrCourse'>> {
  const kept: Partial<Pick<Entry, 'knownAs' | 'classOrCourse'>> = {}
  for (const what of ['knownAs', 'classOrCourse'] as const) {
    const sent = entry[what]
    if (sent === undefined) continue
    kept[what] = sent === null || !sent.trim() ? null : checkedText(sent, what)
  }
  return kept
}

const siteRow = (site: typeof orgSites.$inferSelect): NonNullable<Row['site']> => ({
  id: site.id,
  country: site.country,
  state: site.state,
  lga: site.lga,
  town: site.town,
  landmark: site.landmark,
  from_year: site.fromYear,
  to_year: site.toYear,
})

/**
 * The words that tell a primary or secondary school called `name` from the others
 * around it: not its town, LGA or state, which hundreds of names there have ("LGEA
 * Primary School, Ankpa"), unless its name has nothing else. Then its town tells it too
 * ("Community Primary School" in Omor). A name with no telling word at all is told by
 * all its words.
 */
function tellingWordsOf(name: string, place: Place): string[] {
  const wordsOf = (text: string | null | undefined) => (text ? searchNameOf(text).split(' ') : [])
  const state = new Set(wordsOf(place.state ? stateBySlug(place.state)?.name : null))
  const around = new Set([...state, ...wordsOf(place.town), ...wordsOf(place.state && place.lga ? lgaBySlug(place.state, place.lga)?.name : null)])
  const words = keyWordsOf(name)
  const own = words.filter((word) => !around.has(word))
  if (own.length > 0) return own
  const local = [...new Set([...words, ...keyWordsOf(searchNameOf(place.town))])].filter((word) => !state.has(word))
  return local.length > 0 ? local : name.split(' ')
}

/** The same choice as nameIn/siteIn, for rows already read. */
function pickByYear<T extends { fromYear: number | null; toYear: number | null }>(rows: T[], year: number | null): T | undefined {
  if (year !== null) {
    const covering = rows.find(
      (row) =>
        (row.fromYear !== null || row.toYear !== null) &&
        (row.fromYear === null || row.fromYear <= year) &&
        (row.toYear === null || row.toYear >= year),
    )
    if (covering) return covering
  }
  return rows.find((row) => row.toYear === null) ?? [...rows].sort((a, b) => (b.toYear ?? 0) - (a.toYear ?? 0))[0]
}

/** A name, town or landmark as it is kept, or a refusal that says what is wrong with it (ADR 0050, and blocked words from ADR 0052). */
export function checkedText(text: string, what: keyof typeof TEXT_LIMITS): string {
  const { min, max } = TEXT_LIMITS[what]
  const checked = checkPlaceText(text, min, max)
  if (checked.ok && !hasBlockedWord(checked.text)) return checked.text
  const label = {
    name: 'The name',
    shortForm: 'The short form',
    town: 'The town',
    landmark: 'The landmark',
    knownAs: 'The name you went by',
    classOrCourse: 'Your class or course',
  }[what]
  const messages = {
    too_short: `${label} needs at least ${min} characters.`,
    too_long: `${label} can be at most ${max} characters.`,
    characters: `${label} can have letters, numbers, spaces and . , ' & ( ) - / only.`,
    address: `${label} cannot be a web or email address.`,
    // A school's name is asked for as it is; who you were there is yours to word.
    blocked: what === 'knownAs' || what === 'classOrCourse' ? `${label} has a word that is not allowed here.` : `${label} has a word that is not allowed here. Write it as it is.`,
  }
  throw new SchoolRefusedError(what === 'shortForm' ? 'name' : what, messages[checked.ok ? 'blocked' : checked.reason])
}

/** A place as it is kept: a Nigerian state and LGA that exist, a known country abroad, a town, and an optional landmark. */
export function checkedPlace(place: Place): Place {
  const town = checkedText(place.town, 'town')
  const landmark = place.landmark?.trim() ? checkedText(place.landmark, 'landmark') : null
  if (place.country === 'NG') {
    if (!place.state || !stateBySlug(place.state)) throw new SchoolRefusedError('state', 'Choose the state.')
    if (place.lga && !lgaBySlug(place.state, place.lga)) throw new SchoolRefusedError('lga', 'Choose an LGA in that state.')
    return { country: 'NG', state: place.state, lga: place.lga || null, town, landmark }
  }
  if (!COUNTRY_CODES.has(place.country)) throw new SchoolRefusedError('country', 'Choose the country.')
  return { country: place.country, state: null, lga: null, town, landmark }
}

/** `base`, or `base-2`, `base-3` and so on: the first address not taken. */
export async function freeSlugIn(db: Db, base: string): Promise<string> {
  const { rows } = await db.execute<{ slug: string }>(sql`select slug from orgs where slug = ${base} or slug like ${`${base}-%`}`)
  const taken = new Set(rows.map((row) => row.slug))
  if (!taken.has(base)) return base
  for (let n = 2; ; n++) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`
}

export const isUniqueViolation = (err: unknown, constraint: string): boolean => {
  const cause = (err as { cause?: { code?: string; constraint?: string } }).cause ?? (err as { code?: string; constraint?: string })
  return cause?.code === '23505' && cause.constraint === constraint
}

/** States and their LGAs, and the countries abroad, for the place pickers. */
export const places = () => ({
  states: NIGERIAN_STATES.map(({ slug, name, lgas }) => ({ slug, name, lgas: lgas.map((lga) => ({ slug: lga.slug, name: lga.name })) })),
  countries: [...COUNTRY_CODES],
})
