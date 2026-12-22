// Find your set, step 1 (docs/adr/0050): the list of schools members add themselves.
// The shapes the API answers with, and what the pages and forms make of them.
// Nothing here talks to the API, so the client forms and the tests can use it.

export const SCHOOL_KINDS = ['primary_school', 'secondary_school', 'university', 'polytechnic', 'college_of_education'] as const
export type SchoolKind = (typeof SCHOOL_KINDS)[number]
export const FINDABLE = ['only_me', 'years', 'org'] as const
export type Findable = (typeof FINDABLE)[number]
export type Operating = 'open' | 'closed' | 'unknown'

/** A count: the number from 3, "a few" for 1 or 2 (never the exact number), or 0. */
export type People = number | 'a_few'

export type SchoolPlace = {
  id: string
  country: string
  state: string | null
  lga: string | null
  town: string
  landmark: string | null
  stateName: string | null
  lgaName: string | null
  fromYear: number | null
  toYear: number | null
}

export type SchoolSummary = {
  slug: string
  kind: SchoolKind
  name: string
  place: SchoolPlace | null
  operating: Operating
  closedYear: number | null
}

export type SchoolResult = SchoolSummary & { people: People; mine: boolean }

export type SchoolEntry = {
  startYear: number
  endYear: number
  leftEarly: boolean
  siteId: string | null
  findable: Findable
  onProfile: boolean
  /** Who is who (docs/adr/0051): the name you went by there, a maiden name or a nickname. */
  knownAs: string | null
  /** Your class or house at a secondary school, or your course or department. */
  classOrCourse: string | null
  /**
   * The set you picked (docs/adr/0051), by the year it finished: the class you were
   * in when you left early, or your set after repeating a class. Null: the year you
   * finished, or no set if you left early (setYearOf).
   */
  setYear: number | null
  /**
   * A second set you were in there, after repeating a class or an extra year: never
   * your set, at most 2 years from it, and only while you have one. Null: none.
   */
  otherSetYear: number | null
}

/**
 * Your years and choices as a form sends them. Who is who and your sets go only from
 * the form that has those fields; left out, the API keeps them as they are.
 */
export type SchoolEntryBody = Omit<SchoolEntry, 'knownAs' | 'classOrCourse' | 'setYear' | 'otherSetYear'> & {
  knownAs?: string
  classOrCourse?: string
  setYear?: number | null
  otherSetYear?: number | null
}

/** The set you are in at a school, by the year it finished, or null when you are in none (the API's rule). */
export const setYearOf = (entry: Pick<SchoolEntry, 'endYear' | 'leftEarly' | 'setYear'>): number | null =>
  entry.setYear ?? (entry.leftEarly ? null : entry.endYear)

/** Every set you are in at a school, oldest first: your set and your other set. Empty when you are in none. */
export function setsOf(entry: Pick<SchoolEntry, 'endYear' | 'leftEarly' | 'setYear' | 'otherSetYear'>): number[] {
  const sets = [setYearOf(entry), entry.otherSetYear].filter((year): year is number => year !== null)
  return [...new Set(sets)].sort((a, b) => a - b)
}

/**
 * The sets your set list and counts are named for: your sets, or the year you
 * finished while you are in none (when the set list is not shown).
 */
export function listSets(entry: Pick<SchoolEntry, 'endYear' | 'leftEarly' | 'setYear' | 'otherSetYear'>): number[] {
  const sets = setsOf(entry)
  return sets.length ? sets : [entry.endYear]
}

/** Your sets by name, after "Your" or "from your": "2009 set", or "2009 and 2010 sets". */
export const setsName = (sets: number[]): string =>
  sets.length > 1 ? `${sets.slice(0, -1).join(', ')} and ${sets[sets.length - 1]} sets` : `${sets[0]} set`

export type MySchool = SchoolSummary & { entry: SchoolEntry; addedAt: string; set: People | null; years: People }

/** One of a school's names; `id` is what a change to it names (docs/adr/0052). */
export type SchoolName = { id: string; name: string; fromYear: number | null; toYear: number | null }

export type SchoolPage = SchoolSummary & {
  openedYear: number | null
  names: SchoolName[]
  shortForms: { id: string; name: string }[]
  places: SchoolPlace[]
  /** Everyone who has added it, other than you. */
  people: People
  sets: { year: number; people: number }[]
  /**
   * Your years and choices here, how many people you hid from your lists here, and
   * the school you added if a merge brought you here (docs/adr/0052).
   */
  mine: (SchoolEntry & { addedAt: string; hidden: number; mergedFrom: { slug: string; name: string } | null }) | null
  /** Site moderators locked its details (docs/adr/0052). */
  locked: boolean
  /** Merged into another school: that school's address, where the page goes instead. */
  mergedInto: string | null
  /** Changes and merges waiting for answers here. */
  waiting: number
  /** You are a site moderator, who can lock it and undo changes at once. */
  moderator: boolean
}

// Step 2 (docs/adr/0051): the lists of people at one of your schools. Two members
// see each other, or neither does.

export const PEOPLE_LISTS = ['set', 'years', 'school'] as const
export type PeopleList = (typeof PEOPLE_LISTS)[number]

