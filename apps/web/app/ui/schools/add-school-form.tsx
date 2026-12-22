'use client'

import Link from 'next/link'
import { useActionState, useEffect, useRef, useState } from 'react'
import { addSchool, type AddSchoolState } from '@/app/school-actions'
import {
  DEFAULT_FINDABLE,
  FINDABLE,
  type Findable,
  KIND_LABELS,
  type PlaceLists,
  SCHOOL_KINDS,
  SCHOOL_NAME_MAX,
  type SchoolKind,
  type SchoolResult,
  typedHref,
} from '@/lib/schools'
import { LandmarkField, PlaceFields } from './place-fields'
import { SchoolResultItem } from './school-result-item'
import { YearsFields } from './years-fields'

/**
 * Adds a school that is not on the list yet (docs/adr/0050), with your years at it.
 * When the API finds schools it may be, they are offered first: "Is it one of
 * these?" Open one to add it with your years, or say yours is a different school,
 * which sends the same form again. Works without scripts too: every field is plain.
 */
export function AddSchoolForm({
  places,
  thisYear,
  defaults,
}: {
  places: PlaceLists
  thisYear: number
  defaults: Record<string, string>
}) {
  const [state, action, pending] = useActionState<AddSchoolState, FormData>(addSchool, {})
  const [editing, setEditing] = useState(false)
  const [round, setRound] = useState(0)
  const values = state.values ?? defaults
  const [kind, setKind] = useState<SchoolKind>(asKind(values.kind))
  const [operating, setOperating] = useState(values.operating ?? 'unknown')
  const heading = useRef<HTMLHeadingElement>(null)
  const error = useRef<HTMLParagraphElement>(null)

  // Each answer fills the form in again as it was sent (React empties a form after its action).
  useEffect(() => {
    // Nothing sent yet: the form stays as the page drew it.
    if (!state.values) return
    setEditing(false)
    setRound((n) => n + 1)
    setKind(asKind(state.values.kind))
    setOperating(state.values.operating ?? 'unknown')
    if (state.matches) heading.current?.focus()
    else if (state.error) error.current?.focus()
  }, [state])

  if (state.matches && !editing) {
    return <PossibleMatches matches={state.matches} values={values} action={action} pending={pending} onBack={() => setEditing(true)} heading={heading} />
  }

  return (
    <form key={round} action={action} className="content-panel flex flex-col gap-5">
      <div className="flex flex-col gap-1.5">
        <label htmlFor="school-kind" className="field-label">
          Kind of school
        </label>
        <select
          id="school-kind"
          name="kind"
          value={kind}
          onChange={(e) => setKind(asKind(e.target.value))}
          className="field field-sm"
        >
          {SCHOOL_KINDS.map((k) => (
            <option key={k} value={k}>
              {KIND_LABELS[k]}
            </option>
          ))}
        </select>
      </div>

      <div className="flex flex-col gap-1.5">
        <label htmlFor="school-name" className="field-label">
          Name
        </label>
        <input
          id="school-name"
          name="name"
          required
          minLength={3}
          maxLength={SCHOOL_NAME_MAX}
          autoComplete="off"
          defaultValue={values.name}
          placeholder="Seventh-day Adventist Secondary School"
          className="field field-sm"
          aria-describedby="school-name-hint"
        />
        <p id="school-name-hint" className="field-hint">
          Its full name, as it was when you were there. Short forms like SDA, GSS or FGC are fine.
        </p>
      </div>

      <fieldset className="flex flex-col gap-3">
        <legend className="field-label">Where it is</legend>
        <p className="field-hint">Where it was in your years. If it moved, give the place you went to.</p>
        <PlaceFields
          places={places}
          id="school"
          defaults={{ country: values.country, state: values.state, lga: values.lga, town: values.town }}
        />
      </fieldset>

      <YearsFields
        id="school-entry"
        kind={kind}
        thisYear={thisYear}
        defaults={{
          startYear: values.startYear,
          endYear: values.endYear,
          leftEarly: values.leftEarly === 'on',
          setYear: values.setYear,
          otherSetYear: values.otherSetYear,
          findable: asFindable(values.findable),
        }}
      />

      {/* Helpful to others, needed by nobody: folded away, so the form is only what adding takes (docs/adr/0055). */}
      <details className="school-more" open={Boolean(values.otherNames || values.landmark || (values.operating && values.operating !== 'unknown'))}>
        <summary>More about the school (optional)</summary>
        <div className="school-more-body">
          <div className="flex flex-col gap-1.5">
            <label htmlFor="school-other-names" className="field-label">
              Other names
            </label>
            <input
              id="school-other-names"
              name="otherNames"
              maxLength={400}
              autoComplete="off"
              defaultValue={values.otherNames}
              placeholder="SDA Eleyi, Adventist High School"
              className="field field-sm"
              aria-describedby="school-other-names-hint"
            />
            <p id="school-other-names-hint" className="field-hint">
              What people also call it, or its old names, separated by commas. Up to 3.
            </p>
          </div>
          <LandmarkField id="school" defaultValue={values.landmark} />
          <fieldset className="flex flex-col gap-2">
            <legend className="field-label">Is it still open?</legend>
            <div className="flex flex-col gap-1">
              {(
                [
                  ['open', 'Yes, it is still open'],
                  ['closed', 'No, it has closed'],
                  ['unknown', 'I am not sure'],
                ] as const
              ).map(([value, label]) => (
                <label key={value} className="school-choice">
                  <input
                    type="radio"
                    name="operating"
                    value={value}
                    checked={operating === value}
                    onChange={() => setOperating(value)}
                    className="size-4 accent-[var(--accent)]"
                  />
                  <span className="text-[15px]">{label}</span>
                </label>
              ))}
            </div>
            {operating === 'closed' ? (
              <div className="flex max-w-48 flex-col gap-1.5">
                <label htmlFor="school-closed-year" className="text-sm text-muted">
                  Year it closed <span>(optional)</span>
                </label>
                <input
                  id="school-closed-year"
                  name="closedYear"
                  type="number"
                  inputMode="numeric"
                  min={1900}
                  max={thisYear}
                  defaultValue={values.closedYear}
                  className="field field-sm"
                />
              </div>
            ) : null}
          </fieldset>
        </div>
      </details>

      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" disabled={pending} className="btn btn-primary">
          {pending ? 'Adding…' : 'Add this school'}
        </button>
        <Link href="/schools" className="btn btn-ghost">
          Cancel
        </Link>
      </div>
      <p ref={error} tabIndex={-1} role="alert" className="text-sm text-danger empty:hidden">
        {state.error}
      </p>
    </form>
  )
}

