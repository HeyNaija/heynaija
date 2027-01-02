'use client'

import Link from 'next/link'
import { useActionState, useEffect, useId, useState } from 'react'
import { addPromiseUpdate, postPromiseEntry, type PromiseBookPostState, setPromiseReplies } from '@/app/actions'
import type { PromiseBookDesk as Desk } from '@/lib/api'
import { graphemes } from '@/lib/post-length'
import { ENTRY_MAX } from '@/lib/promise-book'
import { previewParts } from '@/lib/promise-book-text'
import { OfficialBadge } from './official-badge'
import { PostText } from './post-text'
import { SubmitButton } from './submit-button'

/** A drafted entry from the data file, not posted yet: to start a new entry from. */
export type DraftedEntry = { key: string; leader: string; label: string; text: string; checked: boolean }

const day = (iso: string) =>
  new Date(iso).toLocaleDateString('en-GB', { timeZone: 'Africa/Lagos', day: 'numeric', month: 'short', year: 'numeric' })

/**
 * The Promise Book section of /mod (promise-book-plan.md), for site moderators
 * the flag is on for. Everything here is posted as @promisebook, and each post
 * and each change to replies goes in the moderation log under the moderator's
 * name. New entry, with a preview; Add update, to one of its entries; and Close
 * replies or Open replies on every Promise Book post at once.
 */
export function PromiseBookDesk({ desk, drafts }: { desk: Desk; drafts: DraftedEntry[] }) {
  return (
    <div className="flex flex-col gap-6">
      <NewEntry drafts={drafts} />
      <AddUpdate entries={desk.entries} />
      <Replies open={desk.replies.open} closed={desk.replies.closed} />
    </div>
  )
}

function NewEntry({ drafts }: { drafts: DraftedEntry[] }) {
  const [state, action, pending] = useActionState<PromiseBookPostState, FormData>(postPromiseEntry, {})
  const [text, setText] = useState('')
  const [from, setFrom] = useState('')
  const id = useId()

  useEffect(() => {
    if (state.posted) {
      setText('')
      setFrom('')
    }
  }, [state])

  return (
    <form action={action} className="flex flex-col gap-3" aria-labelledby={`${id}-title`}>
      <h3 id={`${id}-title`} className="text-base font-semibold">
        New entry
      </h3>
      {drafts.length ? (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${id}-from`} className="field-label">
            Start from the data file <span className="font-normal text-muted">(optional)</span>
          </label>
          <select
            id={`${id}-from`}
            value={from}
            onChange={(e) => {
              setFrom(e.target.value)
              const draft = drafts.find((d) => d.key === e.target.value)
              if (draft) setText(draft.text)
            }}
            className="field field-sm"
            aria-describedby={`${id}-from-hint`}
          >
            <option value="">Write it here</option>
            {drafts.map((d) => (
              <option key={d.key} value={d.key}>
                {d.leader}: {d.label}
                {d.checked ? '' : ' (not checked)'}
              </option>
            ))}
          </select>
          <p id={`${id}-from-hint`} className="field-hint">
            The entries in the Promise Book’s data file that are not posted yet. Post a checked one as it is: those are the words
            two people checked. Entries not checked are listed only outside production, to try the desk.
          </p>
        </div>
      ) : null}
      <PostField id={id} text={text} setText={setText} label="The entry" hint="The label on the first line, then the leader’s words in quotation marks, the date and the occasion, and the source link." />
      <button type="submit" disabled={pending || !text.trim()} className="btn btn-primary btn-sm self-start disabled:opacity-50">
        {pending ? 'Posting…' : 'Post entry'}
      </button>
      <Outcome state={state} />
    </form>
  )
}

function AddUpdate({ entries }: { entries: Desk['entries'] }) {
  const [state, action, pending] = useActionState<PromiseBookPostState, FormData>(addPromiseUpdate, {})
  const [text, setText] = useState('')
  const [story, setStory] = useState('')
  const id = useId()

  useEffect(() => {
    if (state.posted) setText('')
  }, [state])

  return (
    <form action={action} className="flex flex-col gap-3" aria-labelledby={`${id}-title`}>
      <h3 id={`${id}-title`} className="text-base font-semibold">
        Add update
      </h3>
      {entries.length === 0 ? (
        <p className="text-sm text-muted">There is no entry to update yet.</p>
      ) : (
        <>
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${id}-story`} className="field-label">
              Entry
            </label>
            <select id={`${id}-story`} name="story" required value={story} onChange={(e) => setStory(e.target.value)} className="field field-sm">
              <option value="" disabled>
                Choose an entry
              </option>
              {entries.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.firstLine || 'An entry'} ({day(e.postedAt)}, {e.updates} {e.updates === 1 ? 'update' : 'updates'})
                </option>
              ))}
            </select>
          </div>
          <PostField
            id={id}
            text={text}
            setText={setText}
            label="The update"
            hint="One dated fact and one named source: “[Source] reported on [date] that [fact].” Followers of the entry are told."
          />
          <button type="submit" disabled={pending || !text.trim() || !story} className="btn btn-primary btn-sm self-start disabled:opacity-50">
            {pending ? 'Adding…' : 'Add update'}
          </button>
          <Outcome state={state} />
        </>
      )}
    </form>
  )
}

