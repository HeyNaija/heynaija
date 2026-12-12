'use client'

import Link from 'next/link'
import { useEffect, useRef, useSyncExternalStore } from 'react'
import type { TextPart } from '@/lib/mentions'
import { shownInFull } from '@/lib/shown-in-full'
import { PostPermalink } from './post-permalink'
import { PostText } from './post-text'

const unchanging = () => () => {}

/**
 * A long post in a list (apps/web/DESIGN.md, "Long posts"): its start, then Show
 * more, which shows the rest in the same card, as X does. The reader stays where
 * they are in the list, and the post stays whole for the rest of the visit. Without
 * JavaScript, and until the page's scripts run, Show more is a link to the post's
 * own page instead. The text keeps the card's link, so a tap on it still opens the
 * post.
 */
export function LongPostText({
  id,
  href,
  label,
  rich,
  start,
  whole,
  of,
}: {
  id: string
  href: string
  /** The card link's name, when the text has links of its own and sits beside it. */
  label: string
  /** Mentions, hashtags or links in the text. */
  rich: boolean
  /** The start of the post, ending with an ellipsis. */
  start: TextPart[]
  /** All of it. */
  whole: TextPart[]
  /** What Show more is of, for screen readers: " of this post by @ada". */
  of: string
}) {
  // Drawn short on the server and while the page comes in; whole once the reader asked.
  const full = useSyncExternalStore(shownInFull.subscribe, () => shownInFull.has(id), () => false)
  const live = useSyncExternalStore(unchanging, () => true, () => false)
  const text = useRef<HTMLParagraphElement>(null)
  const focusText = useRef(false)

  // Show more goes once it is used, so focus moves to the text it opened rather than
  // falling to the page, and a screen reader reads the post on from there.
  useEffect(() => {
    if (!full || !focusText.current) return
    focusText.current = false
    text.current?.focus({ preventScroll: true })
  }, [full])

  const parts = full ? whole : start
  const more = (
    <>
      Show more<span className="sr-only">{of}</span>
    </>
  )
  return (
    <>
      <p ref={text} tabIndex={full ? -1 : undefined} className="post-body post-long mt-3 whitespace-pre-wrap break-words">
        {rich ? (
          <PostPermalink href={href} label={label} beside>
            <PostText parts={parts} />
          </PostPermalink>
        ) : (
          <PostPermalink href={href}>{parts.map((part) => part.text).join('')}</PostPermalink>
        )}
      </p>
      {full ? null : (
        <p className="mt-1">
          {live ? (
            <button
              type="button"
              className="post-more"
              onClick={() => {
                focusText.current = true
                shownInFull.show(id)
              }}
            >
              {more}
            </button>
          ) : (
            <Link prefetch={false} href={href} className="post-more">
              {more}
            </Link>
          )}
        </p>
      )}
    </>
  )
}
