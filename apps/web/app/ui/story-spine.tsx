import Link from 'next/link'
import type { ReactNode } from 'react'
import type { Post } from '@/lib/api'
import { foldLabel } from '@/lib/story-fold'
import { ChevronIcon } from './icons'
import { LinkedUpdateScroll } from './linked-update-scroll'
import { renderThreadRow } from './thread-row'

/**
 * A story's updates under its first post, oldest first, joined by a line in the
 * gutter that curves into each one. A story is read from the start: with
 * `folded`, the later updates wait behind one link after the first few. For its
 * author, `writer` is the box at the end that adds the next one. Each update
 * opens its replies under it, as a reply does, one level in from the story's
 * line, which runs on past them.
 */
export function StorySpine({ story, updates, folded, viewerId, now, writer }: {
  story: Post
  /** Shown from update 1, oldest first. */
  updates: Post[]
  /** How many later updates are left out. */
  folded: number
  viewerId: string | null
  now: number
  writer?: ReactNode
}) {
  const next = updates.length + 1
  return (
    <>
      <ol id="updates" className="story-spine" aria-label="Updates">
        {updates.map((update, index) => (
          // One level in from the first post, as its replies are. The fold below
          // opens the story at the first update it held.
          <li key={update.id} id={`update-${index + 1}`}>{renderThreadRow(update, viewerId, now, 1, null).node}</li>
        ))}
        {folded > 0 ? (
          <li className="story-fold">
            <Link prefetch={false} href={`/p/${story.id}?updates=all#update-${next}`} scroll={false}>
              <ChevronIcon size={16} />
              {foldLabel(next, next + folded - 1)}
            </Link>
          </li>
        ) : null}
        {writer ? <li className="story-add">{writer}</li> : null}
      </ol>
      {/* A link to one update (#post-<id>) opens the story there, once the updates have come. */}
      <LinkedUpdateScroll />
    </>
  )
}
