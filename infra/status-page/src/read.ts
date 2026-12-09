// Reading untrusted JSON one field at a time. A report is signed by our own server, and
// GitHub's answers come from GitHub, but the public view still takes nothing it has not
// checked: a value that does not match is dropped (null), never passed on as it came.

export type Json = Record<string, unknown>

export function obj(value: unknown): Json | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Json) : null
}

export function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

export function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

export function int(value: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): number | null {
  return Number.isSafeInteger(value) && (value as number) >= min && (value as number) <= max ? (value as number) : null
}

export function bool(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null
}

export function str(value: unknown, pattern: RegExp): string | null {
  return typeof value === 'string' && pattern.test(value) ? value : null
}

/** One of a few words. */
export function oneOf<T extends string>(value: unknown, words: readonly T[]): T | null {
  return typeof value === 'string' && (words as readonly string[]).includes(value) ? (value as T) : null
}

/** Free text from GitHub (a title), cut to `max` characters, with no control characters. */
export function text(value: unknown, max = 200): string | null {
  if (typeof value !== 'string') return null
  // eslint-disable-next-line no-control-regex
  const clean = value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim()
  return clean ? clean.slice(0, max) : null
}

export const COMMIT = /^[0-9a-f]{7,40}$/
export const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/
/** A compose service's name, and what the page calls each box. */
export const NAME = /^[a-z0-9][a-z0-9_-]{0,39}$/
/** An image as health-check.sh writes it: the last part of its name, with its tag. */
export const IMAGE = /^[a-z0-9][a-z0-9._-]{0,80}(:[A-Za-z0-9._-]{1,80})?$/
/** A step deploy.sh writes (start, migrate, standin-start, ..., done or failed). */
export const STEP = /^[a-z][a-z-]{1,19}$/
export const GITHUB_URL = /^https:\/\/github\.com\/[A-Za-z0-9._/-]{1,200}$/

/** Seconds since 1970, as health-check.sh writes times: from 2020 to 2100. */
export function epochS(value: unknown): number | null {
  return int(value, 1_577_836_800, 4_102_444_800)
}

/** Milliseconds since 1970, as deploy.sh writes step times: from 2020 to 2100. */
export function epochMs(value: unknown): number | null {
  return int(value, 1_577_836_800_000, 4_102_444_800_000)
}
