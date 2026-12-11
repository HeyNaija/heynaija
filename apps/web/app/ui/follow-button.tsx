'use client'

import { useState, useTransition } from 'react'
import { setFollow, toggleFollow } from '@/app/actions'

/**
 * Follow or unfollow someone in a list of people. With JavaScript the button
 * changes at once and the list is left alone; if the server refuses, it changes
 * back and says so. Without JavaScript the form posts to setFollow and the page
 * reloads.
 */
export function FollowButton({ handle, following: drawn }: { handle: string; following: boolean }) {
  const [following, setFollowing] = useState(drawn)
  const [failed, setFailed] = useState(false)
  const [pending, startTransition] = useTransition()

  return (
    <form
      action={setFollow}
      className="shrink-0"
      onSubmit={(e) => {
        e.preventDefault()
        if (pending) return
        const on = !following
        setFollowing(on)
        setFailed(false)
        startTransition(async () => {
          const result = await toggleFollow(handle, on).catch(() => ({ ok: false }))
          if (!result.ok) {
            setFollowing(!on)
            setFailed(true)
          }
        })
      }}
    >
      <input type="hidden" name="handle" value={handle} />
      <input type="hidden" name="on" value={following ? '0' : '1'} />
      <button type="submit" aria-pressed={following} className={`btn btn-sm ${following ? 'btn-secondary' : 'btn-primary'}`}>
        {following ? 'Following' : 'Follow'}
        <span className="sr-only"> @{handle}</span>
      </button>
      <span role="status" className="sr-only">
        {failed ? 'That did not go through. Try again.' : ''}
      </span>
    </form>
  )
}
