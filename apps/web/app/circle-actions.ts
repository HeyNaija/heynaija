'use server'

import { redirect } from 'next/navigation'
import { api } from '@/lib/api'
import { circleHref, isCircleId } from '@/lib/circles'

// Circles' actions (docs/adr/0053): leave a circle, join it again, and whether its
// posts show in your Following feed. The API decides who may and says why it refuses;
// these only relay the member's own session. Plain forms, so they work without JavaScript.

/** Where to go after an action: back to the circle's page, or to Your circles. */
function back(formData: FormData, id: string, done: string): string {
  const to = formData.get('back') === 'list' ? '/circles' : circleHref(id)
  return `${to}?done=${done}`
}

async function act(formData: FormData, path: (id: string) => string, init: RequestInit, done: string): Promise<never> {
  const id = String(formData.get('id') ?? '')
  if (!isCircleId(id)) redirect('/circles')
  const res = await api(path(id), init).catch(() => null)
  if (res?.status === 401) redirect('/login')
  if (res?.status === 429) redirect(back(formData, id, 'busy'))
  redirect(back(formData, id, res?.ok ? done : 'failed'))
}

/** "Leave this circle": its posts and people go away until "Join again". */
export async function leaveCircle(formData: FormData): Promise<void> {
  await act(formData, (id) => `/v1/circles/${encodeURIComponent(id)}/leave`, { method: 'POST' }, 'left')
}

/** "Join again". */
export async function joinCircle(formData: FormData): Promise<void> {
  await act(formData, (id) => `/v1/circles/${encodeURIComponent(id)}/join`, { method: 'POST' }, 'joined')
}

/** "Show in my Following feed", on (on=1) or off. */
export async function setCircleFollowing(formData: FormData): Promise<void> {
  const on = formData.get('on') === '1'
  await act(
    formData,
    (id) => `/v1/circles/${encodeURIComponent(id)}/following`,
    { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ on }) },
    on ? 'following_on' : 'following_off',
  )
}
