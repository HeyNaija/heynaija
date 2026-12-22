import { DEFAULT_FINDABLE, FINDABLE_CHOICES, FIRST_SCHOOL_YEAR, type Findable, type SchoolKind } from '@/lib/schools'

/**
 * Your years at a school and who can find you there (docs/adr/0050), shared by the Add a
 * school form and a school's own pages. Two years and that choice are all most people
 * need, so what fewer need (leaving early, a set that is not the year you finished, a
 * second set: docs/adr/0051) is folded away under them. A school you have not added yet
 * starts on Anyone from this school, in view above the button (docs/adr/0055).
 */
export function YearsFields({
  id,
  kind,
  thisYear,
  defaults = {},
}: {
  id: string
  kind: SchoolKind | null
  thisYear: number
  defaults?: { startYear?: string; endYear?: string; leftEarly?: boolean; setYear?: string; otherSetYear?: string; findable?: Findable }
}) {
  const secondary = kind === 'secondary_school'
  return (
    <>
      <fieldset className="flex flex-col gap-2">
        <legend className="field-label">Your years</legend>
        <div className="school-years">
          <YearField id={`${id}-start`} name="startYear" label="Started" max={thisYear} defaultValue={defaults.startYear} placeholder="2003" />
          <YearField
            id={`${id}-end`}
            name="endYear"
            label="Finished"
            max={thisYear + 7}
            defaultValue={defaults.endYear}
            placeholder="2009"
            describedBy={`${id}-years-hint`}
          />
        </div>
        <p id={`${id}-years-hint`} className="field-hint">
          {secondary
            ? 'Your set is usually the year you finished: "2009 set". Add a secondary school once you have finished there.'
            : 'The year you finished, or the year you expect to finish.'}
        </p>
        <details className="school-more" open={Boolean(defaults.leftEarly || defaults.setYear || defaults.otherSetYear)}>
          <summary>Left early, repeated a class or in two sets?</summary>
          <div className="school-more-body">
            <label className="settings-check">
              <input type="checkbox" name="leftEarly" defaultChecked={defaults.leftEarly} />
              <span>I left before finishing</span>
            </label>
            <div className="flex flex-col gap-1.5">
              <label htmlFor={`${id}-set`} className="text-sm text-muted">
                Your set, if it isn’t the year you finished
              </label>
              <input
                id={`${id}-set`}
                name="setYear"
                type="number"
                inputMode="numeric"
                min={FIRST_SCHOOL_YEAR}
                max={thisYear + 7}
                defaultValue={defaults.setYear}
                placeholder="2009"
                className="field field-sm school-set-year"
                aria-describedby={`${id}-set-hint`}
              />
              <p id={`${id}-set-hint`} className="field-hint">
                If you left early or repeated a class, give the year your class finished. Leave it empty otherwise.
              </p>
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor={`${id}-other-set`} className="text-sm text-muted">
                Your other set
              </label>
              <input
                id={`${id}-other-set`}
                name="otherSetYear"
                type="number"
                inputMode="numeric"
                min={FIRST_SCHOOL_YEAR}
                max={thisYear + 7}
                defaultValue={defaults.otherSetYear}
                placeholder="2010"
                className="field field-sm school-set-year"
                aria-describedby={`${id}-other-set-hint`}
              />
              <p id={`${id}-other-set-hint`} className="field-hint">
                If you repeated a class or spent an extra year, you can be in two sets here. Give the year the other set finished. Your two
                sets can be at most 2 years apart.
              </p>
            </div>
          </div>
        </details>
      </fieldset>

      <fieldset className="flex flex-col gap-2">
        <legend className="field-label">Who can find you here</legend>
        <div className="flex flex-col gap-1">
          {FINDABLE_CHOICES.map((choice) => (
            <label key={choice.value} className="school-choice">
              <input
                type="radio"
                name="findable"
                value={choice.value}
                defaultChecked={(defaults.findable ?? DEFAULT_FINDABLE) === choice.value}
                className="size-4 accent-[var(--accent)]"
              />
              <span>
                <span className="block text-[15px]">{choice.label}</span>
                <span className="block text-sm text-muted">{choice.hint}</span>
              </span>
            </label>
          ))}
        </div>
        <p className="field-hint">Only members aged 18 and over can add schools or be found. You can change this at any time.</p>
      </fieldset>
    </>
  )
}

function YearField({
  id,
  name,
  label,
  max,
  defaultValue,
  placeholder,
  describedBy,
}: {
  id: string
  name: string
  label: string
  max: number
  defaultValue?: string
  placeholder: string
  describedBy?: string
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm text-muted">
        {label}
      </label>
      <input
        id={id}
        name={name}
        type="number"
        inputMode="numeric"
        required
        min={FIRST_SCHOOL_YEAR}
        max={max}
        defaultValue={defaultValue}
        placeholder={placeholder}
        className="field field-sm"
        aria-describedby={describedBy}
      />
    </div>
  )
}
