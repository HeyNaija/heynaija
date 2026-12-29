import type { ToastInput, ToastKind } from './toasts.ts'
import { isUuid } from './uuid.ts'

/**
 * A message for the next page a member sees, set by a server action and shown
 * once as a toast. The cookie holds the name of a message in this list and a
 * random id, never words of its own: nothing personal travels in it, and a
 * planted cookie cannot make the site say something it did not write.
 */
export const FLASH_COOKIE = 'hn_flash'
/** Seconds. The next page reads it straight away; this only bounds a cookie nobody read. */
export const FLASH_MAX_AGE = 30

export const FLASH_MESSAGES = {
  post_deleted: { kind: 'success', message: 'Post deleted' },
  post_edited: { kind: 'success', message: 'Your post has been edited' },
  blocked: { kind: 'success', message: 'Blocked. You will no longer see each other’s posts.' },
  pinned_to_profile: { kind: 'success', message: 'Pinned to your profile' },
  unpinned_from_profile: { kind: 'success', message: 'Unpinned from your profile' },
  pinned_in_community: { kind: 'success', message: 'Pinned in the community' },
  unpinned_in_community: { kind: 'success', message: 'Unpinned in the community' },
  bell_on: { kind: 'success', message: 'Bell on. You will be told about each of their new posts.' },
  bell_off: { kind: 'success', message: 'Bell off. You will no longer be told about their new posts.' },
  action_failed: { kind: 'error', message: 'That did not work. Try again in a moment.' },
} as const satisfies Record<string, { kind: ToastKind; message: string }>

export type FlashKey = keyof typeof FLASH_MESSAGES

export function encodeFlash(key: FlashKey, id: string): string {
  return `${key}.${id}`
}

export function decodeFlash(value: string | undefined): ToastInput | null {
  if (!value) return null
  const dot = value.indexOf('.')
  const key = value.slice(0, dot)
  const id = value.slice(dot + 1)
  if (dot === -1 || !Object.hasOwn(FLASH_MESSAGES, key) || !isUuid(id)) return null
  return { id, ...FLASH_MESSAGES[key as FlashKey] }
}

const ok = (status: number) => status >= 200 && status < 300

/** After deleting a post. One that is already gone (a second press, another tab) is deleted all the same. */
export function deleteFlash(status: number): FlashKey {
  return ok(status) || status === 404 ? 'post_deleted' : 'action_failed'
}

/** After pinning (`on`) or unpinning a post. The feed looks the same either way, so it is said. */
export function pinFlash(where: 'profile' | 'community', on: boolean, status: number): FlashKey {
  if (!ok(status)) return 'action_failed'
  if (where === 'profile') return on ? 'pinned_to_profile' : 'unpinned_from_profile'
  return on ? 'pinned_in_community' : 'unpinned_in_community'
}

/** After the bell on a profile is turned on or off (docs/adr/0047): the only sign of it is a small icon, so it is said. */
export function bellFlash(on: boolean, status: number): FlashKey {
  if (!ok(status)) return 'action_failed'
  return on ? 'bell_on' : 'bell_off'
}

/**
 * After a block or mute is set (`on`) or lifted. A blocked member's posts just vanish
 * from the page, so that is said. Muting stays silent (DESIGN.md), and unblocking
 * shows on the profile's own button.
 */
export function blockFlash(relation: 'block' | 'mute', on: boolean, status: number): FlashKey | null {
  if (relation !== 'block' || !on) return null
  return ok(status) ? 'blocked' : 'action_failed'
}

/** Whether the browser's word that it showed flash `shown` clears `cookie`: not when a newer one replaced it. */
export function clearsFlash(cookie: string | undefined, shown: string): boolean {
  return decodeFlash(cookie)?.id === shown
}

const SHOWN_MAX = 64

/**
 * The id the browser sends to /flash, from no more than the first piece of the
 * body: a route handler has no size limit of its own, and an id is 36 characters.
 */
export async function shownFlashId(body: ReadableStream<Uint8Array> | null, length: string | null): Promise<string> {
  if (!body || Number(length) > SHOWN_MAX) return ''
  const reader = body.getReader()
  try {
    const { value } = await reader.read()
    return value ? new TextDecoder().decode(value.subarray(0, SHOWN_MAX)) : ''
  } finally {
    void reader.cancel().catch(() => undefined)
  }
}
