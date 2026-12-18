'use client'

import { useActionState, useEffect, useState } from 'react'
import { type FeaturedState, setFeaturedCommunities } from '@/app/actions'
import { FEATURED_MAX, FEATURED_PLACES } from '@/lib/featured-communities'

type Choice = { slug: string; name: string; featured: boolean }

/**
 * Which communities are featured, for site moderators: up to five, in order.
 * They come first when a new member chooses communities, first beside the feed
 * and first on the communities page. A plain form: it works without scripts.
 */
export function FeaturedCommunitiesForm({ communities }: { communities: Choice[] }) {
  const [state, action, pending] = useActionState<FeaturedState, FormData>(setFeaturedCommunities, {})
  // The API lists the featured ones first, in their order.
  const [places, setPlaces] = useState(() =>
    Array.from({ length: FEATURED_MAX }, (_, i) => communities.filter((c) => c.featured)[i]?.slug ?? ''),
  )
  const [note, setNote] = useState('')
  // Saved: the note was logged with this change, so it is not sent again with the next.
  useEffect(() => {
    if (state.saved) setNote('')
  }, [state])
  const byName = [...communities].sort((a, b) => a.name.localeCompare(b.name))

  return (
    <form action={action} className="flex flex-col gap-4">
      <ol className="flex flex-col gap-2">
        {places.map((slug, i) => (
          <li key={FEATURED_PLACES[i]} className="flex items-center gap-3">
            <label htmlFor={`featured-${i}`} className="field-label w-16 shrink-0">
              {FEATURED_PLACES[i]}
            </label>
            <select
              id={`featured-${i}`}
              name="featured"
              value={slug}
              onChange={(e) => setPlaces((now) => now.map((s, j) => (j === i ? e.target.value : s)))}
              className="field field-sm min-w-0 flex-1"
            >
              <option value="">None</option>
              {byName.map((c) => (
                <option key={c.slug} value={c.slug}>
                  {c.name}
                </option>
              ))}
            </select>
          </li>
        ))}
      </ol>

      <div className="flex flex-col gap-1.5">
        <label htmlFor="featured-note" className="field-label">
          Why <span className="font-normal text-muted">(kept in the decision log)</span>
        </label>
        <input id="featured-note" name="note" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} className="field field-sm" />
      </div>

      <button type="submit" disabled={pending} className="btn btn-primary btn-sm self-start">
        {pending ? 'Saving…' : 'Save featured communities'}
      </button>

      <p role="status" className="text-sm empty:hidden">
        {state.saved ? (state.count ? `Saved. ${state.count === 1 ? 'One community is' : `${state.count} communities are`} featured.` : 'Saved. No community is featured.') : null}
      </p>
      <p role="alert" className="text-sm text-danger empty:hidden">
        {state.error}
      </p>
    </form>
  )
}
