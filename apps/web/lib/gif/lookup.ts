import type { GifLookup, GifMedia, GifProvider } from './types.ts'

type Waiting = { resolve: (media: GifMedia | null) => void; reject: (err: unknown) => void }

/**
 * Posted GIFs of a provider with a lookup (KLIPY), asked for from the reader's browser. Every GIF
 * a page draws in one go is asked for in one request, and the answers are kept for as long as the
 * page is open, so a GIF shown twice (a post and its quote) is asked for once. Nothing is kept
 * beyond the page: KLIPY asks that its content is not cached, and a GIF it removes stops showing
 * on the next visit. A failed request is forgotten, so Try again asks again.
 */
const answers = new Map<string, Promise<GifMedia | null>>()
const settled = new Map<string, GifMedia | null>()
const lookups = new Map<string, Promise<GifLookup>>()
let queued = new Map<string, { provider: GifProvider; apiKey: string; waiting: Map<string, Waiting[]> }>()
let scheduled = false

const keyOf = (provider: GifProvider, id: string) => `${provider.id}:${id}`

/** An answer already in, without waiting: the media, null for a GIF the provider no longer serves, or undefined when not asked yet. */
export const knownGif = (provider: GifProvider, id: string) => settled.get(keyOf(provider, id))

/** The media of one posted GIF: null when the provider no longer serves it; rejects when it could not be asked. */
export function lookupGif(provider: GifProvider, apiKey: string, id: string): Promise<GifMedia | null> {
  const key = keyOf(provider, id)
  const known = answers.get(key)
  if (known) return known
  const answer = new Promise<GifMedia | null>((resolve, reject) => {
    let batch = queued.get(provider.id)
    if (!batch) queued.set(provider.id, (batch = { provider, apiKey, waiting: new Map() }))
    const list = batch.waiting.get(id) ?? []
    list.push({ resolve, reject })
    batch.waiting.set(id, list)
  })
  answers.set(key, answer)
  answer.then(
    (media) => settled.set(key, media),
    () => {
      if (answers.get(key) === answer) answers.delete(key)
    },
  )
  if (!scheduled) {
    scheduled = true
    // Every GIF drawn in the same render asks before this runs, so they go in one request.
    setTimeout(flush, 0)
  }
  return answer
}

function lookupFor(provider: GifProvider, apiKey: string): Promise<GifLookup> {
  const key = `${provider.id}:${apiKey}`
  let loaded = lookups.get(key)
  if (!loaded) {
    loaded = provider.lookup ? provider.lookup(apiKey) : Promise.reject(new Error(`${provider.label} has no lookup`))
    lookups.set(key, loaded)
    loaded.catch(() => lookups.delete(key))
  }
  return loaded
}

async function flush() {
  scheduled = false
  const batches = [...queued.values()]
  queued = new Map()
  await Promise.all(
    batches.map(async ({ provider, apiKey, waiting }) => {
      try {
        const ask = await lookupFor(provider, apiKey)
        const found = await ask([...waiting.keys()])
        for (const [id, list] of waiting) for (const one of list) one.resolve(found.get(id) ?? null)
      } catch (err) {
        for (const list of waiting.values()) for (const one of list) one.reject(err)
      }
    }),
  )
}

/** For tests: forgets every answer and waiting request. */
export function forgetGifLookups() {
  answers.clear()
  settled.clear()
  lookups.clear()
  queued = new Map()
  scheduled = false
}
