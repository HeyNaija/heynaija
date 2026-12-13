'use client'

import Link from 'next/link'
import { useActionState, useEffect, useState } from 'react'
import { createCommunity, type NewCommunityState } from '@/app/actions'
import {
  COMMUNITY_ADDRESS_MAX,
  COMMUNITY_DESCRIPTION_MAX,
  COMMUNITY_NAME_MAX,
  COMMUNITY_RULES_MAX,
  communityAddress,
} from '@/lib/new-community'

/**
 * Makes a community, for site moderators: a department's group, a club, a city.
 * The address follows the name until it is typed over. Without scripts the form
 * still works: an empty address is made from the name when it is sent.
 */
export function NewCommunityForm() {
  const [state, action, pending] = useActionState<NewCommunityState, FormData>(createCommunity, {})
  const [name, setName] = useState('')
  const [address, setAddress] = useState('')
  const [description, setDescription] = useState('')
  const [rules, setRules] = useState('')
  const [moderator, setModerator] = useState('')
  const [note, setNote] = useState('')
  const suggested = communityAddress(name)

  // Made: empty the form for the next one. After a refusal everything stays as typed.
  useEffect(() => {
    if (!state.created) return
    for (const clear of [setName, setAddress, setDescription, setRules, setModerator, setNote]) clear('')
  }, [state])

  return (
    <form action={action} className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <label htmlFor="new-community-name" className="field-label">
          Name
        </label>
        <input
          id="new-community-name"
          name="name"
          required
          minLength={3}
          maxLength={COMMUNITY_NAME_MAX}
          autoComplete="off"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="UNN Physics Anime Club"
          className="field field-sm"
          aria-describedby="new-community-name-hint"
        />
        <p id="new-community-name-hint" className="field-hint">
          Say whose group it is, so nobody takes it for an official page.
        </p>
      </div>

      <div className="flex flex-col gap-1.5">
        <label htmlFor="new-community-address" className="field-label">
          Address
        </label>
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="shrink-0 text-sm text-muted" aria-hidden="true">
            heynaija.ng/c/
          </span>
          <input
            id="new-community-address"
            name="slug"
            maxLength={COMMUNITY_ADDRESS_MAX}
            pattern="[a-z0-9]+(-[a-z0-9]+)*"
            autoCapitalize="none"
            autoCorrect="off"
            autoComplete="off"
            spellCheck={false}
            value={address}
            onChange={(e) => setAddress(e.target.value.toLowerCase())}
            placeholder={suggested || 'unn-physics-anime-club'}
            className="field field-sm min-w-0 flex-1"
            aria-describedby="new-community-address-hint"
          />
        </div>
        <p id="new-community-address-hint" className="field-hint">
          It can’t be changed later. Leave it empty to use the one made from the name. Use small letters, numbers and
          hyphens.
        </p>
      </div>

      <div className="flex flex-col gap-1.5">
        <label htmlFor="new-community-description" className="field-label">
          Description
        </label>
        <textarea
          id="new-community-description"
          name="description"
          required
          minLength={10}
          maxLength={COMMUNITY_DESCRIPTION_MAX}
          rows={2}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          className="field field-sm"
          aria-describedby="new-community-description-hint"
        />
        <p id="new-community-description-hint" className="field-hint">
          One or two sentences. It shows under the name in lists and on the community’s page.
        </p>
      </div>

      <div className="flex flex-col gap-1.5">
        <label htmlFor="new-community-rules" className="field-label">
          Rules <span className="font-normal text-muted">(optional)</span>
        </label>
        <textarea
          id="new-community-rules"
          name="rules"
          maxLength={COMMUNITY_RULES_MAX}
          rows={4}
          value={rules}
          onChange={(e) => setRules(e.target.value)}
          className="field field-sm"
          aria-describedby="new-community-rules-hint"
        />
        <p id="new-community-rules-hint" className="field-hint">
          One rule a line. Leave it empty to use the standard rules that the first communities started with.
        </p>
      </div>

      <div className="flex flex-col gap-1.5">
        <label htmlFor="new-community-moderator" className="field-label">
          First moderator <span className="font-normal text-muted">(optional)</span>
        </label>
        <input
          id="new-community-moderator"
          name="moderator"
          placeholder="@handle"
          autoCapitalize="none"
          autoCorrect="off"
          autoComplete="off"
          spellCheck={false}
          value={moderator}
          onChange={(e) => setModerator(e.target.value)}
          className="field field-sm"
          aria-describedby="new-community-moderator-hint"
        />
        <p id="new-community-moderator-hint" className="field-hint">
          They are told straight away. You can add more moderators in the list below.
        </p>
      </div>

      <div className="flex flex-col gap-1.5">
        <label htmlFor="new-community-note" className="field-label">
          Why <span className="font-normal text-muted">(kept in the decision log)</span>
        </label>
        <input
          id="new-community-note"
          name="note"
          maxLength={500}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          className="field field-sm"
        />
      </div>

      <button type="submit" disabled={pending} className="btn btn-primary btn-sm self-start">
        {pending ? 'Creating…' : 'Create community'}
      </button>

      <p role="status" className="text-sm empty:hidden">
        {state.created ? (
          <>
            {state.created.name} is ready.{' '}
            <Link href={`/c/${state.created.slug}`} className="font-semibold text-accent-strong hover:underline">
              Open it
            </Link>
          </>
        ) : null}
      </p>
      <p role="alert" className="text-sm text-danger empty:hidden">
        {state.error}
      </p>
    </form>
  )
}
