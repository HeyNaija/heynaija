'use server'

import { refresh } from 'next/cache'
import { redirect } from 'next/navigation'
import { api } from '@/lib/api'
import {
  changeBackPath,
  changeFromForm,
  type ChangeView,
  entryFromForm,
  formValues,
  historyCursor,
  historyHref,
  newSchoolFromForm,
  schoolBackPath,
  type SchoolResult,
  setFieldProblem,
} from '@/lib/schools'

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
  const badSet = setFieldProblem(school.entry)
  if (badSet) return { error: badSet, values }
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
  const badSet = setFieldProblem(entry)
  if (badSet) return { error: badSet, values }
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

// Step 2 (docs/adr/0051): the lists of people. Each form says which page to go back
// to (`back`, a school's page or one of its lists), and lands on its lists.

/** "I don't know this person": hides them from your lists at this school, with an Undo on the page. */
export async function hidePerson(formData: FormData): Promise<void> {
  const slug = String(formData.get('slug') ?? '')
  const handle = String(formData.get('handle') ?? '')
  const back = schoolBackPath(formData.get('back'), slug)
  const res = await api(`/v1/me/schools/${encodeURIComponent(slug)}/hidden`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ handle }),
  })
  if (res.status === 401) redirect('/login')
  // 404: they are not in your lists any more (hidden in another tab, or they left): the same as done.
  if (!res.ok && res.status !== 404) throw new Error(`API POST hidden responded ${res.status}`)
  redirect(`${back}?hidden=${encodeURIComponent(handle)}#people`)
}

/** Shows someone you hid at this school again, or everyone you hid there (`all`). */
export async function unhidePerson(formData: FormData): Promise<void> {
  const slug = String(formData.get('slug') ?? '')
  const handle = formData.get('all') === '1' ? null : String(formData.get('handle') ?? '')
  const back = schoolBackPath(formData.get('back'), slug)
  const path = `/v1/me/schools/${encodeURIComponent(slug)}/hidden${handle === null ? '' : `/${encodeURIComponent(handle)}`}`
  const res = await api(path, { method: 'DELETE' })
  if (res.status === 401) redirect('/login')
  if (!res.ok && res.status !== 404) throw new Error(`API DELETE hidden responded ${res.status}`)
  redirect(`${back}?shown=1#people`)
}

/**
 * "Let my years find me" (the plan's default once you turn finding on): your
 * years stay as they are, and people from your years who did the same see you,
 * as you see them.
 */
export async function letMyYearsFindMe(formData: FormData): Promise<void> {
  const slug = String(formData.get('slug') ?? '')
  const entry = { ...entryFromForm(formData), findable: 'years' as const }
  const res = await api(`/v1/me/schools/${encodeURIComponent(slug)}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(entry),
  })
  if (res.status === 401) redirect('/login')
  if (!res.ok) throw new Error(`API PUT /v1/me/schools responded ${res.status}`)
  redirect(`/schools/${encodeURIComponent(slug)}?found=1#people`)
}

// Step 3 (docs/adr/0052): members correct the list. Each action lands on the page it
// came from with a status note (`done`, and the change's status after it), or
// returns the API's words for the form to show.

/** The state of a form about a school's changes: the API's words when it refused, and what was typed. */
export type ChangeFormState = { error?: string; values?: Record<string, string> }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/

/** Suggesting a change, a merge or an undo counts toward 10 a day; answering toward the everyday limit. */
const SUGGESTED_TOO_MANY = 'You can suggest up to 10 changes a day. Try again tomorrow.'
const TOO_FAST = 'You have done a lot in a short time. Wait a minute and try again.'

/** Words for a refused request about a school's changes. */
async function changeRefusal(res: Response, fallback: string, tooMany = TOO_FAST): Promise<string> {
  if (res.status === 429) {
    const { code, message } = await refusalOf(res, tooMany)
    // The rate limiter's own words are generic; a refusal of the API's own has words for this case.
    return code === 'rate_limited' ? tooMany : message
  }
  if (res.status >= 500) {
    void res.body?.cancel().catch(() => {})
    return 'Could not send it. Try again in a moment.'
  }
  return (await refusalOf(res, fallback)).message
}

/** The History page after an action, with its note in the change's own card. */
function doneOnHistory(slug: string, done: string, change: Pick<ChangeView, 'id' | 'status'>, cursor: string | null = null): string {
  const query = new URLSearchParams({ done, status: change.status, change: change.id, ...(cursor ? { cursor } : {}) })
  return `${historyHref(slug)}?${query}#change-${change.id}`
}

/** Suggests one change to a name, a place or the details, then opens the History page. */
export async function suggestChange(_prev: ChangeFormState, formData: FormData): Promise<ChangeFormState> {
  const slug = String(formData.get('slug') ?? '')
  const values = formValues(formData)
  if (!SLUG.test(slug)) return { error: 'That school is not here.', values }
  const parsed = changeFromForm(formData)
  if ('error' in parsed) return { error: parsed.error, values }
  const res = await api(`/v1/schools/${encodeURIComponent(slug)}/changes`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(parsed.body),
  })
  if (res.status === 401) redirect('/login')
  if (!res.ok) return { error: await changeRefusal(res, 'Could not send it. Check each field.', SUGGESTED_TOO_MANY), values }
  const { change } = (await res.json()) as { change: ChangeView }
  redirect(doneOnHistory(slug, 'suggest', change))
}

