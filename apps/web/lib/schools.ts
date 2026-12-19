// Find your set, step 1 (docs/adr/0050): the list of schools members add themselves.
// The shapes the API answers with, and what the pages and forms make of them.
// Nothing here talks to the API, so the client forms and the tests can use it.

export const SCHOOL_KINDS = ['secondary_school', 'university', 'polytechnic', 'college_of_education'] as const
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
}

export type MySchool = SchoolSummary & { entry: SchoolEntry; addedAt: string; set: People | null; years: People }

export type SchoolPage = SchoolSummary & {
  openedYear: number | null
  names: { name: string; fromYear: number | null; toYear: number | null }[]
  shortForms: string[]
  places: SchoolPlace[]
  people: People
  sets: { year: number; people: number }[]
  mine: (SchoolEntry & { addedAt: string }) | null
}

export type PlaceLists = {
  states: { slug: string; name: string; lgas: { slug: string; name: string }[] }[]
  /** Every country but Nigeria, by name, for a school abroad. */
  countries: { code: string; name: string }[]
}

export type SchoolSearch = { country: string; state?: string; lga?: string; town?: string; year?: number; q?: string }

export const KIND_LABELS: Record<SchoolKind, string> = {
  secondary_school: 'Secondary school',
  university: 'University',
  polytechnic: 'Polytechnic',
  college_of_education: 'College of education',
}

export const FINDABLE_CHOICES: { value: Findable; label: string; hint: string }[] = [
  { value: 'only_me', label: 'Only me', hint: 'Nobody can see that you were here.' },
  { value: 'years', label: 'My years', hint: 'Members who were here in any of your years, once they add the school too.' },
  { value: 'org', label: 'Anyone from this school', hint: 'Any member who adds this school, whatever their years.' },
]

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
export function placeText(place: SchoolPlace): string {
  const parts = place.country === 'NG' ? [place.town, place.lgaName, place.stateName] : [place.town, countryName(place.country)]
  // A town named like its LGA ("Ikeja, Ikeja, Lagos") says it once.
  return parts.filter((part, i): part is string => !!part && parts.indexOf(part) === i).join(', ')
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
  entry: Omit<SchoolEntry, 'siteId'>
  confirmNew: boolean
}

const field = (form: FormData, name: string): string => {
  const value = form.get(name)
  return typeof value === 'string' ? value.trim() : ''
}

/** A year field: the number, or NaN when it is empty or not a year (the API refuses it with words). */
const yearField = (form: FormData, name: string): number => yearOf(field(form, name)) ?? Number.NaN

function entryFields(form: FormData): Omit<SchoolEntry, 'siteId'> {
  const findable = field(form, 'findable')
  return {
    startYear: yearField(form, 'startYear'),
    endYear: yearField(form, 'endYear'),
    leftEarly: form.get('leftEarly') === 'on',
    findable: (FINDABLE as readonly string[]).includes(findable) ? (findable as Findable) : 'only_me',
    // Shown on profiles from a later step (docs/adr/0050); never set from these forms yet.
    onProfile: false,
  }
}

/** The body for PUT /v1/me/schools/:slug from the years form on a school's page. */
export function entryFromForm(form: FormData): SchoolEntry {
  const siteId = field(form, 'siteId')
  return { ...entryFields(form), siteId: siteId || null }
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