/** One person in a list: as in a list on a profile, with their years at the school. */
export type SchoolPerson = {
  handle: string
  displayName: string | null
  avatar: string | null
  founder: boolean
  bio: string
  identityBadge: boolean
  automatedBadge: boolean
  followsYou: boolean
  viewerFollows: boolean
  isSelf: boolean
  startYear: number
  endYear: number
  leftEarly: boolean
  /** Who is who (docs/adr/0051), if they gave it. */
  knownAs: string | null
  classOrCourse: string | null
}

/** A page of a list, newest added first. `total` comes with the first page only. */
export type PeoplePage = { members: SchoolPerson[]; cursor: string | null; total: number | null }

/** The lists you get at a school: no set if you are in none, the rest of the school only if you let all of it find you. */
export function peopleListsFor(entry: Pick<SchoolEntry, 'endYear' | 'leftEarly' | 'setYear' | 'findable'>): PeopleList[] {
  return PEOPLE_LISTS.filter((list) => (list === 'set' ? setYearOf(entry) !== null : list === 'school' ? entry.findable === 'org' : true))
}

/** A list's heading. `sets` are your sets (listSets). */
export function peopleListTitle(list: PeopleList, sets: number[]): string {
  switch (list) {
    case 'set':
      return `Your ${setsName(sets)}`
    case 'years':
      return 'Around your years'
    case 'school':
      return 'Others from this school'
  }
}

/** What a list says about itself under its heading. `sets` are your sets (listSets). */
export function peopleListHint(list: PeopleList, sets: number[]): string {
  switch (list) {
    case 'set':
      return sets.length > 1
        ? 'People in either of your sets: they finished one of those years, or were in that class.'
        : 'People in the same set as you: they finished that year, or were in that class.'
    case 'years':
      return 'Your seniors and juniors: people who were here in some of your years.'
    case 'school':
      return 'People from other years who also let anyone from this school find them.'
  }
}

/** What an empty list says. `sets` are your sets (listSets). */
export function emptyPeopleText(list: PeopleList, sets: number[]): string {
  switch (list) {
    case 'set':
      return `Nobody from your ${setsName(sets)} can be shown yet. People show here once they add this school and let their years find them.`
    case 'years':
      return 'Nobody around your years can be shown yet. People show here once they add this school and let their years find them.'
    case 'school':
      return 'Nobody from other years can be shown yet.'
  }
}

/** Your years and who can find you, as typed: what a form for a school that is not yours yet starts from. */
export type TypedYears = {
  startYear?: string
  endYear?: string
  leftEarly?: boolean
  setYear?: string
  otherSetYear?: string
  findable?: Findable
}

const TYPED_YEARS = ['startYear', 'endYear', 'setYear', 'otherSetYear'] as const

/**
 * A school's page from "Is it one of these?", with what was typed on Add a school (its
 * form's `values`), so nothing is typed twice and Only me stays Only me (docs/adr/0055).
 */
export function typedHref(slug: string, values: Record<string, string>): string {
  const query = new URLSearchParams()
  for (const key of TYPED_YEARS) if (yearOf(values[key]) !== undefined) query.set(key, values[key].trim())
  if (values.leftEarly === 'on') query.set('leftEarly', 'on')
  if ((FINDABLE as readonly string[]).includes(values.findable)) query.set('findable', values.findable)
  const typed = query.toString()
  return `/schools/${encodeURIComponent(slug)}${typed ? `?${typed}` : ''}`
}

/** What typedHref carried, from a school's address. A year searched for (?year=) is one to finish in. Anything malformed is left out. */
export function typedFromParams(params: Record<string, string | string[] | undefined>): TypedYears {
  const typed: TypedYears = {}
  for (const key of TYPED_YEARS) {
    const year = yearOf(first(params[key]))
    if (year !== undefined) typed[key] = String(year)
  }
  const searched = yearOf(first(params.year))
  if (typed.endYear === undefined && searched !== undefined) typed.endYear = String(searched)
  if (first(params.leftEarly) === 'on') typed.leftEarly = true
  const findable = first(params.findable) ?? ''
  if ((FINDABLE as readonly string[]).includes(findable)) typed.findable = findable as Findable
  return typed
}

/** Your years at a school, and who can find you there: the form's own page once the school is yours. */
export const yearsHref = (slug: string) => `/schools/${encodeURIComponent(slug)}/years`

/** Your set or sets at a school, or null when you are in none: "2009 set", "2009 and 2010 sets". */
export function setsText(entry: Pick<SchoolEntry, 'endYear' | 'leftEarly' | 'setYear' | 'otherSetYear'>): string | null {
  const sets = setsOf(entry)
  return sets.length ? setsName(sets) : null
}

/** Who can find you at a school, in a sentence on its page. */
export const findableText = (findable: Findable): string =>
  findable === 'org' ? 'Anyone from this school can find you.' : findable === 'years' ? 'Members from your years can find you.' : 'Only you can see that you were here.'

/**
 * The welcome on a school's page just after you add it (docs/adr/0055): your set, and how many are
 * in its circle already. `others` leaves you out; null when you are in no circle there.
 */
