import 'server-only'
import { cache } from 'react'
import { api, type Feed } from './api'
import type { Circle, CircleRefusal } from './circles'
import type { PeoplePage } from './schools'
import { SchoolsClosedError } from './schools-server'

// Circles' reads (docs/adr/0053). Behind the findYourSet flag like the rest of Find
// your set: a 404 without a refusal code is the flag being off, read as "not open to
// you" (SchoolsClosedError). A circle you are not in answers 403 with a code, the
// same as one that is not there.

export type CircleAnswer<T> = T | { refused: CircleRefusal }

const REFUSALS: readonly CircleRefusal[] = ['not_in_circle', 'left_circle', 'adults_only']

async function read<T>(path: string): Promise<CircleAnswer<T>> {
  const res = await api(path)
  if (res.status === 403) {
    const body = (await res.json().catch(() => ({}))) as { code?: unknown }
    if (REFUSALS.includes(body.code as CircleRefusal)) return { refused: body.code as CircleRefusal }
    throw new SchoolsClosedError(`API ${path} responded 403`)
  }
  if (res.status === 404) {
    // A body that is not needed is let go without waiting (see lib/schools-server.ts).
    void res.body?.cancel().catch(() => {})
    throw new SchoolsClosedError(`API ${path} responded 404`)
  }
  if (!res.ok) throw new Error(`API ${path} responded ${res.status}`)
  return res.json()
}

/** Your circles, left ones included (to join again). Empty for someone circles are not open to. */
export const getMyCircles = cache(async (): Promise<Circle[]> => {
  const answer = await read<{ circles: Circle[] }>('/v1/circles')
  return 'refused' in answer ? [] : answer.circles
})

/** One of your circles, or why it cannot be shown. */
export const getCircle = cache((id: string) => read<Circle>(`/v1/circles/${encodeURIComponent(id)}`))

const withCursor = (path: string, cursor?: string, more?: Record<string, string>) => {
  const query = new URLSearchParams({ ...more, ...(cursor ? { cursor } : {}) }).toString()
  return query ? `${path}?${query}` : path
}

/** A page of a circle's posts, newest first. */
export async function getCirclePosts(id: string, cursor?: string): Promise<CircleAnswer<Feed>> {
  const path = `/v1/circles/${encodeURIComponent(id)}/posts`
  const res = await read<Feed>(withCursor(path, cursor)).catch((err: unknown) => {
    // A mangled cursor in the address falls back to the first page, as other feeds do.
    if (cursor && err instanceof Error && / responded 400$/.test(err.message)) return null
    throw err
  })
  return res ?? read<Feed>(path)
}

/** A page of a circle's people, the newest to add the school first; `total` on the first page only. */
export const getCirclePeople = (id: string, limit: number, cursor?: string) =>
  read<PeoplePage>(withCursor(`/v1/circles/${encodeURIComponent(id)}/people`, cursor, { limit: String(limit) }))
