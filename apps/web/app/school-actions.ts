'use server'

import { refresh } from 'next/cache'
import { redirect } from 'next/navigation'
import { api } from '@/lib/api'
import { entryFromForm, formValues, newSchoolFromForm, type SchoolResult } from '@/lib/schools'

// Find your set's actions (docs/adr/0050). As everywhere, the API decides who may
// do what and says why it refuses; these only relay the member's own session.

export type AddSchoolState = {
  error?: string
  /** Schools that may be the one being added: "Is it one of these?" */
  matches?: SchoolResult[]
  /** The form as it was sent, to fill it in again or send it again with "No, mine is a different school". */
  values?: Record<string, string>
}

export type SchoolEntryState = { error?: string; saved?: 'added' | 'changed'; values?: Record<string, string> }

const YEARS_NEEDED = 'Give the year you started and the year you finished, like 2003 and 2009.'

/** The API's words for a refusal, or `fallback` when it has none a member can act on (an input check's report starts with ✖). */
async function refusalOf(res: Response, fallback: string): Promise<{ code?: string; message: string; matches?: SchoolResult[] }> {
  const body = (await res.json().catch(() => ({}))) as { code?: unknown; message?: unknown; matches?: unknown }
  const message = typeof body.message === 'string' && !body.message.startsWith('✖') ? body.message : fallback
  return {
    code: typeof body.code === 'string' ? body.code : undefined,
    message,
    matches: Array.isArray(body.matches) ? (body.matches as SchoolResult[]) : undefined,
  }
}

/** Adds a school that is not on the list yet, with the member's years at it, then opens its page. */
export async function addSchool(_prev: AddSchoolState, formData: FormData): Promise<AddSchoolState> {
  const values = formValues(formData)
  const school = newSchoolFromForm(formData)
  if (Number.isNaN(school.entry.startYear) || Number.isNaN(school.entry.endYear)) return { error: YEARS_NEEDED, values }
  if (Number.isNaN(school.closedYear)) return { error: 'Give the year it closed, like 2011, or leave it empty.', values }
  const res = await api('/v1/schools', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(school),
  })
  if (res.status === 401) redirect('/login')
  if (!res.ok) {
    const refusal = await refusalOf(res, 'Could not add it. Check each field.')
    if (refusal.code === 'possible_duplicates' && refusal.matches?.length) return { matches: refusal.matches, values }
    if (res.status >= 500) return { error: 'Could not add it. Try again in a moment.', values }
    return { error: refusal.message, values }
  }
  const { slug } = (await res.json()) as { slug: string }
  redirect(`/schools/${encodeURIComponent(slug)}?added=1`)
}

/** Adds a school already on the list to yours, or changes your years or who can find you there. */
export async function saveSchoolEntry(_prev: SchoolEntryState, formData: FormData): Promise<SchoolEntryState> {
  const slug = String(formData.get('slug') ?? '')
  const entry = entryFromForm(formData)
  const values = formValues(formData)
  if (Number.isNaN(entry.startYear) || Number.isNaN(entry.endYear)) return { error: YEARS_NEEDED, values }
  const res = await api(`/v1/me/schools/${encodeURIComponent(slug)}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(entry),
  })
  if (res.status === 401) redirect('/login')
  if (!res.ok) {
    if (res.status >= 500) return { error: 'Could not save it. Try again in a moment.', values }
    return { error: (await refusalOf(res, 'Could not save it. Check your years.')).message, values }
  }
  const { added } = (await res.json()) as { added: boolean }
  refresh()
  return { saved: added ? 'added' : 'changed' }
}

/** Takes a school off your list. The school stays for everyone else. */
export async function removeSchool(formData: FormData): Promise<void> {
  const slug = String(formData.get('slug') ?? '')
  const res = await api(`/v1/me/schools/${encodeURIComponent(slug)}`, { method: 'DELETE' })
  if (res.status === 401) redirect('/login')
  // 404: it was not on your list (removed in another tab): the same as done.
  if (!res.ok && res.status !== 404) throw new Error(`API DELETE /v1/me/schools responded ${res.status}`)
  redirect('/schools?removed=1')
}