export function welcomeText(
  entry: Pick<SchoolEntry, 'endYear' | 'leftEarly' | 'setYear' | 'otherSetYear' | 'findable'>,
  circle: { kind: 'set' | 'all_years'; others: number } | null,
): { title: string; detail: string } {
  if (entry.findable === 'only_me') {
    return { title: 'Added to your schools', detail: 'Only you can see that you were here. You can let people find you whenever you like.' }
  }
  const sets = setsText(entry)
  const title = sets ? `You’re in the ${sets}` : 'Added to your schools'
  if (!circle) return { title, detail: 'People from here show below as they add the school.' }
  const where = circle.kind === 'set' ? 'your set’s circle' : 'the circle for all years'
  return {
    title,
    detail:
      circle.others <= 0
        ? `You’re the first one in ${where}. Others join it as they add the school.`
        : `${circle.others === 1 ? '1 person is' : `${circle.others.toLocaleString('en-NG')} people are`} already in ${where}. Say hello.`,
  }
}

/** A list's own page, at `cursor` when given. */
export const peopleHref = (slug: string, list: PeopleList, cursor?: string) =>
  `/schools/${encodeURIComponent(slug)}/people/${list}${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`

/** Where a form on a school's pages may send the member back to: a school's page or one of its lists, nowhere else. */
export function schoolBackPath(value: unknown, slug: string): string {
  const fallback = `/schools/${encodeURIComponent(slug)}`
  if (typeof value !== 'string') return fallback
  const path = value.split('#')[0]!.split('?')[0]!
  if (path === fallback || PEOPLE_LISTS.some((list) => path === `${fallback}/people/${list}`)) return path
  // A circle's People (docs/adr/0053), whose rows hide people the same way.
  return CIRCLE_PEOPLE.test(path) ? path : fallback
}

const CIRCLE_PEOPLE = /^\/circles\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/people$/

export type PlaceLists = {
  states: { slug: string; name: string; lgas: { slug: string; name: string }[] }[]
  /** Every country but Nigeria, by name, for a school abroad. */
  countries: { code: string; name: string }[]
}

export type SchoolSearch = { country: string; state?: string; lga?: string; town?: string; year?: number; q?: string }

export const KIND_LABELS: Record<SchoolKind, string> = {
  primary_school: 'Nursery and primary school',
  secondary_school: 'Secondary school',
  university: 'University',
  polytechnic: 'Polytechnic',
  college_of_education: 'College of education',
}

/**
 * Who can find you at a school, the widest first. Each hint says which circles the choice puts you in
 * (docs/adr/0053).
 */
export const FINDABLE_CHOICES: { value: Findable; label: string; hint: string }[] = [
  {
    value: 'org',
    label: 'Anyone from this school',
    hint: 'Any member who adds this school, whatever their years. You join your set’s circle, if you have a set, and its circle for all years.',
  },
  {
    value: 'years',
    label: 'My years',
    hint: 'Only members who were here in any of your years, once they add the school too. You join your set’s circle, if you have a set.',
  },
  { value: 'only_me', label: 'Only me', hint: 'Nobody can see that you were here, and you’re in none of its circles.' },
]

/**
 * What the forms start on for a school you have not added yet (docs/adr/0055). Only a starting
 * choice: a request that names none is kept to Only me, here and in the API.
 */
export const DEFAULT_FINDABLE: Findable = 'org'

export const FINDABLE_LABELS = Object.fromEntries(FINDABLE_CHOICES.map((c) => [c.value, c.label])) as Record<Findable, string>

export const SCHOOL_NAME_MAX = 120
export const SCHOOL_TOWN_MAX = 60
export const SCHOOL_LANDMARK_MAX = 80
export const FIRST_SCHOOL_YEAR = 1900

/** "3 people", "A few people" or "No one yet". */
export function peopleText(people: People): string {
  if (people === 'a_few') return 'A few people'
  if (people === 0) return 'No one yet'
  return `${people.toLocaleString('en-NG')} people`
}

/** "2003–2009", with "(left early)" when they did. */
export function yearsText(entry: Pick<SchoolEntry, 'startYear' | 'endYear' | 'leftEarly'>): string {
  const years = entry.startYear === entry.endYear ? `${entry.startYear}` : `${entry.startYear}–${entry.endYear}`
  return entry.leftEarly ? `${years} (left early)` : years
}

/** "From 1976", "Until 1975", "1976–2003", or null when the years are not known. */
export function spanText(from: number | null, to: number | null): string | null {
  if (from !== null && to !== null) return from === to ? `${from}` : `${from}–${to}`
  if (from !== null) return `From ${from}`
  if (to !== null) return `Until ${to}`
  return null
}

const countryNames = new Intl.DisplayNames(['en'], { type: 'region' })

/** The name of a country from its code ("GH" is "Ghana"); the code itself if it has none. */
export function countryName(code: string): string {
  try {
    return countryNames.of(code) ?? code
  } catch {
    return code
  }
}

