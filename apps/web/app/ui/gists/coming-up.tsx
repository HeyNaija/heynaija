'use client'

import Link from 'next/link'
import { useEffect, useId, useState } from 'react'
import { BellIcon, BellRingIcon } from '@/app/ui/icons'
import { LocalTime } from '@/app/ui/local-time'
import { upcomingMeta, type UpcomingGist } from '@/lib/gists'
import { gistCall } from './api'

/**
 * Coming up, on Home under Live now (docs/adr/0017): the scheduled Gists of the next 7 days
 * this member may open, soonest first, at most 5, each with Remind me. The API applies the
 * same checks as Live now. Asked once when Home opens, and again when the tab is looked at.
 * Shows nothing when nothing is scheduled. The member's own Gists are listed without
 * Remind me: a host needs no reminder, and the API refuses one.
 */
export function ComingUp({ meId }: { meId: string }) {
  const headingId = useId()
  const [items, setItems] = useState<UpcomingGist[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [note, setNote] = useState('')

  useEffect(() => {
    let alive = true
    const load = async () => {
      const res = await gistCall<{ items: UpcomingGist[] }>('GET', '/upcoming')
      if (alive && res.ok) setItems(res.data.items)
    }
    const onVisibility = () => void (!document.hidden && load())
    void load()
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      alive = false
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [])

  async function remind(gist: UpcomingGist) {
    const on = !gist.reminded
    setBusy(gist.id)
    const res = await gistCall(on ? 'PUT' : 'DELETE', `/${gist.id}/reminder`)
    setBusy(null)
    if (!res.ok) return setNote(res.message ?? 'That did not work. Try again.')
    setItems((all) => all.map((g) => (g.id === gist.id ? { ...g, reminded: on } : g)))
    setNote(on ? `Reminder set for ${gist.title}.` : `Reminder removed for ${gist.title}.`)
  }

  if (items.length === 0) return null
  return (
    <section className="square-card gist-section" aria-labelledby={headingId}>
      <div role="status" aria-live="polite" className="sr-only">
        {note}
      </div>
      <h2 id={headingId} className="section-title">
        Coming up
      </h2>
      <ul className="gist-live-list">
        {items.map((gist) => (
          <li key={gist.id} className="gist-soon-row">
            <Link href={`/gists/${gist.id}`} className="gist-live-item">
              <span className="gist-live-item-title">{gist.title}</span>
              <span className="text-sm text-muted">
                <LocalTime at={gist.scheduledFor} as="starts" /> · {upcomingMeta(gist)}
              </span>
            </Link>
            {gist.host.id === meId ? null : (
              <button
                type="button"
                className="btn btn-secondary gist-btn"
                aria-pressed={gist.reminded}
                aria-label={`${gist.reminded ? 'Reminder set' : 'Remind me'}: ${gist.title}`}
                disabled={busy === gist.id}
                onClick={() => remind(gist)}
              >
                {gist.reminded ? <BellRingIcon size={18} /> : <BellIcon size={18} />}
                {gist.reminded ? 'Reminder set' : 'Remind me'}
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}
