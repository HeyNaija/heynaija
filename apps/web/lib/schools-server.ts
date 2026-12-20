import 'server-only'
import { cache } from 'react'
import { api } from './api'
import {
  type ChangeView,
  countryName,
  type History,
  type MySchool,
  type PeopleList,
  type PeoplePage,
  type PlaceLists,
  type SchoolPage,
  type SchoolResult,
  type SchoolSearch,
  searchQueryString,
} from './schools'

// Find your set's reads (docs/adr/0050). Every route answers 404 while the
// `findYourSet` flag is off for the member, and 403 for anyone under 18 or with
// no date of birth; the pages check `features.findYourSet` first, so either is
// read here as "not open to you".

/** Not open to this member: the flag is off for them, or they do not count as an adult. */
export class SchoolsClosedError extends Error {}

// A body that is not needed is let go without waiting: awaiting cancel() on a GET
// here can hang the page (the fetch cache holds a teed copy of it).
async function read<T>(path: string): Promise<T> {
  const res = await api(path)
  if (res.status === 404 || res.status === 403) {
    void res.body?.cancel().catch(() => {})
    throw new SchoolsClosedError(`API ${path} responded ${res.status}`)
  }
  if (!res.ok) throw new Error(`API ${path} responded ${res.status}`)
  return res.json()
}

/** Nigeria's states and their LGAs, and every other country by name. The same for everyone. */
export const getSchoolPlaces = cache(async (): Promise<PlaceLists> => {
  const body = await read<{ states: PlaceLists['states']; countries: string[] }>('/v1/schools/places')
  const countries = body.countries
    .filter((code) => code !== 'NG')
    .map((code) => ({ code, name: countryName(code) }))
    .sort((a, b) => a.name.localeCompare(b.name, 'en'))
  return { states: body.states, countries }
})

export type SearchAnswer = { schools: SchoolResult[] } | { refused: string }

/** Schools found for a search, or the API's words when it refuses one (a search with nothing to go on). */
export async function searchSchools(search: SchoolSearch): Promise<SearchAnswer> {
  const path = `/v1/schools/search?${searchQueryString(search)}`
  const res = await api(path)
  if (res.status === 400) {
    const body = (await res.json().catch(() => ({}))) as { message?: unknown }
    return { refused: typeof body.message === 'string' && !body.message.startsWith('✖') ? body.message : 'Check the search and try again.' }
  }
  if (res.status === 429) {
    void res.body?.cancel().catch(() => {})
    return { refused: 'You have searched a lot in a short time. Wait a minute and try again.' }
  }
  if (res.status === 404 || res.status === 403) {
    void res.body?.cancel().catch(() => {})
    throw new SchoolsClosedError(`API ${path} responded ${res.status}`)
  }
  if (!res.ok) throw new Error(`API ${path} responded ${res.status}`)
  return res.json()
}

/** A school's page, or null when there is no such school. */
export async function getSchool(slug: string): Promise<SchoolPage | null> {
  const path = `/v1/schools/${encodeURIComponent(slug)}`
  const res = await api(path)
  if (res.status === 404) {
    const body = (await res.json().catch(() => ({}))) as { code?: unknown }
    // The school is not there; any other 404 is the flag being off.
    if (body.code === 'not_found') return null
    throw new SchoolsClosedError(`API ${path} responded 404`)
  }
  if (res.status === 403) {
    void res.body?.cancel().catch(() => {})
    throw new SchoolsClosedError(`API ${path} responded 403`)
  }
  if (!res.ok) throw new Error(`API ${path} responded ${res.status}`)
  return res.json()
}

/** Your own schools, newest first. */
export const getMySchools = cache(async (): Promise<MySchool[]> => (await read<{ schools: MySchool[] }>('/v1/me/schools')).schools)

export type PeopleAnswer = PeoplePage | { refused: 'only_me' | 'not_yours' | 'busy' }

/**
 * A page of one list of people at one of your schools (docs/adr/0051), or why it
 * cannot be shown: you chose Only me there, it is not yours, or too many pages
 * were asked for in a short time.
 */
export async function getSchoolPeople(slug: string, list: PeopleList, limit: number, cursor?: string): Promise<PeopleAnswer> {
  const query = new URLSearchParams({ list, limit: String(limit), ...(cursor ? { cursor } : {}) })
  const path = `/v1/me/schools/${encodeURIComponent(slug)}/people?${query}`
  const res = await api(path)
  if (res.status === 403) {
    const body = (await res.json().catch(() => ({}))) as { code?: unknown }
    if (body.code === 'only_me' || body.code === 'not_yours') return { refused: body.code }
    throw new SchoolsClosedError(`API ${path} responded 403`)
  }
  if (res.status === 429) {
    void res.body?.cancel().catch(() => {})
    return { refused: 'busy' }
  }
  if (res.status === 404) {
    void res.body?.cancel().catch(() => {})
    throw new SchoolsClosedError(`API ${path} responded 404`)
  }
  if (!res.ok) throw new Error(`API ${path} responded ${res.status}`)
  return res.json()
}

// Step 3 (docs/adr/0052): a school's history, and the questions waiting for you.

/** A page of a school's history, newest first (30 a page), or null when there is no such school. */
export async function getSchoolHistory(slug: string, cursor?: string | null): Promise<History | null> {
  const path = `/v1/schools/${encodeURIComponent(slug)}/changes${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`
  const res = await api(path)
  if (res.status === 404) {
    const body = (await res.json().catch(() => ({}))) as { code?: unknown }
    // The school is not there; any other 404 is the flag being off.
    if (body.code === 'not_found') return null
    throw new SchoolsClosedError(`API ${path} responded 404`)
  }
  if (res.status === 403) {
    void res.body?.cancel().catch(() => {})
    throw new SchoolsClosedError(`API ${path} responded 403`)
  }
  if (!res.ok) throw new Error(`API ${path} responded ${res.status}`)
  return res.json()
}

/** Changes and merges at your schools waiting for your answer: up to 20, oldest first. */
export const getSchoolQuestions = cache(
  async (): Promise<ChangeView[]> => (await read<{ changes: ChangeView[] }>('/v1/me/schools/questions')).changes,
)
