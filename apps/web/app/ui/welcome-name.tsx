'use client'

import Link from 'next/link'
import { useState } from 'react'
import { saveWelcomeName } from '@/app/actions'
import { Avatar } from './avatar'
import { SubmitButton } from './submit-button'

const NAME_MAX = 50
const segmenter = new Intl.Segmenter()
const graphemes = (text: string) => [...segmenter.segment(text)].length

/**
 * The welcome flow's name field, with how the newcomer will look at the top of
 * their posts as they type. A plain form, so it also works before JavaScript has
 * loaded; Continue saves the name (an unchanged one saves nothing) and goes on.
 */
export function WelcomeName({
  handle,
  avatar,
  displayName,
  next,
}: {
  handle: string
  avatar: string | null
  displayName: string | null
  /** Where "Skip this step" leads, without saving the name. */
  next: string
}) {
  // Controlled, so the preview follows what is typed, and what was typed survives
  // the page refreshing when a photo is saved.
  const [name, setName] = useState(displayName ?? '')
  const shown = name.trim()
  const tooLong = graphemes(shown) > NAME_MAX

  return (
    <form action={saveWelcomeName} className="flex flex-col gap-4">
      <label className="flex flex-col gap-1.5">
        <span className="section-title">Your name</span>
        <input
          name="displayName"
          value={name}
          onChange={(e) => setName(e.target.value)}
          // The browser counts code units, and a flag emoji is four of them; the server counts characters.
          maxLength={NAME_MAX * 4}
          autoComplete="name"
          placeholder="How your name is shown"
          aria-describedby="welcome-name-hint"
          className="field"
        />
        <span id="welcome-name-hint" className={`field-hint${tooLong ? ' text-danger' : ''}`}>
          {tooLong ? 'Keep your name to 50 characters.' : 'Shown next to your handle. Leave it empty to use just your handle.'}
        </span>
      </label>

      <div className="flex flex-col gap-2">
        <p className="field-label" id="welcome-preview-label">How your posts will look</p>
        <div className="welcome-preview" aria-labelledby="welcome-preview-label" role="group">
          {/* Decorative, as on a post: the name or handle is printed beside it. */}
          <span aria-hidden="true" className="shrink-0">
            <Avatar handle={handle} src={avatar} size={42} />
          </span>
          <span className="min-w-0">
            <strong className="block truncate">{shown || `@${handle}`}</strong>
            {shown ? <span className="block truncate text-muted">@{handle}</span> : null}
          </span>
        </div>
      </div>

      <div className="welcome-actions">
        {tooLong ? (
          <button type="submit" className="btn btn-primary" disabled>Continue</button>
        ) : (
          <SubmitButton className="btn btn-primary">Continue</SubmitButton>
        )}
        <Link href={next} className="btn btn-ghost">Skip this step</Link>
      </div>
    </form>
  )
}
