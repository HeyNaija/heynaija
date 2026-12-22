'use client'

import Link from 'next/link'
import { useActionState, useEffect, useRef, useState } from 'react'
import { removeSchool, saveSchoolEntry, type SchoolEntryState } from '@/app/school-actions'
import { classOrCourseLabel, type Findable, placeText, type SchoolEntry, type SchoolKind, type SchoolPlace, spanText, type TypedYears } from '@/lib/schools'
import { SubmitButton } from '@/app/ui/submit-button'
import { YearsFields } from './years-fields'

/**
 * Your years at a school (docs/adr/0050): "Add to my schools" on its page when it is not
 * one of yours, or, on Your years' own page when it is, your years and who can find you
 * there, with Remove. Both land on the school's page (docs/adr/0055). A school with more
 * than one place asks which one you went to.
 */
export function SchoolEntryForm({
  slug,
  kind,
  places,
  thisYear,
  mine,
  typed = {},
}: {
  slug: string
  kind: SchoolKind
  places: SchoolPlace[]
  thisYear: number
  mine: SchoolEntry | null
  /** What to start from when it is not yours yet: typed on Add a school, or the year searched for. */
  typed?: TypedYears
}) {
  const [state, action, pending] = useActionState<SchoolEntryState, FormData>(saveSchoolEntry, {})
  const [round, setRound] = useState(0)
  const sent = state.error ? state.values : undefined
  const refusal = useRef<HTMLParagraphElement>(null)

  // React empties a form after its action: after a refusal, fill it in again as it was sent.
  useEffect(() => {
    if (!state.error) return
    setRound((n) => n + 1)
    refusal.current?.focus()
  }, [state])

  // "Add the name you went by" opens this page at that part, which streams in after the page itself.
  const known = useRef<HTMLDetailsElement>(null)
  useEffect(() => {
    if (window.location.hash !== '#known' || !known.current) return
    known.current.scrollIntoView({ block: 'start' })
    known.current.querySelector('input')?.focus({ preventScroll: true })
  }, [])

  const defaults = sent
    ? {
        startYear: sent.startYear,
        endYear: sent.endYear,
        leftEarly: sent.leftEarly === 'on',
        setYear: sent.setYear ?? '',
        otherSetYear: sent.otherSetYear ?? '',
        findable: (sent.findable ?? 'only_me') as Findable,
        siteId: sent.siteId ?? '',
        knownAs: sent.knownAs ?? '',
        classOrCourse: sent.classOrCourse ?? '',
      }
    : mine
      ? {
          startYear: String(mine.startYear),
          endYear: String(mine.endYear),
          leftEarly: mine.leftEarly,
          setYear: mine.setYear === null ? '' : String(mine.setYear),
          otherSetYear: mine.otherSetYear === null ? '' : String(mine.otherSetYear),
          findable: mine.findable,
          siteId: mine.siteId ?? '',
          knownAs: mine.knownAs ?? '',
          classOrCourse: mine.classOrCourse ?? '',
        }
      : { ...typed, siteId: '', knownAs: '', classOrCourse: '' }

  return (
    <div className="flex flex-col gap-4">
      <form key={round} action={action} className="flex flex-col gap-5">
        <input type="hidden" name="slug" value={slug} />
        {places.length > 1 ? (
          <div className="flex flex-col gap-1.5">
            <label htmlFor="entry-site" className="field-label">
              Where you went
            </label>
            <select id="entry-site" name="siteId" defaultValue={defaults.siteId} className="field field-sm">
              <option value="">Not sure</option>
              {places.map((place) => (
                <option key={place.id} value={place.id}>
                  {[placeText(place), spanText(place.fromYear, place.toYear)].filter(Boolean).join(' · ')}
                </option>
              ))}
            </select>
          </div>
        ) : null}
        <YearsFields id="entry" kind={kind} thisYear={thisYear} defaults={defaults} />
        {/* Open on Your years' own page, where people come to fill it in; folded on a first add. */}
        <details id="known" ref={known} className="school-more school-answer" open={Boolean(mine || defaults.knownAs || defaults.classOrCourse)}>
          <summary>How people there knew you (optional)</summary>
          <div className="school-more-body">
          <p id="entry-known-hint" className="field-hint">
            Your name or class then helps people recognise you. Only people who can find you here see them, in this school’s lists.
          </p>
          <div className="flex flex-col gap-1.5">
            <label htmlFor="entry-known-as" className="text-sm text-muted">
              The name you went by
            </label>
            <input
              id="entry-known-as"
              name="knownAs"
              maxLength={60}
              autoComplete="off"
              defaultValue={defaults.knownAs}
              aria-describedby="entry-known-as-hint"
              className="field field-sm"
            />
            <p id="entry-known-as-hint" className="field-hint">
              A maiden name or a nickname, if people there knew you by another name.
            </p>
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor="entry-class" className="text-sm text-muted">
              {classOrCourseLabel(kind)}
            </label>
            <input
              id="entry-class"
              name="classOrCourse"
              maxLength={60}
              autoComplete="off"
              defaultValue={defaults.classOrCourse}
              aria-describedby="entry-class-hint"
              className="field field-sm"
            />
            <p id="entry-class-hint" className="field-hint">
              {kind === 'secondary_school' ? 'For example, SS3B or Blue House.' : 'For example, Mechanical Engineering.'}
            </p>
          </div>
          </div>
        </details>
        <div className="flex flex-wrap items-center gap-3">
          <button type="submit" disabled={pending} className="btn btn-primary">
            {pending ? 'Saving…' : mine ? 'Save' : 'Add to my schools'}
          </button>
          {mine ? (
            <Link href={`/schools/${encodeURIComponent(slug)}`} className="btn btn-ghost">
              Cancel
            </Link>
          ) : null}
        </div>
        <p ref={refusal} tabIndex={-1} role="alert" className="text-sm text-danger empty:hidden">
          {state.error}
        </p>
      </form>
      {mine ? (
        <form action={removeSchool} className="flex flex-col gap-2 border-t border-[var(--line)] pt-4">
          <input type="hidden" name="slug" value={slug} />
          <p className="field-hint">Removing it takes it off your list only. The school stays for everyone else.</p>
          <div>
            <SubmitButton
              className="min-h-10 text-sm font-semibold text-danger hover:underline"
              confirmTitle="Remove this school?"
              confirmMessage="Your years and what people there knew you by are deleted, and you leave its circles. The school stays for everyone else."
              confirmLabel="Remove"
            >
              Remove from my schools
            </SubmitButton>
          </div>
        </form>
      ) : null}
    </div>
  )
}
