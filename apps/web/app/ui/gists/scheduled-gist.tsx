'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import { BellIcon, BellRingIcon, FlagIcon, LinkIcon, LiveIcon } from '@/app/ui/icons'
import { LocalTime } from '@/app/ui/local-time'
import { formatTime, HOME_ZONE } from '@/app/ui/time'
import { fromLagosInput, lagosInput, LIVE_POLL_MS, personName, reminderCountLabel, scheduleProblem, startOpensAt, type GistView } from '@/lib/gists'
import { gistCall } from './api'
import { ReportGist } from './report-gist'
import { Sheet } from './sheet'

/**
 * A scheduled Gist's page (docs/adr/0017): when it starts, who hosts it, and Remind me.
 * Its host has Start now (from 15 minutes before), Change time, Cancel Gist and Copy link.
 * Nothing plays here. The page asks again every 30 seconds while it is in view, and once
 * the Gist has started or ended the server draws the room instead.
 */
export function ScheduledGist({ initial }: { initial: GistView }) {
  const router = useRouter()
  const [view, setView] = useState(initial)
  const [now, setNow] = useState<number | null>(null)
  const [busy, setBusy] = useState<'remind' | 'start' | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [note, setNote] = useState('')
  const [sheet, setSheet] = useState<'time' | 'cancel' | 'report' | null>(null)
  const titleRef = useRef<HTMLHeadingElement>(null)
  const id = view.id
  const host = view.viewer.role === 'host'
  const startable = now !== null && view.scheduledFor !== null && now >= startOpensAt(view.scheduledFor)

  // A newer view from the server (after router.refresh) replaces the one held here.
  useEffect(() => setView(initial), [initial])

  // The clock, for Start now, every 15 seconds.
  useEffect(() => {
    setNow(Date.now())
    const clock = setInterval(() => setNow(Date.now()), 15_000)
    return () => clearInterval(clock)
  }, [])

  // The server's view every 30 seconds while the page is in view, as Live now asks.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const ask = async () => {
      clearTimeout(timer)
      if (document.hidden) return
      const res = await gistCall<GistView>('GET', `/${id}`)
      if (res.ok) {
        if (res.data.status !== 'scheduled') return router.refresh()
        setView(res.data)
      }
      timer = setTimeout(ask, LIVE_POLL_MS)
    }
    const onVisibility = () => (document.hidden ? clearTimeout(timer) : void ask())
    timer = setTimeout(ask, LIVE_POLL_MS)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [id, router])

  async function remind(on: boolean) {
    setBusy('remind')
    setProblem(null)
    const res = await gistCall(on ? 'PUT' : 'DELETE', `/${id}/reminder`)
    setBusy(null)
    if (!res.ok) return setProblem(res.message ?? 'That did not work. Try again.')
    setView((v) => ({ ...v, viewer: { ...v.viewer, reminded: on } }))
    setNote(on ? 'Reminder set. You will get a notification when it starts.' : 'Reminder removed.')
  }

  async function start() {
    setBusy('start')
    setProblem(null)
    const res = await gistCall<GistView>('POST', `/${id}/start`)
    if (res.ok) return router.refresh()
    setBusy(null)
    setProblem(res.message ?? 'Could not start the Gist. Try again.')
  }

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(new URL(`/gists/${id}`, location.origin).href)
      setNote('Link copied.')
    } catch {
      setNote('Could not copy the link. Copy it from the address bar.')
    }
  }

  return (
    <div className="page-stack gist-room">
      <div role="status" aria-live="polite" className="sr-only">
        {note}
      </div>

      <header className="square-card gist-section gist-head">
        {view.scheduledFor ? (
          <p className="gist-soon">
            Starts <LocalTime at={view.scheduledFor} as="starts" />
          </p>
        ) : null}
        <h1 ref={titleRef} tabIndex={-1} className="page-title mt-2">
          {view.title}
        </h1>
        <p className="mt-2 text-sm text-muted">
          Hosted by{' '}
          <Link href={`/u/${view.host.handle}`} className="font-semibold text-ink hover:underline">
            {personName(view.host)}
          </Link>
          {view.community ? (
            <>
              {' in '}
              <Link href={`/c/${view.community.slug}`} className="hover:underline">
                {view.community.name}
              </Link>
            </>
          ) : null}
        </p>

        {host ? (
          <>
            <p className="mt-3 text-sm">{reminderCountLabel(view.reminderCount ?? 0)}</p>
            <div className="gist-actions mt-3">
              {startable ? (
                <button type="button" className="btn btn-primary gist-btn" disabled={busy === 'start'} onClick={start}>
                  <LiveIcon size={18} />
                  {busy === 'start' ? 'Starting…' : 'Start now'}
                </button>
              ) : null}
              <button type="button" className="btn btn-secondary gist-btn" aria-haspopup="dialog" onClick={() => setSheet('time')}>
                Change time
              </button>
              <button type="button" className="btn btn-secondary gist-btn" onClick={copyLink}>
                <LinkIcon size={18} />
                Copy link
              </button>
              <button type="button" className="btn btn-secondary gist-btn" aria-haspopup="dialog" onClick={() => setSheet('cancel')}>
                Cancel Gist
              </button>
            </div>
            {!startable && view.scheduledFor ? (
              <p className="mt-3 text-sm text-muted">
                You can start it from <LocalTime at={new Date(startOpensAt(view.scheduledFor)).toISOString()} as="starts" />. It does not start by itself. If you
                have not started it an hour after the time, it ends and those waiting are told.
              </p>
            ) : (
              <p className="mt-3 text-sm text-muted">Everyone who asked for a reminder is told when you start.</p>
            )}
          </>
        ) : (
          <>
            <div className="gist-actions mt-4">
              <button
                type="button"
                className={`btn gist-btn ${view.viewer.reminded ? 'btn-secondary' : 'btn-primary'}`}
                aria-pressed={view.viewer.reminded}
                disabled={busy === 'remind'}
                onClick={() => remind(!view.viewer.reminded)}
              >
                {view.viewer.reminded ? <BellRingIcon size={18} /> : <BellIcon size={18} />}
                {view.viewer.reminded ? 'Reminder set' : 'Remind me'}
              </button>
              <button type="button" className="btn btn-secondary gist-btn" aria-haspopup="dialog" onClick={() => setSheet('report')}>
                <FlagIcon size={18} />
                Report
              </button>
            </div>
            <p className="mt-3 text-sm text-muted">
              {view.viewer.reminded
                ? 'You will get a notification when the host starts it. Tap Reminder set to take it away.'
                : 'Tap Remind me to get a notification when the host starts it.'}
            </p>
          </>
        )}

        {problem ? (
          <p role="alert" className="notice notice-danger mt-3">
            {problem}
          </p>
        ) : null}
      </header>

      <Sheet open={sheet === 'time'} onClose={() => setSheet(null)} title="Change time">
        <ChangeTime
          view={view}
          onDone={(next) => {
            setSheet(null)
            if (!next) return
            setView(next)
            setNote('Time changed. Everyone who asked for a reminder is told.')
          }}
        />
      </Sheet>
      <Sheet open={sheet === 'cancel'} onClose={() => setSheet(null)} title="Cancel Gist">
        <CancelGist view={view} onClose={() => setSheet(null)} onCancelled={() => router.refresh()} />
      </Sheet>
      <Sheet open={sheet === 'report'} onClose={() => setSheet(null)} title="Report this Gist">
        <ReportGist gistId={id} onDone={() => setSheet(null)} />
      </Sheet>
    </div>
  )
}

