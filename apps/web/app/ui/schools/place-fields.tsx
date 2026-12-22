'use client'

import { useState } from 'react'
import { FIRST_SCHOOL_YEAR, type PlaceLists, SCHOOL_LANDMARK_MAX, SCHOOL_NAME_MAX, SCHOOL_TOWN_MAX, type SchoolSearch } from '@/lib/schools'

type Place = { country?: string; state?: string; lga?: string; town?: string }

/**
 * Where a school is on the Add a school form (docs/adr/0050): Nigeria and a state, then
 * its LGA and town; or another country and a city. The LGA list follows the state chosen.
 * Without scripts it lists the LGAs of the state the page opened with; the LGA is
 * optional, so the form still works.
 */
export function PlaceFields({ places, id, defaults = {} }: { places: PlaceLists; id: string; defaults?: Place }) {
  const fields = usePlaceFields({ places, id, defaults, required: true })
  return (
    <div className="school-place-fields">
      {fields.country}
      {fields.state}
      {fields.lga}
      {fields.town}
    </div>
  )
}

/** A landmark near a school, for telling it apart from one with the same name. */
export function LandmarkField({ id, defaultValue }: { id: string; defaultValue?: string }) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={`${id}-landmark`} className="field-label">
        Near <span className="font-normal text-muted">(optional)</span>
      </label>
      <input
        id={`${id}-landmark`}
        name="landmark"
        defaultValue={defaultValue}
        maxLength={SCHOOL_LANDMARK_MAX}
        autoComplete="off"
        placeholder="Opposite the old market"
        className="field field-sm"
        aria-describedby={`${id}-landmark-hint`}
      />
      <p id={`${id}-landmark-hint`} className="field-hint">
        A landmark that helps others tell it apart from a school with the same name. Never a house address.
      </p>
    </div>
  )
}

/**
 * The search's fields (docs/adr/0055): the school's name and its state, which find most
 * schools, then the rest folded away. Open when the search used one of them, so nothing
 * that narrowed it is hidden.
 */
export function SchoolSearchFields({ places, search, maxYear }: { places: PlaceLists; search: SchoolSearch | null; maxYear: number }) {
  const abroad = search !== null && search.country !== 'NG'
  const fields = usePlaceFields({ places, id: 'find', defaults: search ?? {}, required: false })
  return (
    <>
      <div className="school-place-fields">
        <div className="flex flex-col gap-1.5">
          <label htmlFor="find-name" className="field-label">
            Name of the school
          </label>
          <input
            id="find-name"
            name="q"
            type="search"
            enterKeyHint="search"
            maxLength={SCHOOL_NAME_MAX}
            autoComplete="off"
            defaultValue={search?.q}
            placeholder="FGC Enugu"
            className="field field-sm"
          />
        </div>
        {fields.state}
      </div>
      <details className="school-more" open={abroad || Boolean(search?.lga || search?.town || search?.year)}>
        <summary>Search by town, year or another country</summary>
        <div className="school-more-body">
          <div className="school-place-fields">
            {fields.country}
            {fields.lga}
            {fields.town}
            <div className="flex flex-col gap-1.5">
              <label htmlFor="find-year" className="field-label">
                A year you were there
              </label>
              <input
                id="find-year"
                name="year"
                type="number"
                inputMode="numeric"
                min={FIRST_SCHOOL_YEAR}
                max={maxYear}
                defaultValue={search?.year}
                placeholder="2009"
                className="field field-sm"
              />
            </div>
          </div>
        </div>
      </details>
    </>
  )
}

/** Country, state, LGA and town, which follow each other, each drawn where its form wants it. The state and LGA are Nigeria's only. */
function usePlaceFields({ places, id, defaults, required }: { places: PlaceLists; id: string; defaults: Place; required: boolean }) {
  const [country, setCountry] = useState(defaults.country || 'NG')
  const [state, setState] = useState(defaults.state ?? '')
  const [lga, setLga] = useState(defaults.lga ?? '')
  const inNigeria = country === 'NG'
  const chosen = places.states.find((s) => s.slug === state)

  return {
    country: (
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${id}-country`} className="field-label">
          Country
        </label>
        <select
          id={`${id}-country`}
          name="country"
          value={country}
          onChange={(e) => {
            setCountry(e.target.value)
            setState('')
            setLga('')
          }}
          className="field field-sm"
        >
          <option value="NG">Nigeria</option>
          <optgroup label="Outside Nigeria">
            {places.countries.map((c) => (
              <option key={c.code} value={c.code}>
                {c.name}
              </option>
            ))}
          </optgroup>
        </select>
      </div>
    ),
    state: inNigeria ? (
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${id}-state`} className="field-label">
              State
            </label>
            <select
              id={`${id}-state`}
              name="state"
              value={state}
              required={required}
              onChange={(e) => {
                setState(e.target.value)
                setLga('')
              }}
              className="field field-sm"
            >
              <option value="">{required ? 'Choose a state' : 'Any state'}</option>
              {places.states.map((s) => (
                <option key={s.slug} value={s.slug}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>
    ) : null,
    lga: inNigeria ? (
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${id}-lga`} className="field-label">
              LGA {required ? <span className="font-normal text-muted">(optional)</span> : null}
            </label>
            <select id={`${id}-lga`} name="lga" value={lga} onChange={(e) => setLga(e.target.value)} className="field field-sm">
              <option value="">{chosen ? 'Any LGA' : 'Choose a state first'}</option>
              {chosen
                ? chosen.lgas.map((l) => (
                    <option key={l.slug} value={l.slug}>
                      {l.name}
                    </option>
                  ))
                : null}
            </select>
          </div>
    ) : null,
    town: (
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${id}-town`} className="field-label">
          {inNigeria ? 'Town or area' : 'City or town'}
        </label>
        <input
          id={`${id}-town`}
          name="town"
          defaultValue={defaults.town}
          required={required}
          minLength={required ? 2 : undefined}
          maxLength={SCHOOL_TOWN_MAX}
          autoComplete="off"
          placeholder={inNigeria ? 'Eleyi' : 'Accra'}
          className="field field-sm"
        />
      </div>
    ),
  }
}
