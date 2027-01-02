import Link from 'next/link'
import type { TextPart } from '@/lib/mentions'
import { PostPermalink } from './post-permalink'
import { PostText } from './post-text'

/**
 * A long post in a list (apps/web/DESIGN.md, "Long posts"): its start, then Show
 * more, a link to the post's own page, which shows all of it. The text keeps the
 * card's link, so a tap on it still opens the post.
 */
export function LongPostText({
  href,
  label,
  rich,
  start,
  of,
}: {
  href: string
  /** The card link's name, when the text has links of its own and sits beside it. */
  label: string
  /** Mentions, hashtags or links in the text. */
  rich: boolean
  /** The start of the post, ending with an ellipsis. */
  start: TextPart[]
  /** What Show more is of, for screen readers: " of this post by @ada". */
  of: string
}) {
  return (
    <>
      <p className="post-body post-long mt-3 whitespace-pre-wrap break-words">
        {rich ? (
          <PostPermalink href={href} label={label} beside>
            <PostText parts={start} />
          </PostPermalink>
        ) : (
          <PostPermalink href={href}>{start.map((part) => part.text).join('')}</PostPermalink>
        )}
      </p>
      <p className="mt-1">
        <Link prefetch={false} href={href} className="post-more">
          Show more<span className="sr-only">{of}</span>
        </Link>
      </p>
    </>
  )
}
