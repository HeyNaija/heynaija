'use client'

import { type ReactNode, useActionState, useEffect, useRef, useState } from 'react'
import { type ChangeFormState, suggestChange } from '@/app/school-actions'
import {
  type DetailsValue,
  FIRST_SCHOOL_YEAR,
  KIND_LABELS,
  type Operating,
  type PlaceLists,
  placeText,
  SCHOOL_KINDS,
  SCHOOL_NAME_MAX,
  type SchoolPlace,
  spanText,
} from '@/lib/schools'
import { LandmarkField, PlaceFields } from './place-fields'

// Find your set, step 3 (docs/adr/0052): Suggest a change. Each form sends one
// change and lands on the History page; a refusal shows the API's words under the
// form, which keeps what was typed.

/** A name or short form, as the forms list them. */
export type NameChoice = { id: string; name: string; shortForm: boolean; fromYear: number | null; toYear: number | null }

type Values = Record<string, string>

/**
 * One form that sends one change (`what`, and `op`: add, change or remove). React
 * empties a form after its action, so after a refusal the fields are drawn again
 * from what was sent; the refusal sits outside the form so it keeps the focus.
 */
function SuggestForm({
  slug,
  what,
  op,
  labelledBy,
  button,
  children,
}: {
  slug: string
  what: 'name' | 'site' | 'details'
  op: 'add' | 'change' | 'remove'
  labelledBy: string
  button: string
  children: (sent: Values | undefined) => ReactNode
}) {
  const [state, action, pending] = useActionState<ChangeFormState, FormData>(suggestChange, {})
  const [round, setRound] = useState(0)
  const error = useRef<HTMLParagraphElement>(null)

  useEffect(() => {
    if (!state.error) return
    setRound((n) => n + 1)
    error.current?.focus()
  }, [state])

  return (
    <div className="flex flex-col gap-3">
      <form key={round} action={action} aria-labelledby={labelledBy} className="flex flex-col gap-4">
        <input type="hidden" name="slug" value={slug} />
        <input type="hidden" name="what" value={what} />
        <input type="hidden" name="op" value={op} />
        {children(state.error ? state.values : undefined)}
        <div>
          <button type="submit" disabled={pending} className="btn btn-primary">
            {pending ? 'Sending…' : button}
          </button>
        </div>
      </form>
      <p ref={error} tabIndex={-1} role="alert" className="text-sm text-danger empty:hidden">
        {state.error}
      </p>
    </div>
  )
}

/** A heading for one form, with a line under it. */
function FormHeading({ id, title, hint }: { id: string; title: string; hint?: string }) {
  return (
    <div>
      <h3 id={id} className="font-semibold">
        {title}
      </h3>
      {hint ? <p className="field-hint mt-0.5">{hint}</p> : null}
    </div>
  )
}

/** The years something was so: From and Until, both optional. */
function SpanFields({ id, thisYear, values, hint }: { id: string; thisYear: number; values: Values; hint: string }) {
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="field-label">
        Years <span className="font-normal text-muted">(optional)</span>
      </legend>
      <div className="school-years">
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${id}-from`} className="text-sm text-muted">
            From
          </label>
          <input
            id={`${id}-from`}
            name="fromYear"
            type="number"
            inputMode="numeric"
            min={FIRST_SCHOOL_YEAR}
            max={thisYear}
            defaultValue={values.fromYear}
            placeholder="1976"
            className="field field-sm"
            aria-describedby={`${id}-years-hint`}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${id}-until`} className="text-sm text-muted">
            Until
          </label>
          <input
            id={`${id}-until`}
            name="toYear"
            type="number"
            inputMode="numeric"
            min={FIRST_SCHOOL_YEAR}
            max={thisYear}
            defaultValue={values.toYear}
            placeholder="2003"
            className="field field-sm"
            aria-describedby={`${id}-years-hint`}
          />
        </div>
      </div>
      <p id={`${id}-years-hint`} className="field-hint">
        {hint}
      </p>
    </fieldset>
  )
}

