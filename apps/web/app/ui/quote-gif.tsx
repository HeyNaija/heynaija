'use client'

import type { GifTag } from '@/lib/gif/types'
import { useGifMedia } from './use-gif-media'

/**
 * The first frame of a quoted post's GIF whose provider the reader's browser must ask for it
 * (KLIPY). It never moves in a quote. Inside the quote's link, so a failure is said, not retried:
 * the post itself has Try again.
 */
export function QuoteGif({ gif, alt }: { gif: GifTag; alt: string }) {
  const shown = useGifMedia(gif)
  if (shown.state === 'unavailable') return <span className="quoted-post-note">GIF unavailable.</span>
  if (shown.state === 'failed') return <span className="quoted-post-note">GIF could not load. Open the post to try again.</span>
  return (
    <span className="quoted-post-images" data-count={1}>
      {shown.state === 'ready' ? (
        // eslint-disable-next-line @next/next/no-img-element -- the provider's own first frame, loaded from them directly
        <img src={shown.media.stillUrl} alt={alt} loading="lazy" decoding="async" referrerPolicy="no-referrer" />
      ) : (
        <span role="status" aria-label={`Loading GIF${alt ? `: ${alt}` : ''}`} />
      )}
    </span>
  )
}
