'use client'

import { type ReactNode, useActionState, useEffect, useRef } from 'react'
import { actOnChange, type ChangeFormState, lockSchool, notMySchool, suggestMerge } from '@/app/school-actions'
import { SubmitButton } from '../submit-button'

// Find your set, step 3 (docs/adr/0052): the buttons on a school's changes. Each is
// a plain form, so it works before the page's scripts load; a refusal comes back as
// the API's words, under the buttons, and takes the focus.

/** A note the page shows after an action (from the address), focused when it appears so it is read out. */
export function FocusedStatus({ children, className }: { children: ReactNode; className?: string }) {
  const ref = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    ref.current?.focus()
  }, [])
  return (
    <p ref={ref} tabIndex={-1} role="status" className={className}>
      {children}
    </p>
  )
}

/** The API's words after a refusal, focused when they change. */
function Refusal({ state }: { state: ChangeFormState }) {
  const ref = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    if (state.error) ref.current?.focus()
  }, [state])
  return (
    <p ref={ref} tabIndex={-1} role="alert" className="text-sm text-danger empty:hidden">
      {state.error}
    </p>
  )
}

/**
 * Yes and No while it waits (your answer pressed, and changeable), Withdraw for the
 * member who suggested it, Undo for a live change, and for site moderators Undo now
 * with a note for the record. `back` is the page to land on.
 */
export function ChangeActions({
  id,
  slug,
  back,
  cursor,
  canAnswer,
  yourAnswer,
  canWithdraw,
  canUndo,
  canUndoNow,
}: {
  id: string
  slug: string
  back: string
  cursor: string | null
  canAnswer: boolean
  yourAnswer: boolean | null
  canWithdraw: boolean
  canUndo: boolean
  canUndoNow: boolean
}) {
  const [state, action] = useActionState<ChangeFormState, FormData>(actOnChange, {})
  if (!canAnswer && !canWithdraw && !canUndo && !canUndoNow) return null
  return (
    <form action={action} className="flex flex-col gap-3">
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="back" value={back} />
      {cursor ? <input type="hidden" name="cursor" value={cursor} /> : null}
      {canUndoNow ? (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`undo-note-${id}`} className="field-label">
            Note for the record <span className="font-normal text-muted">(optional)</span>
          </label>
          <input id={`undo-note-${id}`} name="note" maxLength={500} autoComplete="off" className="field field-sm" />
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {canAnswer ? (
          <div role="group" aria-label="Your answer" className="flex gap-2">
            <SubmitButton name="act" value="yes" pressed={yourAnswer === true} className={`btn btn-sm ${yourAnswer === true ? 'btn-primary' : 'btn-secondary'}`}>
              Yes
            </SubmitButton>
            <SubmitButton name="act" value="no" pressed={yourAnswer === false} className={`btn btn-sm ${yourAnswer === false ? 'btn-primary' : 'btn-secondary'}`}>
              No
            </SubmitButton>
          </div>
        ) : null}
        {canWithdraw ? (
          <SubmitButton name="act" value="withdraw" className="btn btn-sm btn-secondary">
            Withdraw
          </SubmitButton>
        ) : null}
        {canUndo ? (
          <SubmitButton name="act" value="undo" className="btn btn-sm btn-secondary">
            Undo
          </SubmitButton>
        ) : null}
        {canUndoNow ? (
          <SubmitButton
            name="act"
            value="undo-now"
            className="btn btn-sm btn-danger"
            confirmTitle="Undo this change now?"
            confirmMessage="It is undone at once, with no answers, and written to the moderation log."
            confirmLabel="Undo now"
          >
            Undo now
          </SubmitButton>
        ) : null}
      </div>
      <Refusal state={state} />
    </form>
  )
}

/** Site moderators: Lock or Unlock a school's details, with a note for the record. */
export function LockForm({ slug, locked }: { slug: string; locked: boolean }) {
  const [state, action] = useActionState<ChangeFormState, FormData>(lockSchool, {})
  return (
    <form action={action} className="flex flex-col gap-3">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="act" value={locked ? 'unlock' : 'lock'} />
      <div className="flex flex-col gap-1.5">
        <label htmlFor="lock-note" className="field-label">
          Note for the record <span className="font-normal text-muted">(optional)</span>
        </label>
        <input id="lock-note" name="note" maxLength={500} autoComplete="off" className="field field-sm" />
      </div>
      <div>
        {locked ? (
          <SubmitButton className="btn btn-secondary">Unlock</SubmitButton>
        ) : (
          <SubmitButton
            className="btn btn-danger"
            confirmTitle="Lock this school’s details?"
            confirmMessage="Nobody can suggest changes or merges until it is unlocked. Changes that are waiting lapse."
            confirmLabel="Lock"
          >
            Lock
          </SubmitButton>
        )}
      </div>
      <Refusal state={state} />
    </form>
  )
}

/** "This isn't my school": back to the school the member added, alone. */
export function NotMySchoolForm({ slug, fromName }: { slug: string; fromName: string }) {
  const [state, action] = useActionState<ChangeFormState, FormData>(notMySchool, {})
  return (
    <form action={action} className="flex flex-col gap-2">
      <input type="hidden" name="slug" value={slug} />
      <div>
        <SubmitButton
          className="btn btn-secondary"
          confirmTitle={`Go back to “${fromName}”?`}
          confirmMessage="It comes back to the list with its own names and places, and is on your list again with your years and choices. Nobody else moves."
          confirmLabel="Go back"
        >
          This isn’t my school
        </SubmitButton>
      </div>
      <Refusal state={state} />
    </form>
  )
}

/** "Same school": suggests that the member's school and `other` are one school. */
export function SameSchoolForm({ slug, other, otherName }: { slug: string; other: string; otherName: string }) {
  const [state, action] = useActionState<ChangeFormState, FormData>(suggestMerge, {})
  return (
    <form action={action} className="flex flex-col items-start gap-2">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="with" value={other} />
      <SubmitButton
        className="btn btn-sm btn-secondary"
        confirmTitle={`Is “${otherName}” the same school?`}
        confirmMessage="Members of both schools answer first. If it goes live, the two become one school, and anyone moved can go back."
        confirmLabel="Same school"
        label={`Same school: ${otherName}`}
      >
        Same school
      </SubmitButton>
      <Refusal state={state} />
    </form>
  )
}
