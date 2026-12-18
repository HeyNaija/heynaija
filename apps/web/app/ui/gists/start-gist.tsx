'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useId, useRef, useState } from 'react'
import { CURRENT_GIST_KEY, fromLagosInput, lagosInput, scheduleProblem, TITLE_MAX, titleProblem, type GistView } from '@/lib/gists'
import { gistCall } from './api'
import { YourTime } from './scheduled-gist'

type Place = { id: string; name: string }

/**
 * "Start a Gist" at /gists/new, reached from the Gists button in the top bar: a title,
 * who can listen (everyone, or one of the host's communities), and, with the
 * gistScheduling flag on, when: now, or later at a time (docs/adr/0017).
 */
export function StartGist({ communities, scheduling }: { communities: Place[]; scheduling: boolean }) {
  const router = useRouter()
  const fieldId = useId()
  const hintId = useId()
  const [title, setTitle] = useState('')
  const [place, setPlace] = useState('')
  const [later, setLater] = useState(false)
  const [at, setAt] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [current, setCurrent] = useState<string | null>(null)
  const [hosting, setHosting] = useState<string | null>(null)
  const backRef = useRef<HTMLAnchorElement>(null)
  const started = useRef(false)

  // A Gist the member is in is remembered for this tab; a host who lost the tab is
  // told which one is theirs when they try to start another.
  useEffect(() => setCurrent(sessionStorage.getItem(CURRENT_GIST_KEY)), [])
  // Next keeps a page you leave mounted but hidden, and shows it as it was when you come Back.
  // Effects run again when it is shown, so a Gist started from here leaves no "Starting…" behind.
  useEffect(() => {
    if (!started.current) return
    started.current = false
    setBusy(false)
    setTitle('')
  }, [])
  useEffect(() => {
    if (hosting) backRef.current?.focus()
  }, [hosting])

  function chooseLater(on: boolean) {
    setLater(on)
    // An hour from now, on the hour, as a starting point.
    if (on && !at) setAt(lagosInput(new Date(Math.ceil((Date.now() + 3_600_000) / 3_600_000) * 3_600_000)))
  }

  async function start(event: React.FormEvent) {
    event.preventDefault()
    const problem = titleProblem(title) ?? (later ? scheduleProblem(at, Date.now()) : null)
    if (problem) return setError(problem)
    setBusy(true)
    setError(null)
    const res = await gistCall<GistView>('POST', '', {
      title: title.trim(),
      communityId: place || null,
      ...(later ? { scheduledFor: fromLagosInput(at)!.toISOString() } : {}),
    })
    if (res.ok) {
      started.current = true
      return router.push(`/gists/${res.data.id}`)
    }
    setBusy(false)
    setError(res.message ?? (later ? 'Could not schedule the Gist. Try again.' : 'Could not start the Gist. Try again.'))
    if (res.code === 'already_hosting' && res.gistId) setHosting(res.gistId)
  }

  return (
    <section className="square-card gist-section" aria-labelledby={`${fieldId}-h`}>
      <h1 id={`${fieldId}-h`} className="page-title">
        Start a Gist
      </h1>
      <p id={hintId} className="mt-1 text-sm text-muted">
        A live audio room. You talk, others listen, and you choose who else may speak. Not recorded. Needs JavaScript and a browser with a microphone.
      </p>
      <form onSubmit={start} className="mt-4 flex flex-col gap-4" noValidate>
        <label htmlFor={fieldId} className="flex flex-col gap-1.5">
          <span className="field-label">Gist title</span>
          <input
            id={fieldId}
            className="field"
            value={title}
            maxLength={TITLE_MAX}
            placeholder="What is it about?"
            aria-describedby={hintId}
            aria-invalid={error ? true : undefined}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>

        {communities.length > 0 ? (
          <label className="flex flex-col gap-1.5">
            <span className="field-label">Who can listen</span>
            <select className="field" value={place} onChange={(e) => setPlace(e.target.value)}>
              <option value="">Everyone</option>
              {communities.map((c) => (
                <option key={c.id} value={c.id}>
                  Members of {c.name}
                </option>
              ))}
            </select>
            <span className="field-hint">{place ? 'Only members of this community can open it and listen.' : 'Anyone on HeyNaija who can use Gists.'}</span>
          </label>
        ) : null}

        {scheduling ? (
          // min-w-0: a fieldset is as wide as its content by default, and the date field would push past the card at 320px.
          <fieldset className="flex min-w-0 flex-col gap-2">
            <legend className="field-label">When</legend>
            <div className="mt-1 flex flex-wrap gap-x-5 gap-y-2">
              <label className="flex min-h-9 items-center gap-2.5 text-[15px]">
                <input type="radio" name="when" checked={!later} onChange={() => chooseLater(false)} />
                Now
              </label>
              <label className="flex min-h-9 items-center gap-2.5 text-[15px]">
                <input type="radio" name="when" checked={later} onChange={() => chooseLater(true)} />
                Later
              </label>
            </div>
            {later ? (
              <label className="flex flex-col gap-1.5">
                <span className="field-label">Starts (Lagos time)</span>
                <input type="datetime-local" className="field" value={at} onChange={(e) => setAt(e.target.value)} />
                <YourTime lagos={at} />
                <span className="field-hint">
                  From 10 minutes to 30 days ahead. Members can ask for a reminder, and you start it yourself from 15 minutes before.
                </span>
              </label>
            ) : null}
          </fieldset>
        ) : null}

        <div>
          <button type="submit" disabled={busy} className="btn btn-primary gist-btn">
            {later ? (busy ? 'Scheduling…' : 'Schedule Gist') : busy ? 'Starting…' : 'Go live'}
          </button>
        </div>
      </form>
      {error ? (
        <p role="alert" className="notice notice-danger mt-3">
          {error}
        </p>
      ) : null}
      {hosting || current ? (
        <p className="mt-3 text-sm">
          <Link ref={backRef} href={`/gists/${hosting ?? current}`} className="font-semibold text-accent-strong hover:underline">
            {hosting ? 'Return to your live Gist' : 'Return to the Gist you are in'}
          </Link>
        </p>
      ) : null}
    </section>
  )
}
