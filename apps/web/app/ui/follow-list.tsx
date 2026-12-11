'use client'

import Link from 'next/link'
import { useCallback, useEffect, useRef, useState, useTransition } from 'react'
import { loadFollowList } from '@/app/actions'
import type { FollowListMember } from '@/lib/api'
import { type ListKind, listHref } from '@/lib/follow-lists'
import { Avatar } from './avatar'
import { FollowButton } from './follow-button'
import { FounderBadge } from './founder-badge'
import { IdentityBadge } from './identity-badge'
import { OfficialBadge } from './official-badge'

/** Pages that load on their own as the reader nears the end; after that, a button, as the feeds do (more-posts.tsx). */
const AUTO_BATCHES = 4

/**
 * A list of people on a profile (docs/adr/0046), newest follow first: the page the
 * server drew, then more as the reader scrolls. Without JavaScript, "More people"
 * is a link to the next page.
 */
export function FollowList({
  handle,
  list,
  members,
  cursor,
  label,
}: {
  /** Whose profile the list is on. */
  handle: string
  list: ListKind
  members: FollowListMember[]
  cursor: string | null
  label: string
}) {
  const [more, setMore] = useState<FollowListMember[]>([])
  const [next, setNext] = useState(cursor)
  const [loaded, setLoaded] = useState(0)
  const [status, setStatus] = useState<'idle' | 'loading' | 'error'>('idle')
  const [message, setMessage] = useState('')
  const busy = useRef(false)
  const sentinel = useRef<HTMLDivElement>(null)
  const [, startTransition] = useTransition()

  const load = useCallback(() => {
    if (busy.current || !next) return
    busy.current = true
    setStatus('loading')
    setMessage('Loading more people…')
    startTransition(async () => {
      const result = await loadFollowList(handle, list, next).catch(() => ({ error: true }) as const)
      busy.current = false
      if ('error' in result) {
        setStatus('error')
        setMessage('More people could not be loaded.')
        return
      }
      // A follow made while the reader scrolled can move someone up; never show them twice.
      setMore((current) => {
        const shown = new Set([...members, ...current].map((m) => m.handle))
        return [...current, ...result.members.filter((m) => !shown.has(m.handle))]
      })
      setNext(result.cursor)
      setLoaded((n) => n + 1)
      setStatus('idle')
      setMessage(result.members.length === 1 ? '1 more person loaded' : `${result.members.length} more people loaded`)
    })
  }, [handle, list, next, members])

  const auto = loaded < AUTO_BATCHES && status === 'idle' && next !== null
  useEffect(() => {
    const target = sentinel.current
    if (!auto || !target) return
    const observer = new IntersectionObserver(([entry]) => entry.isIntersecting && load(), { rootMargin: '0px 0px 100% 0px' })
    observer.observe(target)
    return () => observer.disconnect()
  }, [auto, load])

  return (
    <>
      <ul className="follow-list content-panel" aria-label={label}>
        {[...members, ...more].map((m) => (
          <FollowRow key={m.handle} member={m} />
        ))}
      </ul>
      <div ref={sentinel} aria-hidden="true" />
      <p role="status" className="sr-only">
        {message}
      </p>
      {status === 'error' ? (
        <div className="notice notice-danger flex flex-wrap items-center justify-between gap-3">
          <span>More people could not be loaded. Check your connection and try again.</span>
          <button type="button" className="btn btn-secondary btn-sm" onClick={load}>
            Try again
          </button>
        </div>
      ) : next ? (
        <Link
          href={listHref(handle, list, next)}
          prefetch={false}
          className="btn btn-secondary btn-block"
          aria-disabled={status === 'loading'}
          onClick={(e) => {
            e.preventDefault()
            load()
          }}
        >
          {status === 'loading' ? 'Loading more people…' : 'More people'}
        </Link>
      ) : null}
    </>
  )
}

/** One person: picture, name and badges, @handle, "Follows you", the bio, and a Follow button. */
function FollowRow({ member: m }: { member: FollowListMember }) {
  const href = `/u/${encodeURIComponent(m.handle)}`
  return (
    <li className="follow-row">
      <Link href={href} prefetch={false} className="shrink-0 rounded-full" tabIndex={-1} aria-hidden="true">
        <Avatar handle={m.handle} src={m.avatar} size={44} />
      </Link>
      <div className="min-w-0 flex-1">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <p className="flex min-w-0 items-center gap-1.5">
              <Link href={href} prefetch={false} className="truncate font-semibold hover:underline">
                {m.displayName ?? `@${m.handle}`}
              </Link>
              {m.identityBadge ? <IdentityBadge /> : null}
              {m.founder ? <FounderBadge plain /> : null}
              {m.automatedBadge ? <OfficialBadge handle={m.handle} /> : null}
            </p>
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-muted">
              {m.displayName ? <span className="truncate">@{m.handle}</span> : null}
              {m.followsYou ? <span className="follows-you">Follows you</span> : null}
            </p>
          </div>
          {m.isSelf ? null : <FollowButton handle={m.handle} following={m.viewerFollows} />}
        </div>
        {m.bio ? <p className="follow-row-bio">{m.bio}</p> : null}
      </div>
    </li>
  )
}