const asFindable = (value: string | undefined): Findable =>
  (FINDABLE as readonly string[]).includes(value ?? '') ? (value as Findable) : DEFAULT_FINDABLE

const asKind = (value: string | undefined): SchoolKind =>
  (SCHOOL_KINDS as readonly string[]).includes(value ?? '') ? (value as SchoolKind) : 'secondary_school'

/** "Is it one of these?": the schools the one being added may be, before it is added. */
function PossibleMatches({
  matches,
  values,
  action,
  pending,
  onBack,
  heading,
}: {
  matches: SchoolResult[]
  values: Record<string, string>
  action: (form: FormData) => void
  pending: boolean
  onBack: () => void
  heading: React.RefObject<HTMLHeadingElement | null>
}) {
  return (
    <section className="content-panel flex flex-col gap-4" aria-labelledby="school-matches">
      <div>
        <h2 id="school-matches" ref={heading} tabIndex={-1} className="section-title">
          Is it one of these?
        </h2>
        <p className="field-hint mt-1">
          {matches.length === 1 ? 'This school is already here' : 'These schools are already here'}, with a name and place
          like yours. If one of them is yours, open it and add it there, so your set finds you in one place. Your years are filled in for you.
        </p>
      </div>
      <ul className="school-results" aria-label="Schools that may be yours">
        {matches.map((school) => (
          <SchoolResultItem key={school.slug} school={school} year={null} href={typedHref(school.slug, values)} />
        ))}
      </ul>
      <form action={action} className="flex flex-wrap items-center gap-3 border-t border-[var(--line)] pt-4">
        {Object.entries(values).map(([name, value]) => (
          <input key={name} type="hidden" name={name} value={value} />
        ))}
        <input type="hidden" name="confirmNew" value="on" />
        <button type="submit" disabled={pending} className="btn btn-secondary">
          {pending ? 'Adding…' : 'No, mine is a different school'}
        </button>
        <button type="button" onClick={onBack} className="btn btn-ghost">
          Change what I wrote
        </button>
      </form>
    </section>
  )
}
