'use client'

import { useState } from 'react'
import { type PlaceLists, SCHOOL_LANDMARK_MAX, SCHOOL_TOWN_MAX } from '@/lib/schools'

/**
 * Where a school is (docs/adr/0050): Nigeria and a state, then its LGA and town; or
 * another country and a city. The LGA list follows the state chosen. Without scripts
 * it lists the LGAs of the state the page opened with (a search sent with a state
 * comes back with its LGAs); the LGA is optional, so the form still works.
 *
 * `required`: the Add a school form needs a state (in Nigeria) and a town; a search does not.
 */
export function PlaceFields({
  places,
  id,
  defaults = {},
  required = false,
  landmark = false,
}: {
  places: PlaceLists
  id: string
  defaults?: { country?: string; state?: string; lga?: string; town?: string; landmark?: string }
  required?: boolean
  landmark?: boolean
}) {
  const [country, setCountry] = useState(defaults.country || 'NG')
  const [state, setState] = useState(defaults.state ?? '')
  const [lga, setLga] = useState(defaults.lga ?? '')
  const inNigeria = country === 'NG'
  const chosen = places.states.find((s) => s.slug === state)

  return (
    <div className="school-place-fields">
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

      {inNigeria ? (
        <>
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
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${id}-lga`} className="field-label">
              LGA <span className="font-normal text-muted">(optional)</span>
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
        </>
      ) : null}

      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${id}-town`} className="field-label">
          {inNigeria ? 'Town or area' : 'City or town'}
          {required ? null : <span className="font-normal text-muted"> (optional)</span>}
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

      {landmark ? (
        <div className="flex flex-col gap-1.5 school-place-wide">
          <label htmlFor={`${id}-landmark`} className="field-label">
            Near <span className="font-normal text-muted">(optional)</span>
          </label>
          <input
            id={`${id}-landmark`}
            name="landmark"
            defaultValue={defaults.landmark}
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
      ) : null}
    </div>
  )
}