/** "Eleyi, Ife Central, Osun" in Nigeria; "Accra, Ghana" abroad. */
export function placeText(place: Pick<SchoolPlace, 'country' | 'town' | 'lgaName' | 'stateName'>): string {
  const parts = place.country === 'NG' ? [place.town, place.lgaName, place.stateName] : [place.town, countryName(place.country)]
  // A town named like its LGA ("Ikeja, Ikeja, Lagos"), or written with its state ("Yaba, Lagos"), says it once.
  return parts
    .filter((part): part is string => !!part)
    .flatMap((part) => part.split(',').map((p) => p.trim()))
    .filter((part, i, all) => part && all.indexOf(part) === i)
    .join(', ')
}

const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/
const COUNTRY = /^[A-Z]{2}$/

const text = (value: unknown, max: number): string | undefined => {
  const s = typeof value === 'string' ? value.trim() : ''
  return s && s.length <= max ? s : undefined
}

const yearOf = (value: unknown): number | undefined => {
  const s = typeof value === 'string' ? value.trim() : ''
  if (!/^\d{4}$/.test(s)) return undefined
  return Number(s)
}

const first = (value: string | string[] | undefined): string | undefined => (Array.isArray(value) ? value[0] : value)

/**
 * A search from the page's address (?country=NG&state=osun&year=2009&q=adventist), or null when
 * nothing has been asked yet. Anything malformed is left out rather than refused.
 */
export function searchFromParams(params: Record<string, string | string[] | undefined>): SchoolSearch | null {
  const country = first(params.country)?.toUpperCase()
  const search: SchoolSearch = { country: country && COUNTRY.test(country) ? country : 'NG' }
  const state = first(params.state)
  if (search.country === 'NG' && state && SLUG.test(state)) {
    search.state = state
    const lga = first(params.lga)
    if (lga && SLUG.test(lga)) search.lga = lga
  }
  const town = text(first(params.town), SCHOOL_TOWN_MAX)
  if (town) search.town = town
  const year = yearOf(first(params.year))
  if (year !== undefined) search.year = year
  const q = text(first(params.q), SCHOOL_NAME_MAX)
  if (q) search.q = q
  const asked = Object.keys(search).length > 1 || (first(params.country) ?? '') !== ''
  return asked ? search : null
}

/** The query string for a search, in a fixed order. */
export function searchQueryString(search: SchoolSearch): string {
  const query = new URLSearchParams({ country: search.country })
  for (const key of ['state', 'lga', 'town', 'year', 'q'] as const) {
    const value = search[key]
    if (value !== undefined) query.set(key, String(value))
  }
  return query.toString()
}

/** What the form sends to add a school: the API's body for POST /v1/schools. */
export type NewSchoolBody = {
  kind: SchoolKind
  name: string
  otherNames: string[]
  place: { country: string; state: string | null; lga: string | null; town: string; landmark: string | null }
  operating: Operating
  closedYear: number | null
  entry: Omit<SchoolEntryBody, 'siteId'>
  confirmNew: boolean
}

const field = (form: FormData, name: string): string => {
  const value = form.get(name)
  return typeof value === 'string' ? value.trim() : ''
}

/** A year field: the number, or NaN when it is empty or not a year (the API refuses it with words). */
const yearField = (form: FormData, name: string): number => yearOf(field(form, name)) ?? Number.NaN

function entryFields(form: FormData): Omit<SchoolEntryBody, 'siteId'> {
  const findable = field(form, 'findable')
  return {
    startYear: yearField(form, 'startYear'),
    endYear: yearField(form, 'endYear'),
    leftEarly: form.get('leftEarly') === 'on',
    findable: (FINDABLE as readonly string[]).includes(findable) ? (findable as Findable) : 'only_me',
    // Shown on profiles from a later step (docs/adr/0050); never set from these forms yet.
    onProfile: false,
    ...(form.has('setYear') ? { setYear: setField(form, 'setYear') } : {}),
    ...(form.has('otherSetYear') ? { otherSetYear: setField(form, 'otherSetYear') } : {}),
  }
}

/** The body for PUT /v1/me/schools/:slug from the years form on a school's page. */
export function entryFromForm(form: FormData): SchoolEntryBody {
  const siteId = field(form, 'siteId')
  const body: SchoolEntryBody = { ...entryFields(form), siteId: siteId || null }
  // Blank empties it; a form without the field leaves it as it is.
  if (form.has('knownAs')) body.knownAs = field(form, 'knownAs')
  if (form.has('classOrCourse')) body.classOrCourse = field(form, 'classOrCourse')
  return body
}

/** The "Your set" or "Your other set" field: null when empty, NaN when it is not a year. */
const setField = (form: FormData, name: 'setYear' | 'otherSetYear'): number | null => (field(form, name) ? yearField(form, name) : null)

/** Why the "Your set" or "Your other set" field cannot be sent, or null. */
export function setFieldProblem(body: { setYear?: number | null; otherSetYear?: number | null }): string | null {
  const notAYear = (year: number | null | undefined) => year !== undefined && year !== null && Number.isNaN(year)
  if (notAYear(body.setYear)) return 'Give your set as a year, like 2009, or leave it empty.'
  if (notAYear(body.otherSetYear)) return 'Give your other set as a year, like 2010, or leave it empty.'
  return null
}

/** Who is who in one line, "Ada Nwosu · SS3B", or null when they gave neither. */
export function whoIsWhoText(p: { knownAs: string | null; classOrCourse: string | null }): string | null {
  return [p.knownAs, p.classOrCourse].filter(Boolean).join(' · ') || null
}