function Replies({ open, closed }: { open: number; closed: number }) {
  return (
    <form action={setPromiseReplies} className="flex flex-col gap-3">
      <h3 className="text-base font-semibold">Replies</h3>
      <p className="text-sm text-muted" role="status">
        {open + closed === 0
          ? 'There is no Promise Book post yet.'
          : `Replies are open on ${open} ${open === 1 ? 'post' : 'posts'} and closed on ${closed}.`}
      </p>
      <p className="text-sm text-muted">
        Close replies from 00:00 on 13 January 2027 until INEC declares the presidential result, and from 00:00 on 3 February to
        23:59 on 7 February 2027. Add no entry and no update in those times. Replies already posted stay.
      </p>
      <div className="flex flex-wrap gap-2">
        <SubmitButton
          name="replies"
          value="closed"
          className="btn btn-secondary btn-sm"
          confirmTitle="Close replies on every Promise Book post?"
          confirmMessage="Nobody will be able to reply to any entry or update until you open them again."
          confirmLabel="Close replies"
        >
          Close replies
        </SubmitButton>
        <SubmitButton
          name="replies"
          value="open"
          className="btn btn-secondary btn-sm"
          confirmTitle="Open replies on every Promise Book post?"
          confirmMessage="Everyone will be able to reply to every entry and update again."
          confirmLabel="Open replies"
        >
          Open replies
        </SubmitButton>
      </div>
    </form>
  )
}

/** The text box, its count, and a preview of the post as @promisebook. */
function PostField({ id, text, setText, label, hint }: { id: string; text: string; setText: (t: string) => void; label: string; hint: string }) {
  const used = graphemes(text)
  return (
    <>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${id}-text`} className="field-label">
          {label}
        </label>
        <textarea
          id={`${id}-text`}
          name="text"
          required
          rows={8}
          value={text}
          onChange={(e) => setText(e.target.value)}
          className="field field-sm"
          aria-describedby={`${id}-text-hint ${id}-text-count`}
        />
        <p id={`${id}-text-hint`} className="field-hint">
          {hint}
        </p>
        <p id={`${id}-text-count`} className={`field-hint ${used > ENTRY_MAX ? 'text-danger' : ''}`} aria-live="polite">
          {used} of {ENTRY_MAX} characters
        </p>
      </div>
      {text.trim() ? (
        <div className="flex flex-col gap-1.5">
          <p className="field-label">Preview</p>
          <div className="post-card">
            {/* On a narrow phone the handle goes to its own line, whole. */}
            <p className="post-author flex flex-wrap items-center gap-x-1 text-[14px] leading-5">
              <span className="whitespace-nowrap font-semibold">Promise Book</span>
              <OfficialBadge handle="promisebook" />
              <span className="whitespace-nowrap text-muted">@promisebook</span>
            </p>
            <p className="post-body mt-2 whitespace-pre-wrap break-words">
              <PostText parts={previewParts(text.trim())} />
            </p>
          </div>
        </div>
      ) : null}
    </>
  )
}

function Outcome({ state }: { state: PromiseBookPostState }) {
  return (
    <>
      <p role="status" className="text-sm empty:hidden">
        {state.posted ? (
          <>
            {state.posted.kind === 'entry' ? 'Posted.' : 'Update added.'}{' '}
            <Link href={`/p/${state.posted.id}`} className="font-semibold text-accent-strong hover:underline">
              Open it
            </Link>
            {state.posted.kind === 'entry' ? (
              <>
                . To link it from its page, put its ID in the entry’s <code>post</code> in the data file: <code>{state.posted.id}</code>
              </>
            ) : null}
          </>
        ) : null}
      </p>
      <p role="alert" className="text-sm text-danger empty:hidden">
        {state.error}
      </p>
    </>
  )
}
