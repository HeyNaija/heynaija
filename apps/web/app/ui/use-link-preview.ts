'use client'

import { useEffect, useState } from 'react'
import type { DraftLinkPreview, LinkPreview } from '@/lib/api'

const DEBOUNCE_MS = 600
// While the server reads the page: ask again this often, this many times (about 15 seconds).
const POLL_MS = 1500
const POLL_TRIES = 10
const CACHE_MS = 60_000
const CACHE_MAX = 50

// The first web address written, as the API finds them (apps/api/src/links/link-text.ts);
// the API trims the punctuation after it and decides whether it is one at all.
const CANDIDATE = /(?<![\p{L}\p{M}\p{N}_@/.:=-])(?:https?:\/\/|www\.)[^\s<>"]+/iu

/** Where the first web address in `text` starts, or -1. */
export const addressAt = (text: string): number => CANDIDATE.exec(text)?.index ?? -1

// Cards already read, by the address as written; shared by every composer on the page.
// Kept for a minute, so a card the server has since read again is not shown stale for long.
const cache = new Map<string, { preview: LinkPreview | null; at: number }>()

function remember(written: string, preview: LinkPreview | null) {
  cache.delete(written)
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!)
  cache.set(written, { preview, at: Date.now() })
}

/** A fresh card for `written`: the card, null for none, or undefined if it must be asked for. */
function known(written: string): LinkPreview | null | undefined {
  const hit = cache.get(written)
  return hit && Date.now() - hit.at <= CACHE_MS ? hit.preview : undefined
}

async function ask(written: string, signal: AbortSignal): Promise<DraftLinkPreview | null> {
  const res = await fetch(`/api/v1/link-preview?${new URLSearchParams({ url: written })}`, { signal })
  return res.ok ? res.json() : null
}

/**
 * The card the first address in `text` will have once posted, read by the server
 * after a pause in typing, with the address as written. Null while there is none,
 * or while `enabled` is false.
 */
export function useLinkPreview(text: string, enabled: boolean): { written: string; preview: LinkPreview } | null {
  // Without the full stop or comma that ends a sentence after it.
  const written = enabled ? (CANDIDATE.exec(text)?.[0].replace(/[.,;:!?'"…]+$/u, '') ?? null) : null
  const preview = usePreviewOf(written)
  return written && preview ? { written, preview } : null
}

function usePreviewOf(written: string | null): LinkPreview | null {
  const [found, setFound] = useState<{ written: string; preview: LinkPreview | null } | null>(null)

  useEffect(() => {
    if (!written || known(written) !== undefined) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    let tries = 0
    const attempt = () => {
      ask(written, controller.signal)
        .then((answer) => {
          if (controller.signal.aborted) return
          // An error, the rate limit or the switch being off: no card for now. The post still gets one if it can.
          if (!answer) return
          if (answer.pending) {
            if (++tries < POLL_TRIES) timer = setTimeout(attempt, POLL_MS)
            return
          }
          remember(written, answer.preview)
          setFound({ written, preview: answer.preview })
        })
        .catch(() => {})
    }
    timer = setTimeout(attempt, DEBOUNCE_MS)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [written])

  if (!written) return null
  return known(written) ?? (found?.written === written ? found.preview : null)
}