/** What the class field is called at this kind of school. */
export const classOrCourseLabel = (kind: SchoolKind | null): string =>
  kind === 'primary_school' || kind === 'secondary_school' ? 'Class or house' : 'Course or department'

/** What to write in the class field, by example. */
export const classOrCourseHint = (kind: SchoolKind | null): string => {
  if (kind === 'primary_school') return 'For example, Primary 6A or Blue House.'
  if (kind === 'secondary_school') return 'For example, SS3B or Blue House.'
  return 'For example, Mechanical Engineering.'
}

/** What the years fields say at this kind of school. The first two are for years that have ended (docs/adr/0050). */
export const yearsHint = (kind: SchoolKind | null): string => {
  const set = 'Your set is usually the year you finished: "2009 set".'
  if (kind === 'primary_school') return `${set} Add a nursery or primary school once you have finished there.`
  if (kind === 'secondary_school') return `${set} Add a secondary school once you have finished there.`
  return 'The year you finished, or the year you expect to finish.'
}

/** An example name for this kind of school, in the empty name field. */
export const NAME_EXAMPLES: Record<SchoolKind, string> = {
  primary_school: 'Seventh-day Adventist Primary School',
  secondary_school: 'Seventh-day Adventist Secondary School',
  university: 'Obafemi Awolowo University',
  polytechnic: 'Yaba College of Technology',
  college_of_education: 'Federal College of Education, Zaria',
}

/** The body for POST /v1/schools from the Add a school form. */
export function newSchoolFromForm(form: FormData): NewSchoolBody {
  const kind = field(form, 'kind')
  const operating = field(form, 'operating')
  const country = field(form, 'country').toUpperCase() || 'NG'
  const inNigeria = country === 'NG'
  return {
    kind: (SCHOOL_KINDS as readonly string[]).includes(kind) ? (kind as SchoolKind) : 'secondary_school',
    name: field(form, 'name'),
    // One field, the names split by commas: "SDA Eleyi, Adventist Eleyi".
    otherNames: field(form, 'otherNames')
      .split(',')
      .map((name) => name.trim())
      .filter(Boolean),
    place: {
      country,
      state: inNigeria ? field(form, 'state') || null : null,
      lga: inNigeria ? field(form, 'lga') || null : null,
      town: field(form, 'town'),
      landmark: field(form, 'landmark') || null,
    },
    operating: operating === 'open' || operating === 'closed' ? operating : 'unknown',
    closedYear: operating === 'closed' && field(form, 'closedYear') ? yearField(form, 'closedYear') : null,
    entry: entryFields(form),
    confirmNew: form.get('confirmNew') === 'on',
  }
}

/** The fields of a submitted form, to fill it in again after a refusal or to send it again as it was. */
export function formValues(form: FormData): Record<string, string> {
  const values: Record<string, string> = {}
  for (const [name, value] of form) {
    if (typeof value === 'string' && !name.startsWith('$') && name !== 'confirmNew') values[name] = value
  }
  return values
}

/** Under a follow from someone at a school you share: "From your 2009 set at …". */
export function schoolTieText(school: { name: string; tie: 'set' | 'years' | 'school'; year: number | null }): string {
  switch (school.tie) {
    case 'set':
      return `From your ${school.year} set at ${school.name}`
    case 'years':
      return `From around your years at ${school.name}`
    case 'school':
      return `From ${school.name}`
  }
}

// ---------------------------------------------------------------------------
// Step 3 (docs/adr/0052): members correct the list. A change waits for answers
// from the school's other members, goes live, lapses or is withdrawn; anything
// live can be undone. Nobody is named, except to site moderators.
// ---------------------------------------------------------------------------

export type ChangeWhat = 'name' | 'site' | 'details' | 'merge'
export type ChangeStatus = 'waiting' | 'live' | 'lapsed' | 'withdrawn' | 'undone'
export type LapseReason = 'expired' | 'outdated' | 'locked' | 'merged' | 'refused'

/** One of a school's names, as a change keeps it. */
export type NameValue = { name: string; shortForm: boolean; fromYear: number | null; toYear: number | null }
/** One of its places, with the names of its state and LGA. */
export type SiteValue = Omit<SchoolPlace, 'id'>
/** Its details. */
export type DetailsValue = { kind: SchoolKind; openedYear: number | null; operating: Operating; closedYear: number | null }
/** A merge: the two schools' names when it was suggested. */
export type MergeValue = { from: string; into: string }

/** A school as a change names it. */
export type SchoolRef = { slug: string; name: string }

/** One side of a merge: how many of its members said yes and no, and how many yeses it needs. */
export type MergeSide = SchoolRef & { yes: number; no: number; needed: number }

