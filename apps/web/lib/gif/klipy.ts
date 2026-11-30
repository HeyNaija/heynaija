import type { GifHit, GifMedia, GifProvider } from './types.ts'

/**
 * KLIPY's slugs ("hello-hi-662") are the ids. They are made from the GIF's title and KLIPY gives
 * no limit: in 500 search results (29 November 2026) the longest was 85 characters, tag
 * included. This is the widest id the database holds (GIF_ID_PATTERN in packages/db): KLIPY asks
 * that its results are not filtered, so every slug that can be stored is offered.
 */
const ID = /^[A-Za-z0-9_-]{1,200}$/

const API = 'https://api.klipy.com/api/v1'

/**
 * KLIPY's strictest content filter (off, low, medium, high). Its docs show what each rating
 * allows, G to R, but not which level is which, so this is the strictest whichever it is.
 */
export const KLIPY_CONTENT_FILTER = 'high'

/** Slugs per Items request. KLIPY gives no limit; its own pages hold 24. */
export const KLIPY_LOOKUP_BATCH = 24

type KlipyItem = { slug?: unknown; title?: unknown; type?: unknown; file?: unknown }
type KlipyAnswer = { result?: unknown; data?: { data?: unknown; has_next?: unknown } }

/**
 * A media address from KLIPY's answer, used exactly as given (KLIPY asks that its addresses are
 * never rebuilt or changed): only https on KLIPY's own hosts, so members' browsers contact no one
 * else; anything else is nothing.
 */
export function klipyUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return null
  }
  return url.protocol === 'https:' && (url.hostname === 'klipy.com' || url.hostname.endsWith('.klipy.com')) ? value : null
}

/** The first of `sizes` × `formats` the item has, in that order. */
function file(item: KlipyItem, sizes: readonly string[], formats: readonly string[]): string | null {
  const files = item.file && typeof item.file === 'object' ? (item.file as Record<string, unknown>) : {}
  for (const size of sizes) {
    const inSize = Object.hasOwn(files, size) && files[size] && typeof files[size] === 'object' ? (files[size] as Record<string, unknown>) : null
    if (!inSize) continue
    for (const format of formats) {
      const one = Object.hasOwn(inSize, format) ? (inSize[format] as { url?: unknown } | null) : null
      const url = klipyUrl(one?.url)
      if (url) return url
    }
  }
  return null
}

const POST = ['md', 'hd', 'sm'] as const
const GRID = ['sm', 'xs', 'md'] as const
const MOVING = ['webp', 'gif'] as const
const STILL = ['jpg'] as const

/** What a post shows: the 498px rendition, moving and still. Null when KLIPY gave no still to pause on. */
export function klipyMedia(item: KlipyItem): GifMedia | null {
  const animatedUrl = file(item, POST, MOVING)
  const stillUrl = file(item, POST, STILL)
  return animatedUrl && stillUrl ? { animatedUrl, stillUrl } : null
}

/** One search result, or null for anything that is not a GIF KLIPY gave us addresses for. */
export function klipyHit(item: KlipyItem): GifHit | null {
  if (item.type !== 'gif' || typeof item.slug !== 'string') return null
  const media = klipyMedia(item)
  const src = file(item, GRID, MOVING)
  const still = file(item, GRID, STILL)
  if (!media || !src || !still) return null
  const title = typeof item.title === 'string' && item.title.trim() ? item.title.trim() : 'GIF'
  return { id: item.slug, title, src, still, media }
}

/** The items of an answer, or an error for anything that is not KLIPY's list. */
function items(answer: KlipyAnswer): KlipyItem[] {
  const list = answer?.result === true ? answer.data?.data : undefined
  if (!Array.isArray(list)) throw new Error('KLIPY did not answer with a list')
  return list.filter((item): item is KlipyItem => !!item && typeof item === 'object')
}

/**
 * A slug from KLIPY's search ends in a tag for the search it came from (`--k5qYOIzM7`; trending
 * slugs have none). Posts keep the slug as KLIPY gave it, tag and all, and its Items API takes
 * either, but answers with the slug untagged: this is what an answer is matched on.
 */
export const klipyUntagged = (slug: string) => {
  const tag = slug.lastIndexOf('--')
  return tag > 0 ? slug.slice(0, tag) : slug
}

/** The key goes in the path, as KLIPY's API takes it. */
export const klipyEndpoint = (apiKey: string, path: string, query: string) => `${API}/${encodeURIComponent(apiKey)}/gifs/${path}?${query}`

async function ask(url: string, cache: RequestCache): Promise<KlipyAnswer> {
  const response = await fetch(url, { cache, credentials: 'omit' })
  if (!response.ok) throw new Error(`KLIPY answered ${response.status}`)
  return (await response.json()) as KlipyAnswer
}

/**
 * KLIPY: no client library, so its REST API from the member's browser (KLIPY asks that requests
 * come from the end user's device, never a server of ours). Its media addresses must be used as
 * its API gives them, so a posted GIF is looked up by its slug in each reader's browser
 * (`lookup`), never built from it. Neither sends a member id: KLIPY's customer_id is optional and
 * only personalises, and without it (or the ad-size parameters) KLIPY sends no ads.
 */
export const klipy: GifProvider = {
  id: 'klipy',
  label: 'KLIPY',
  idPattern: ID,
  // KLIPY's one required attribution.
  searchPlaceholder: 'Search KLIPY',
  attribution: 'Powered by KLIPY',
  credit: 'GIF via KLIPY',
  async lookup(apiKey) {
    return async (ids) => {
      const found = new Map<string, GifMedia>()
      const wanted = [...new Set(ids.filter((id) => ID.test(id)))]
      for (let at = 0; at < wanted.length; at += KLIPY_LOOKUP_BATCH) {
        const slugs = wanted.slice(at, at + KLIPY_LOOKUP_BATCH)
        // Slugs are letters, digits, - and _ (ID), so they go in as they are, comma-separated.
        const answer = await ask(klipyEndpoint(apiKey, 'items', `slugs=${slugs.join(',')}`), 'default')
        const answered = new Map<string, GifMedia>()
        for (const item of items(answer)) {
          const media = typeof item.slug === 'string' ? klipyMedia(item) : null
          if (media) answered.set(item.slug as string, media)
        }
        for (const slug of slugs) {
          const media = answered.get(slug) ?? answered.get(klipyUntagged(slug))
          if (media) found.set(slug, media)
        }
      }
      return found
    }
  },
  async search(apiKey) {
    return async ({ term, offset, limit }) => {
      const query = new URLSearchParams({ page: String(Math.floor(offset / limit) + 1), per_page: String(limit), content_filter: KLIPY_CONTENT_FILTER })
      if (term) query.set('q', term)
      const answer = await ask(klipyEndpoint(apiKey, term ? 'search' : 'trending', query.toString()), 'no-store')
      const found = items(answer)
        .map(klipyHit)
        .filter((hit): hit is GifHit => hit !== null)
      return { found, next: answer.data?.has_next === true ? offset + limit : null }
    }
  },
}
