'use client'

import { useEffect, useState } from 'react'
import { lookupKey } from '@/lib/gif/keys'
import { knownGif, lookupGif } from '@/lib/gif/lookup'
import { gifShow } from '@/lib/gif/providers'
import type { GifMedia, GifProvider } from '@/lib/gif/types'

export type GifShown =
  | { state: 'ready'; provider: GifProvider; media: GifMedia }
  /** Asking the provider; or, while `ask` is false, not asked yet. */
  | { state: 'waiting'; provider: GifProvider }
  /** The provider could not be reached: `retry` asks again. */
  | { state: 'failed'; provider: GifProvider; retry: () => void }
  /** A provider this app does not know, an id that does not fit it, or a GIF the provider no longer serves. */
  | { state: 'unavailable' }

type Answer = { for: string; media: GifMedia | null } | { for: string; failed: true }

/**
 * A posted GIF's media. A provider that builds it from the id (GIPHY) has it at once; one that
 * must be asked (KLIPY) is asked from the reader's browser once `ask` is true (a reader saving
 * data has not tapped yet while it is false), never from our server.
 */
export function useGifMedia(tag: { provider: string; id: string }, ask = true): GifShown {
  const shown = gifShow(tag)
  const provider = shown?.provider ?? null
  const asks = shown !== null && shown.media === null
  const apiKey = asks && provider ? lookupKey(provider.id) : null
  const wanted = `${tag.provider}:${tag.id}`
  const [answer, setAnswer] = useState<Answer | null>(null)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (!asks || !provider || !apiKey || !ask) return
    let current = true
    lookupGif(provider, apiKey, tag.id).then(
      (media) => {
        if (current) setAnswer({ for: wanted, media })
      },
      () => {
        if (current) setAnswer({ for: wanted, failed: true })
      },
    )
    return () => {
      current = false
    }
    // `provider` follows from `wanted`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted, asks, apiKey, ask, attempt])

  if (!shown || !provider) return { state: 'unavailable' }
  if (shown.media) return { state: 'ready', provider, media: shown.media }
  // A build with no key for the provider cannot ask it.
  if (!apiKey) return { state: 'unavailable' }
  const known = answer?.for === wanted ? answer : null
  const media = known && 'media' in known ? known.media : knownGif(provider, tag.id)
  if (media) return { state: 'ready', provider, media }
  if (media === null) return { state: 'unavailable' }
  if (known && 'failed' in known) {
    return {
      state: 'failed',
      provider,
      retry: () => {
        setAnswer(null)
        setAttempt((n) => n + 1)
      },
    }
  }
  return { state: 'waiting', provider }
}