/** "Same school": suggests merging the member's school with another, then opens the History page. */
export async function suggestMerge(_prev: ChangeFormState, formData: FormData): Promise<ChangeFormState> {
  const slug = String(formData.get('slug') ?? '')
  const other = String(formData.get('with') ?? '')
  if (!SLUG.test(slug) || !SLUG.test(other)) return { error: 'That school is not here.' }
  const res = await api(`/v1/schools/${encodeURIComponent(slug)}/merge`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ with: other }),
  })
  if (res.status === 401) redirect('/login')
  if (!res.ok) return { error: await changeRefusal(res, 'Could not suggest it. Try again.', SUGGESTED_TOO_MANY) }
  const { change } = (await res.json()) as { change: ChangeView }
  redirect(doneOnHistory(slug, 'merge', change))
}

const ACTS = {
  yes: { path: 'vote', body: { yes: true }, done: 'answer' },
  no: { path: 'vote', body: { yes: false }, done: 'answer' },
  withdraw: { path: 'withdraw', body: null, done: 'withdraw' },
  undo: { path: 'undo', body: null, done: 'undo' },
  'undo-now': { path: 'undo-now', body: null, done: 'undo-now' },
} as const

/**
 * Yes, No, Withdraw, Undo, or a site moderator's Undo now (with a note for the
 * record): the button pressed says which. Lands back on the History page, or on Find
 * your set for its questions.
 */
export async function actOnChange(_prev: ChangeFormState, formData: FormData): Promise<ChangeFormState> {
  const id = String(formData.get('id') ?? '')
  const slug = String(formData.get('slug') ?? '')
  const name = String(formData.get('act') ?? '')
  const act = Object.hasOwn(ACTS, name) ? ACTS[name as keyof typeof ACTS] : null
  if (!act || !UUID.test(id) || !SLUG.test(slug)) return { error: 'That change is not here.' }
  const back = changeBackPath(formData.get('back'), slug)
  const body = name === 'undo-now' ? { note: String(formData.get('note') ?? '').trim().slice(0, 500) } : act.body
  const res = await api(`/v1/schools/changes/${id}/${act.path}`, {
    method: 'POST',
    ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
  })
  if (res.status === 401) redirect('/login')
  if (!res.ok) return { error: await changeRefusal(res, 'Could not do that. Reload the page and try again.', name === 'undo' ? SUGGESTED_TOO_MANY : TOO_FAST) }
  const { change } = (await res.json()) as { change: ChangeView }
  if (back === '/schools') redirect(`/schools?${new URLSearchParams({ done: act.done, status: change.status })}`)
  // An undo is a new change, at the top of the first page; an answer stays where it was.
  const cursor = act.done === 'answer' || act.done === 'withdraw' ? historyCursor(formData.get('cursor')) : null
  redirect(doneOnHistory(slug, act.done, change, cursor))
}

/** A site moderator locks or unlocks a school's details (`act`), with a note for the record. */
export async function lockSchool(_prev: ChangeFormState, formData: FormData): Promise<ChangeFormState> {
  const slug = String(formData.get('slug') ?? '')
  const act = formData.get('act') === 'unlock' ? 'unlock' : 'lock'
  if (!SLUG.test(slug)) return { error: 'That school is not here.' }
  const res = await api(`/v1/schools/${encodeURIComponent(slug)}/${act}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ note: String(formData.get('note') ?? '').trim().slice(0, 500) }),
  })
  if (res.status === 401) redirect('/login')
  if (!res.ok) return { error: await changeRefusal(res, 'Could not do that. Reload the page and try again.') }
  redirect(`${historyHref(slug)}?done=${act}`)
}

/**
 * "This isn't my school": a member a merge moved here goes back to the school they
 * added, alone, and lands on its page.
 */
export async function notMySchool(_prev: ChangeFormState, formData: FormData): Promise<ChangeFormState> {
  const slug = String(formData.get('slug') ?? '')
  if (!SLUG.test(slug)) return { error: 'That school is not here.' }
  const res = await api(`/v1/me/schools/${encodeURIComponent(slug)}/not-mine`, { method: 'POST' })
  if (res.status === 401) redirect('/login')
  if (!res.ok) return { error: await changeRefusal(res, 'Could not move you back. Reload the page and try again.') }
  const { slug: back } = (await res.json()) as { slug: string }
  redirect(`/schools/${encodeURIComponent(back)}?moved=1`)
}