type ChangeCommon = {
  id: string
  /** The school whose history it is in: for a merge, the one that goes. */
  school: SchoolRef
  /** A merge (or its undo): the school that goes, the one that stays, and each side's answers. */
  merge: { from: SchoolRef; into: SchoolRef; sides: MergeSide[] } | null
  /** An undo: the change it undoes. */
  undoes: string | null
  status: ChangeStatus
  lapseReason: LapseReason | null
  createdAt: string
  decidedAt: string | null
  /** A site moderator's Undo now. */
  byModerator: boolean
  /** You suggested it. */
  yours: boolean
  /** Who suggested it, for site moderators only; null to everyone else. */
  proposedBy: string | null
  /** The member who suggested it counts as a yes. */
  yes: number
  no: number
  /** While it waits with no "no": when it goes live. */
  livesAt: string | null
  /** While it waits: when it lapses. */
  lapsesAt: string | null
  yourAnswer: boolean | null
  canAnswer: boolean
  canWithdraw: boolean
  canUndo: boolean
  canUndoNow: boolean
}

/** A change as the History page and the questions show it. No `before` adds; no `after` removes. */
export type ChangeView = ChangeCommon &
  (
    | { what: 'name'; before: NameValue | null; after: NameValue | null }
    | { what: 'site'; before: SiteValue | null; after: SiteValue | null }
    | { what: 'details'; before: DetailsValue | null; after: DetailsValue | null }
    | { what: 'merge'; before: MergeValue | null; after: MergeValue | null }
  )

/** A page of a school's history, newest first. */
export type History = {
  school: SchoolRef & { locked: boolean }
  changes: ChangeView[]
  cursor: string | null
  /** You have this school on your list, so you can suggest changes and answer. */
  member: boolean
  moderator: boolean
}

/** A school's History page, at `cursor` when given. */
export const historyHref = (slug: string, cursor?: string | null) =>
  `/schools/${encodeURIComponent(slug)}/history${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`

/** The Suggest a change page. */
export const changeHref = (slug: string) => `/schools/${encodeURIComponent(slug)}/change`

/** The "Same school as another?" page. */
export const sameSchoolHref = (slug: string) => `/schools/${encodeURIComponent(slug)}/same`

const HISTORY_CURSOR = /^\d{13}:[0-9a-f-]{36}$/

/** A History page's cursor from the address or a form, or null when it is not one. */
export function historyCursor(value: unknown): string | null {
  return typeof value === 'string' && HISTORY_CURSOR.test(value) ? value : null
}

/**
 * Where a form about a change may send the member back to: Find your set (the
 * questions) or this school's History page; nowhere else.
 */
export function changeBackPath(value: unknown, slug: string): string {
  const history = historyHref(slug)
  if (typeof value !== 'string') return history
  const path = value.split('#')[0]!.split('?')[0]!
  return path === '/schools' || path === history ? path : history
}

/** A name as a change shows it: "SDA Eleyi · 1976–2003", or "SDA (short form)". */
export function nameValueText(value: NameValue): string {
  if (value.shortForm) return `${value.name} (short form)`
  return [value.name, spanText(value.fromYear, value.toYear)].filter(Boolean).join(' · ')
}

/** A place as a change shows it: "Eleyi, Ife Central, Osun · near the old market · From 1980". */
export function siteValueText(value: SiteValue): string {
  return [placeText(value), value.landmark ? `near ${value.landmark}` : null, spanText(value.fromYear, value.toYear)]
    .filter(Boolean)
    .join(' · ')
}

/** "Still open", "Closed in 2011", "Closed" or "Not sure". */
export function operatingText(operating: Operating, closedYear: number | null): string {
  if (operating === 'open') return 'Still open'
  if (operating === 'closed') return closedYear ? `Closed in ${closedYear}` : 'Closed'
  return 'Not sure'
}

/** Every name a change shows is a short form (a short form changed into a full name, or back, is a name). */
const allShortForms = (...values: unknown[]) => {
  const given = values.filter((v) => v !== null && v !== undefined)
  return given.length > 0 && given.every((v) => typeof v === 'object' && (v as { shortForm?: unknown }).shortForm === true)
}

/** One line of what a change does: what it was before and what it is after. One of them is null when it adds or removes. */
export type ChangeRow = { label: string; before: string | null; after: string | null }

/** What a change does, line by line; a details change lists only what differs. A merge has none: its schools say it. */
export function changeRows(change: ChangeView): ChangeRow[] {
  switch (change.what) {
    case 'name':
      return [
        {
          label: allShortForms(change.before, change.after) ? 'Short form' : 'Name',
          before: change.before ? nameValueText(change.before) : null,
          after: change.after ? nameValueText(change.after) : null,
        },
      ]
    case 'site':
      return [{ label: 'Place', before: change.before ? siteValueText(change.before) : null, after: change.after ? siteValueText(change.after) : null }]
    case 'details': {
      const b = change.before
      const a = change.after
      if (!a) return []
      const rows: ChangeRow[] = []
      const line = (label: string, before: string | null, after: string) => {
        if (before !== after) rows.push({ label, before, after })
      }
      line('Kind', b ? KIND_LABELS[b.kind] : null, KIND_LABELS[a.kind])
      line('Year opened', b ? (b.openedYear === null ? 'Not given' : String(b.openedYear)) : null, a.openedYear === null ? 'Not given' : String(a.openedYear))
      line('Open or closed', b ? operatingText(b.operating, b.closedYear) : null, operatingText(a.operating, a.closedYear))
      return rows
    }
    case 'merge':
      return []
  }
}