const unchanging = () => () => {}

/** The time in the host's own zone, when that is not Lagos. Nothing on the server's render. */
export function YourTime({ lagos }: { lagos: string }) {
  const zone = useSyncExternalStore(unchanging, () => Intl.DateTimeFormat().resolvedOptions().timeZone || HOME_ZONE, () => null)
  const at = fromLagosInput(lagos)
  if (!zone || !at) return null
  const yours = formatTime(at.toISOString(), 'starts', 0, zone)
  if (yours === formatTime(at.toISOString(), 'starts', 0, HOME_ZONE)) return null
  return <span className="field-hint">That is {yours} where you are.</span>
}

function ChangeTime({ view, onDone }: { view: GistView; onDone: (next: GistView | null) => void }) {
  const fieldId = useId()
  const [value, setValue] = useState(() => (view.scheduledFor ? lagosInput(view.scheduledFor) : ''))
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function save(event: React.FormEvent) {
    event.preventDefault()
    const problem = scheduleProblem(value, Date.now())
    if (problem) return setError(problem)
    setBusy(true)
    setError(null)
    const res = await gistCall<GistView>('PUT', `/${view.id}/schedule`, { scheduledFor: fromLagosInput(value)!.toISOString() })
    setBusy(false)
    if (res.ok) return onDone(res.data)
    setError(res.status === 429 ? 'You have changed the time a lot. Try again later.' : (res.message ?? 'Could not change the time. Try again.'))
  }

  return (
    <form onSubmit={save} className="flex flex-col gap-4" noValidate>
      <label htmlFor={fieldId} className="flex flex-col gap-1.5">
        <span className="field-label">Starts (Lagos time)</span>
        <input id={fieldId} type="datetime-local" className="field" value={value} aria-invalid={error ? true : undefined} onChange={(e) => setValue(e.target.value)} />
        <YourTime lagos={value} />
      </label>
      <p className="text-sm text-muted">Everyone who asked for a reminder is told the new time.</p>
      {error ? (
        <p role="alert" className="notice notice-danger">
          {error}
        </p>
      ) : null}
      <div className="gist-actions">
        <button type="submit" className="btn btn-primary gist-btn" disabled={busy}>
          {busy ? 'Saving…' : 'Save time'}
        </button>
        <button type="button" className="btn btn-secondary gist-btn" onClick={() => onDone(null)}>
          Keep the time
        </button>
      </div>
    </form>
  )
}

function CancelGist({ view, onClose, onCancelled }: { view: GistView; onClose: () => void; onCancelled: () => void }) {
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const waiting = view.reminderCount ?? 0

  async function cancel() {
    setBusy(true)
    setError(null)
    const res = await gistCall('POST', `/${view.id}/cancel`)
    if (res.ok) return onCancelled()
    setBusy(false)
    setError(res.message ?? 'Could not cancel the Gist. Try again.')
  }

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm">
        The Gist ends before it starts, and cannot be started again.
        {waiting > 0
          ? ` ${waiting.toLocaleString('en-NG')} ${waiting === 1 ? 'member who asked for a reminder is' : 'members who asked for a reminder are'} told.`
          : ''}
      </p>
      {error ? (
        <p role="alert" className="notice notice-danger">
          {error}
        </p>
      ) : null}
      <div className="gist-actions">
        <button type="button" className="btn btn-danger gist-btn" disabled={busy} onClick={cancel}>
          {busy ? 'Cancelling…' : 'Cancel Gist'}
        </button>
        <button type="button" className="btn btn-secondary gist-btn" onClick={onClose}>
          Keep it
        </button>
      </div>
    </div>
  )
}
