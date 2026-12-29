import Link from 'next/link'
import type { QuotedPost } from '@/lib/api'
import { quoteMedia } from '@/lib/quote-media'
import { Avatar } from './avatar'
import { FounderBadge } from './founder-badge'
import { LocalTime } from './local-time'
import { ModeratorLabelLine } from './moderator-label'
import { QuoteGif } from './quote-gif'

/**
 * The post a quote post quotes, shown inside it as one link to that post. Its
 * images are small previews here; they open full size on the post itself. A GIF
 * shows its first frame and a video is named (lib/quote-media.ts).
 */
export function QuotedPostCard({ quote, now, saver = false, label = 'Quoted post' }: { quote: QuotedPost; now: number; saver?: boolean; label?: string }) {
  if (quote.unavailable) {
    return <p className="quoted-post is-unavailable">This post is no longer available.</p>
  }
  const media = quoteMedia(quote, saver)
  return (
    <Link prefetch={false} href={`/p/${quote.id}`} className="quoted-post">
      <span className="quoted-post-label">{label}</span>
      <span className="quoted-post-meta">
        <Avatar handle={quote.authorHandle} src={quote.authorAvatar} size={28} />
        <span className="quoted-post-identity">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="truncate font-semibold text-ink">{quote.authorName ?? `@${quote.authorHandle}`}</span>
            {quote.authorFounder ? <FounderBadge plain /> : null}
          </span>
          {quote.authorName ? <span className="truncate">@{quote.authorHandle}</span> : null}
        </span>
        <span className="shrink-0">
          <LocalTime at={quote.createdAt} now={now} />
          {quote.editedAt ? ' · Edited' : null}
        </span>
      </span>
      {quote.replyParentId ? <span className="quoted-post-note">Replying to a post</span> : null}
      {quote.text ? <span className="quoted-post-text">{quote.text}</span> : null}
      {media?.kind === 'note' ? (
        <span className="quoted-post-note">{media.text}</span>
      ) : media?.kind === 'gif' ? (
        <span className="quoted-post-images" data-count={1}>
          {/* eslint-disable-next-line @next/next/no-img-element -- the provider's own first frame, loaded from them directly */}
          <img src={media.src} alt={media.alt} loading="lazy" decoding="async" referrerPolicy="no-referrer" />
        </span>
      ) : media?.kind === 'gif-lookup' ? (
        <QuoteGif gif={media.gif} alt={media.alt} />
      ) : media?.kind === 'images' ? (
        <span className="quoted-post-images" data-count={quote.images.length}>
          {quote.images.map((image) => (
            // eslint-disable-next-line @next/next/no-img-element -- already resized; next/image would resize again
            <img key={image.src} src={`${image.src}/${image.animated ? 'still' : '640'}.webp`} alt={image.alt} loading="lazy" decoding="async" />
          ))}
        </span>
      ) : null}
      {/* A moderator's label (ADR 0049): its title only, as the whole card is a link. */}
      {quote.moderatorLabel ? <ModeratorLabelLine label={quote.moderatorLabel} /> : null}
    </Link>
  )
}