/** What a change is, as a noun with its article: "a new name", "a place change", "a merge". */
function changeNoun(what: ChangeWhat, before: unknown, after: unknown): string {
  switch (what) {
    case 'name': {
      const noun = allShortForms(before, after) ? 'short form' : 'name'
      return !before ? `a new ${noun}` : !after ? `a ${noun} removal` : `a ${noun} change`
    }
    case 'site':
      return !before ? 'a new place' : !after ? 'a place removal' : 'a place change'
    case 'details':
      return 'a details change'
    case 'merge':
      return 'a merge'
  }
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

/**
 * A change's heading: "New name", "Place change", "Same school as another"; an undo
 * names what it undoes: "Undo of a new name", "Undo of a merge".
 */
export function changeTitle(change: ChangeView): string {
  if (change.undoes) {
    // The undo puts back what the change replaced: read the change the other way round.
    return `Undo of ${changeNoun(change.what, change.after, change.before)}`
  }
  if (change.what === 'merge') return change.after ? 'Same school as another' : 'Undo of a merge'
  return capital(changeNoun(change.what, change.before, change.after).replace(/^an? /, ''))
}

/** A merge in one sentence: which school joins which, or, undone, which becomes its own again. */
export function mergeText(change: ChangeView): string | null {
  if (!change.merge) return null
  const { from, into } = change.merge
  return change.after
    ? `“${from.name}” and “${into.name}” are the same school. “${from.name}” becomes part of “${into.name}”.`
    : `“${from.name}” becomes a school of its own again, apart from “${into.name}”. Members who came from it move back.`
}

/** A side of a merge's answers: "Yes 1 (2 needed) · No 0". */
export function mergeSideText(side: MergeSide): string {
  return `Yes ${side.yes}${side.needed > 0 ? ` (${side.needed} needed)` : ''} · No ${side.no}`
}

/** A change's answers: "Yes 2 · No 1". The member who suggested it counts as a yes. */
export const answersText = (change: Pick<ChangeView, 'yes' | 'no'>) => `Yes ${change.yes} · No ${change.no}`

/** The status, short, for a chip: "Waiting for answers", "Live", "Lapsed", "Withdrawn", "Undone". */
export function changeStatusLabel(status: ChangeStatus): string {
  switch (status) {
    case 'waiting':
      return 'Waiting for answers'
    case 'live':
      return 'Live'
    case 'lapsed':
      return 'Lapsed'
    case 'withdrawn':
      return 'Withdrawn'
    case 'undone':
      return 'Undone'
  }
}

/** Why a change lapsed, in one sentence. */
export function lapseText(reason: LapseReason | null): string {
  switch (reason) {
    case 'expired':
      return 'It did not get enough answers in 14 days.'
    case 'refused':
      return 'More members said No than Yes.'
    case 'outdated':
      return 'What it changes was changed first.'
    case 'locked':
      return 'Site moderators locked the school’s details.'
    case 'merged':
      return 'The school became part of another school.'
    default:
      return 'It was not made.'
  }
}

/** What happened to a change that no longer waits, in one sentence; null while it waits or when it is live. */
export function outcomeText(change: Pick<ChangeView, 'status' | 'lapseReason' | 'yours'>): string | null {
  switch (change.status) {
    case 'lapsed':
      return lapseText(change.lapseReason)
    case 'withdrawn':
      return change.yours ? 'You withdrew it.' : 'The member who suggested it withdrew it.'
    case 'undone':
      return 'A later change undid it.'
    case 'live':
    case 'waiting':
      return null
  }
}

const dayFormat = new Intl.DateTimeFormat('en-NG', { day: 'numeric', month: 'long', timeZone: 'Africa/Lagos' })

/** A day in Nigeria: "22 December". A waiting change is decided within 14 days, so its days need no year. */
export const dayText = (iso: string) => dayFormat.format(new Date(iso))

/** While a change waits: when it goes live, what would make it sooner, and when it lapses. One sentence each. */
export function waitingText(change: Pick<ChangeView, 'status' | 'what' | 'after' | 'livesAt' | 'lapsesAt'>): string[] {
  if (change.status !== 'waiting') return []
  const merge = change.what === 'merge' && change.after !== null
  const lines: string[] = []
  if (change.livesAt) {
    lines.push(`It goes live on ${dayText(change.livesAt)} if nobody${merge ? ' at either school' : ''} says No.`)
    lines.push(merge ? 'It goes live sooner once each school has enough Yes answers.' : 'It goes live sooner if another member says Yes.')
  } else {
    lines.push(merge ? 'Someone said No, so each school needs more Yes than No answers.' : 'Someone said No, so it needs more Yes than No answers.')
  }
  if (change.lapsesAt) lines.push(`It lapses on ${dayText(change.lapsesAt)} if it is not decided by then.`)
  return lines
}

/** Your part in a change, in one sentence: you suggested it, or your answer. */
export function yourPartText(change: Pick<ChangeView, 'yours' | 'yourAnswer' | 'status'>): string | null {
  if (change.yours) return 'You suggested it.'
  if (change.yourAnswer === null) return null
  const said = change.yourAnswer ? 'You said Yes.' : 'You said No.'
  return change.status === 'waiting' ? `${said} You can change your answer while it waits.` : said
}

/** What the page says after an action on the school's changes (`done`), given the change's status after it. */
export function doneText(done: string, status: string | null): string | null {
  switch (done) {
    case 'suggest':
      return status === 'live' ? 'Your change is live.' : status === 'lapsed' ? 'Your change could not be made. It says why below.' : 'Your change waits for other members’ answers.'
    case 'merge':
      return status === 'live'
        ? 'Your merge is live. The two schools are one now.'
        : status === 'lapsed'
          ? 'Your merge could not be made. It says why below.'
          : 'Your merge waits for answers from the members of both schools.'
    case 'answer':
      return status === 'live'
        ? 'Your answer is saved. The change is live now.'
        : status === 'lapsed'
          ? 'Your answer is saved. The change lapsed.'
          : 'Your answer is saved.'
    case 'withdraw':
      return 'You withdrew your change.'
    case 'undo':
      return status === 'live' ? 'Your undo is live.' : status === 'lapsed' ? 'Your undo could not be made. It says why below.' : 'Your undo waits for other members’ answers.'
    case 'undo-now':
      return 'Undone at once. It is written to the moderation log.'
    case 'lock':
      return 'The school’s details are locked. Changes that were waiting lapsed.'
    case 'unlock':
      return 'The school’s details are unlocked.'
    default:
      return null
  }
}

/** What a suggest form sends: the API's body for POST /v1/schools/:slug/changes. */
export type ChangeBody =
  | { what: 'name'; targetId: string | null; after: NameValue | null }
  | {
      what: 'site'
      targetId: string | null
      after: { country: string; state: string | null; lga: string | null; town: string; landmark: string | null; fromYear: number | null; toYear: number | null } | null
    }
  | { what: 'details'; after: DetailsValue }

const YEARS_WORDS = 'Give years like 1976, or leave them empty.'

/** An optional year field: null when empty, the year, or undefined when it is not one. */
const optionalYear = (form: FormData, name: string): number | null | undefined => {
  const value = field(form, name)
  return value === '' ? null : yearOf(value)
}

/**
 * The body for one of the Suggest a change forms (`what`: name, site or details;
 * `op`: add, change or remove), or what to fix first. The API checks the words.
 */
export function changeFromForm(form: FormData): { body: ChangeBody } | { error: string } {
  const what = field(form, 'what')
  const op = field(form, 'op')
  if (what === 'details') {
    const kind = field(form, 'kind')
    if (!(SCHOOL_KINDS as readonly string[]).includes(kind)) return { error: 'Choose the kind of school.' }
    const operatingValue = field(form, 'operating')
    const operating: Operating = operatingValue === 'open' || operatingValue === 'closed' ? operatingValue : 'unknown'
    const openedYear = optionalYear(form, 'openedYear')
    if (openedYear === undefined) return { error: 'Give the year it opened, like 1976, or leave it empty.' }
    const closedYear = operating === 'closed' ? optionalYear(form, 'closedYear') : null
    if (closedYear === undefined) return { error: 'Give the year it closed, like 2011, or leave it empty.' }
    return { body: { what: 'details', after: { kind: kind as SchoolKind, openedYear, operating, closedYear } } }
  }
  if ((what !== 'name' && what !== 'site') || (op !== 'add' && op !== 'change' && op !== 'remove')) return { error: 'Choose what to change.' }
  const targetId = op === 'add' ? null : field(form, 'targetId') || null
  if (op !== 'add' && !targetId) return { error: what === 'name' ? 'Choose the name.' : 'Choose the place.' }
  if (op === 'remove') return { body: { what, targetId, after: null } }
  const shortForm = what === 'name' && form.get('shortForm') === 'on'
  const fromYear = shortForm ? null : optionalYear(form, 'fromYear')
  const toYear = shortForm ? null : optionalYear(form, 'toYear')
  if (fromYear === undefined || toYear === undefined) return { error: YEARS_WORDS }
  if (what === 'name') return { body: { what, targetId, after: { name: field(form, 'name'), shortForm, fromYear, toYear } } }
  const country = field(form, 'country').toUpperCase() || 'NG'
  const inNigeria = country === 'NG'
  return {
    body: {
      what,
      targetId,
      after: {
        country,
        state: inNigeria ? field(form, 'state') || null : null,
        lga: inNigeria ? field(form, 'lga') || null : null,
        town: field(form, 'town'),
        landmark: field(form, 'landmark') || null,
        fromYear,
        toYear,
      },
    },
  }
}

/** Report this school (docs/adr/0052): the API's reasons, in plain words, in the order the form lists them. */
export const SCHOOL_REPORT_REASONS = [
  ['hate', 'Hateful or offensive words'],
  ['spam', 'Spam, or not a real school'],
  ['other', 'Something else'],
] as const

/** The report page for a school. */
export const reportSchoolHref = (slug: string) => `/report?school=${encodeURIComponent(slug)}`

/** The most schools a search brings back (the API's limit). */
export const SEARCH_LIMIT = 20

/** The heading over a search's schools: a full list is the first of them, not all of them. */
export const foundText = (count: number): string =>
  count === 1 ? '1 school found' : count >= SEARCH_LIMIT ? `The first ${count} schools` : `${count} schools found`