/** A name, whether it is a short form, and its years (a short form has none). */
function NameFields({ id, thisYear, values }: { id: string; thisYear: number; values: Values }) {
  const [short, setShort] = useState(values.shortForm === 'on')
  return (
    <>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${id}-name`} className="field-label">
          Name
        </label>
        <input
          id={`${id}-name`}
          name="name"
          required
          minLength={short ? 2 : 3}
          maxLength={SCHOOL_NAME_MAX}
          autoComplete="off"
          defaultValue={values.name}
          placeholder="Seventh-day Adventist Secondary School"
          className="field field-sm"
        />
      </div>
      <label className="settings-check">
        <input type="checkbox" name="shortForm" checked={short} onChange={(e) => setShort(e.target.checked)} />
        <span>It is a short form, like SDA or FGC</span>
      </label>
      {short ? (
        <p className="field-hint">A short form has no years. It shows under “Also called”.</p>
      ) : (
        <SpanFields id={id} thisYear={thisYear} values={values} hint="The years the school had this name. Leave them empty if you are not sure." />
      )}
    </>
  )
}

const nameLabel = (n: NameChoice) => (n.shortForm ? `${n.name} (short form)` : [n.name, spanText(n.fromYear, n.toYear)].filter(Boolean).join(' · '))
const placeLabel = (p: SchoolPlace) => [placeText(p), spanText(p.fromYear, p.toYear)].filter(Boolean).join(' · ')
const yearValue = (year: number | null) => (year === null ? '' : String(year))

/** Which name or place a form is about. */
function TargetSelect({
  id,
  label,
  value,
  onChange,
  options,
}: {
  id: string
  label: string
  value: string
  onChange?: (value: string) => void
  options: { id: string; label: string }[]
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="field-label">
        {label}
      </label>
      <select
        id={id}
        name="targetId"
        required
        {...(onChange ? { value, onChange: (e: React.ChangeEvent<HTMLSelectElement>) => onChange(e.target.value) } : { defaultValue: value })}
        className="field field-sm"
      >
        {options.map((option) => (
          <option key={option.id} value={option.id}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  )
}

/** Change a name: choose which, and its fields fill with what it says now. */
function ChangeNameFields({ names, thisYear, sent }: { names: NameChoice[]; thisYear: number; sent: Values | undefined }) {
  const [targetId, setTargetId] = useState(sent?.targetId ?? names[0]?.id ?? '')
  const target = names.find((n) => n.id === targetId)
  const values: Values =
    sent && sent.targetId === targetId
      ? sent
      : {
          name: target?.name ?? '',
          shortForm: target?.shortForm ? 'on' : '',
          fromYear: yearValue(target?.fromYear ?? null),
          toYear: yearValue(target?.toYear ?? null),
        }
  return (
    <>
      <TargetSelect id="name-change-target" label="Which name" value={targetId} onChange={setTargetId} options={names.map((n) => ({ id: n.id, label: nameLabel(n) }))} />
      <NameFields key={targetId} id="name-change" thisYear={thisYear} values={values} />
    </>
  )
}

/** A place: where it is, a landmark, and its years. */
function SiteFields({ id, places, thisYear, values }: { id: string; places: PlaceLists; thisYear: number; values: Values }) {
  return (
    <>
      <PlaceFields
        places={places}
        id={id}
        defaults={{ country: values.country, state: values.state, lga: values.lga, town: values.town }}
      />
      <LandmarkField id={id} defaultValue={values.landmark} />
      <SpanFields id={id} thisYear={thisYear} values={values} hint="The years the school was here. Leave them empty if you are not sure." />
    </>
  )
}

/** Change a place: choose which, and its fields fill with what it says now. */
function ChangeSiteFields({ sites, places, thisYear, sent }: { sites: SchoolPlace[]; places: PlaceLists; thisYear: number; sent: Values | undefined }) {
  const [targetId, setTargetId] = useState(sent?.targetId ?? sites[0]?.id ?? '')
  const target = sites.find((s) => s.id === targetId)
  const values: Values =
    sent && sent.targetId === targetId
      ? sent
      : {
          country: target?.country ?? 'NG',
          state: target?.state ?? '',
          lga: target?.lga ?? '',
          town: target?.town ?? '',
          landmark: target?.landmark ?? '',
          fromYear: yearValue(target?.fromYear ?? null),
          toYear: yearValue(target?.toYear ?? null),
        }
  return (
    <>
      <TargetSelect id="site-change-target" label="Which place" value={targetId} onChange={setTargetId} options={sites.map((s) => ({ id: s.id, label: placeLabel(s) }))} />
      <SiteFields key={targetId} id="site-change" places={places} thisYear={thisYear} values={values} />
    </>
  )
}

/** The details: kind, the year it opened, and whether it is open, closed (and when) or not known. */
function DetailsFields({ thisYear, values }: { thisYear: number; values: Values }) {
  const [operating, setOperating] = useState<Operating>(values.operating === 'open' || values.operating === 'closed' ? values.operating : 'unknown')
  return (
    <>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="details-kind" className="field-label">
          Kind of school
        </label>
        <select id="details-kind" name="kind" defaultValue={values.kind} className="field field-sm">
          {SCHOOL_KINDS.map((k) => (
            <option key={k} value={k}>
              {KIND_LABELS[k]}
            </option>
          ))}
        </select>
      </div>
      <div className="flex max-w-48 flex-col gap-1.5">
        <label htmlFor="details-opened" className="field-label">
          Year it opened <span className="font-normal text-muted">(optional)</span>
        </label>
        <input
          id="details-opened"
          name="openedYear"
          type="number"
          inputMode="numeric"
          min={FIRST_SCHOOL_YEAR}
          max={thisYear}
          defaultValue={values.openedYear}
          placeholder="1976"
          className="field field-sm"
        />
      </div>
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
            <label htmlFor="details-closed" className="text-sm text-muted">
              Year it closed <span>(optional)</span>
            </label>
            <input
              id="details-closed"
              name="closedYear"
              type="number"
              inputMode="numeric"
              min={FIRST_SCHOOL_YEAR}
              max={thisYear}
              defaultValue={values.closedYear}
              className="field field-sm"
            />
          </div>
        ) : null}
      </fieldset>
    </>
  )
}

/**
 * Every form on Suggest a change: a name (change, add, remove), a place (change,
 * add, remove) and the details. `names` holds the full names and the short forms.
 */
export function SuggestChangeForms({
  slug,
  names,
  sites,
  details,
  places,
  thisYear,
}: {
  slug: string
  names: NameChoice[]
  sites: SchoolPlace[]
  details: DetailsValue
  places: PlaceLists
  thisYear: number
}) {
  const nameOptions = names.map((n) => ({ id: n.id, label: nameLabel(n) }))
  const siteOptions = sites.map((s) => ({ id: s.id, label: placeLabel(s) }))
  return (
    <>
      <section className="content-panel flex flex-col gap-5" aria-labelledby="names-heading">
        <h2 id="names-heading" className="section-title">
          Names
        </h2>
        {names.length ? (
          <SuggestForm slug={slug} what="name" op="change" labelledBy="name-change-heading" button="Change the name">
            {(sent) => (
              <>
                <FormHeading id="name-change-heading" title="Change a name" hint="Fix its words or its years." />
                <ChangeNameFields names={names} thisYear={thisYear} sent={sent} />
              </>
            )}
          </SuggestForm>
        ) : null}
        <div className="border-t border-[var(--line)] pt-5">
          <SuggestForm slug={slug} what="name" op="add" labelledBy="name-add-heading" button="Add the name">
            {(sent) => (
              <>
                <FormHeading id="name-add-heading" title="Add a name or short form" hint="An old name with its years, or what people also call it." />
                <NameFields id="name-add" thisYear={thisYear} values={sent ?? {}} />
              </>
            )}
          </SuggestForm>
        </div>
        {names.length ? (
          <div className="border-t border-[var(--line)] pt-5">
            <SuggestForm slug={slug} what="name" op="remove" labelledBy="name-remove-heading" button="Remove the name">
              {(sent) => (
                <>
                  <FormHeading id="name-remove-heading" title="Remove a name" hint="A school keeps at least one name that is not a short form." />
                  <TargetSelect id="name-remove-target" label="Which name" value={sent?.targetId ?? names[0]!.id} options={nameOptions} />
                </>
              )}
            </SuggestForm>
          </div>
        ) : null}
      </section>

      <section className="content-panel flex flex-col gap-5" aria-labelledby="places-heading">
        <h2 id="places-heading" className="section-title">
          Places
        </h2>
        {sites.length ? (
          <SuggestForm slug={slug} what="site" op="change" labelledBy="site-change-heading" button="Change the place">
            {(sent) => (
              <>
                <FormHeading id="site-change-heading" title="Change a place" hint="Fix where it is, a landmark, or the years it was there." />
                <ChangeSiteFields sites={sites} places={places} thisYear={thisYear} sent={sent} />
              </>
            )}
          </SuggestForm>
        ) : null}
        <div className="border-t border-[var(--line)] pt-5">
          <SuggestForm slug={slug} what="site" op="add" labelledBy="site-add-heading" button="Add the place">
            {(sent) => (
              <>
                <FormHeading id="site-add-heading" title="Add a place" hint="Another place it was, if it moved." />
                <SiteFields id="site-add" places={places} thisYear={thisYear} values={sent ?? {}} />
              </>
            )}
          </SuggestForm>
        </div>
        {sites.length ? (
          <div className="border-t border-[var(--line)] pt-5">
            <SuggestForm slug={slug} what="site" op="remove" labelledBy="site-remove-heading" button="Remove the place">
              {(sent) => (
                <>
                  <FormHeading
                    id="site-remove-heading"
                    title="Remove a place"
                    hint="A school keeps at least one place. A place members chose as theirs can be changed, but not removed."
                  />
                  <TargetSelect id="site-remove-target" label="Which place" value={sent?.targetId ?? sites[0]!.id} options={siteOptions} />
                </>
              )}
            </SuggestForm>
          </div>
        ) : null}
      </section>

      <section className="content-panel flex flex-col gap-5" aria-labelledby="details-heading">
        <h2 id="details-heading" className="section-title">
          Details
        </h2>
        <SuggestForm slug={slug} what="details" op="change" labelledBy="details-heading" button="Change the details">
          {(sent) => (
            <DetailsFields
              thisYear={thisYear}
              values={
                sent ?? {
                  kind: details.kind,
                  openedYear: yearValue(details.openedYear),
                  operating: details.operating,
                  closedYear: yearValue(details.closedYear),
                }
              }
            />
          )}
        </SuggestForm>
      </section>
    </>
  )
}
