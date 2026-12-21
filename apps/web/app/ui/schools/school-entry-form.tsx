'use client'

import { useActionState, useEffect, useRef, useState } from 'react'
import { removeSchool, saveSchoolEntry, type SchoolEntryState } from '@/app/school-actions'
import { classOrCourseLabel, type Findable, placeText, type SchoolEntry, type SchoolKind, type SchoolPlace, spanText } from '@/lib/schools'
import { YearsFields } from './years-fields'

/**
 * Your years at a school on its own page (docs/adr/0050): "Add to my schools" when it
 * is not one of yours, or your years and who can find you there when it is, with
 * Remove. A school with more than one place asks which one you went to.
 */
export function SchoolEntryForm({
  slug,
  kind,
  places,
  thisYear,
  mine,
  year,
}: {
  slug: string
  kind: SchoolKind
  places: SchoolPlace[]
  thisYear: number
  mine: SchoolEntry | null
  /** A year to start from when it is not yours yet (the year searched for). */
  year: number | null
}) {
  const [state, action, pending] = useActionState<SchoolEntryState, FormData>(saveSchoolEntry, {})
  const [round, setRound] = useState(0)
  const sent = state.error ? state.values : undefined
  const status = useRef<HTMLParagraphElement>(null)

  // React empties a form after its action: after a refusal, fill it in again as it was sent.
  useEffect(() => {
    if (!state.error && !state.saved) return
    setRound((n) => n + 1)
    status.current?.focus()
  }, [state])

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
      : { endYear: year ? String(year) : undefined, siteId: '', knownAs: '', classOrCourse: '' }
  // The fields keep what they were first drawn with, so draw them again when what is saved
  // changes elsewhere on the page (Let my years find me), or the form would send the old
  // choice back with the next save.
  const saved = mine
    ? [mine.startYear, mine.endYear, mine.leftEarly, mine.setYear, mine.otherSetYear, mine.findable, mine.siteId, mine.knownAs, mine.classOrCourse].join('|')
    : ''

  return (
    <div className="flex flex-col gap-4">
      <form key={`${round}|${saved}`} action={action} className="flex flex-col gap-5">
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
        <fieldset className="flex flex-col gap-3" aria-describedby="entry-known-hint">
          <legend className="field-label">How people there knew you</legend>
          <p id="entry-known-hint" className="field-hint">
            Both are optional. Only people who can find you here see them, in this school’s lists.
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
        </fieldset>
        <div className="flex flex-wrap items-center gap-3">
          <button type="submit" disabled={pending} className="btn btn-primary">
            {pending ? 'Saving…' : mine ? 'Save' : 'Add to my schools'}
          </button>
          <p ref={status} tabIndex={-1} role="status" className="text-sm text-muted empty:hidden">
            {!pending && state.saved === 'added' ? 'Added to your schools.' : !pending && state.saved === 'changed' ? 'Saved.' : ''}
          </p>
        </div>
        <p role="alert" className="text-sm text-danger empty:hidden">
          {state.error}
        </p>
      </form>
      {mine ? (
        <form action={removeSchool} className="flex flex-col gap-2 border-t border-[var(--line)] pt-4">
          <input type="hidden" name="slug" value={slug} />
          <p className="field-hint">Removing it takes it off your list only. The school stays for everyone else.</p>
          <div>
            <button type="submit" className="min-h-10 text-sm font-semibold text-danger hover:underline">
              Remove from my schools
            </button>
          </div>
        </form>
      ) : null}
    </div>
  )
}
