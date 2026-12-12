'use client'

import { useActionState } from 'react'
import { type FormState, updateGamesOnProfile } from '@/app/actions'

/**
 * "Show my games on my profile" (docs/adr/0028): off for everyone until they tick it. In Settings and,
 * `small` beside the account's other buttons, on the Chess page. A plain form, so it also works before
 * JavaScript has loaded.
 */
export function GamesOnProfileForm({ shown, id, small = false }: { shown: boolean; id: string; small?: boolean }) {
  const [state, action, pending] = useActionState<FormState, FormData>(updateGamesOnProfile, {})
  return (
    <form action={action} className="flex flex-col gap-3">
      <label className="settings-check">
        <input type="checkbox" name="show" defaultChecked={shown} aria-describedby={`${id}-hint`} />
        <span>Show my games on my profile</span>
      </label>
      <p id={`${id}-hint`} className="field-hint">
        Your Lichess name, your ratings and the game you are playing. When this is off, other members see only a
        Challenge button on your profile. You always see your games on your own profile.
      </p>
      <div className="flex items-center gap-3">
        <button type="submit" disabled={pending} className={small ? 'btn btn-secondary btn-sm' : 'btn btn-primary'}>
          {pending ? 'Saving…' : 'Save'}
        </button>
        <p role="status" className="text-sm text-muted empty:hidden">
          {state.done && !pending ? 'Saved.' : ''}
        </p>
      </div>
      <p role="alert" className="text-sm text-danger empty:hidden">
        {state.error}
      </p>
    </form>
  )
}

/** Show them, on your own profile while your games are hidden from everyone else. */
export function ShowGamesButton() {
  const [state, action, pending] = useActionState<FormState, FormData>(updateGamesOnProfile, {})
  return (
    <form action={action} className="contents">
      <input type="hidden" name="show" value="on" />
      <button type="submit" disabled={pending} className="font-semibold text-accent-strong hover:underline">
        {pending ? 'Showing…' : 'Show them'}
      </button>
      <span role="alert" className="text-danger empty:hidden">
        {state.error}
      </span>
    </form>
  )
}
