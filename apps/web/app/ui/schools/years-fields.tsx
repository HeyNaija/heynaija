import { FINDABLE_CHOICES, FIRST_SCHOOL_YEAR, type Findable, type SchoolKind } from '@/lib/schools'

/**
 * Your years at a school, your set if it is not the year you finished and a second
 * set if you were in two (docs/adr/0051), and who can find you there (docs/adr/0050). Shared by the Add a school form and a
 * school's own page. "Only me" is chosen until you choose otherwise: every school you
 * add is private to you at first.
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
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${id}-start`} className="text-sm text-muted">
              Started
            </label>
            <input
              id={`${id}-start`}
              name="startYear"
              type="number"
              inputMode="numeric"
              required
              min={FIRST_SCHOOL_YEAR}
              max={thisYear}
              defaultValue={defaults.startYear}
              placeholder="2003"
              className="field field-sm"
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${id}-end`} className="text-sm text-muted">
              Finished
            </label>
            <input
              id={`${id}-end`}
              name="endYear"
              type="number"
              inputMode="numeric"
              required
              min={FIRST_SCHOOL_YEAR}
              max={thisYear + 7}
              defaultValue={defaults.endYear}
              placeholder="2009"
              className="field field-sm"
              aria-describedby={`${id}-years-hint`}
            />
          </div>
        </div>
        <p id={`${id}-years-hint`} className="field-hint">
          {secondary
            ? 'Your set is usually the year you finished: "2009 set". Add a secondary school once you have finished there.'
            : 'The year you finished, or the year you expect to finish.'}
        </p>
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
        <details open={Boolean(defaults.otherSetYear)}>
          <summary className="text-sm font-semibold text-accent-strong">Were you in two sets?</summary>
          <div className="mt-2 flex flex-col gap-1.5">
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
                defaultChecked={(defaults.findable ?? 'only_me') === choice.value}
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
