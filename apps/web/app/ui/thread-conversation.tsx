'use client'

import Link from 'next/link'
import { createContext, type MouseEvent, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState, useTransition } from 'react'
import type { ComposeState } from '@/app/actions'
import { createGistReply, createThreadReply, loadGistReplies, loadThreadReplies } from '@/app/thread-actions'
import {
  appendReplyPage,
  type BranchCache,
  branchOrder,
  canRenderThreadChildren,
  emptyBranch,
  insertConfirmedReply,
  nextThreadPath,
  pruneCollapsedBranches,
  type ReplyOrder,
  type ReplyTarget,
  type ThreadRow,
  THREAD_MAX_DEPTH,
  replyQuery,
  threadHref,
} from '@/lib/thread-state'
import { postedReplyHref } from '@/lib/posted-href'
import { Composer } from './composer'
import { BubbleIcon, DotsIcon } from './icons'
import { Menu } from './menu'
import { remember } from './my-activity'

type Position = { id: string; parentId: string | null; handle: string | null; depth: number }
type ConversationContext = {
  order: ReplyOrder
  branches: BranchCache
  increments: Record<string, number>
  canReply: boolean
  /** Set when the conversation is a Gist's comment section, whose root is the Gist itself. */
  gist?: string
  /** A member the conversation's author left out of its replies. */
  limited: boolean
  posting: boolean
  select: (target: ReplyTarget) => void
  load: (position: Position, more?: boolean) => void
  collapse: (id: string) => void
  /** The reply editor, drawn by the branch in focus. */
  editor: ReactNode
}
const Conversation = createContext<ConversationContext | null>(null)
const keepOrder = (context: ConversationContext | null) => (context?.gist ? replyQuery(context.order, null) : '')
const BranchAncestry = createContext<readonly string[]>([])
/** What a reply's own row needs to open, hide or continue its branch. */
type BranchControl = { id: string; inPlace: boolean; expanded: boolean; shown: boolean; busy: boolean; toggle?: () => void }
const BranchToggle = createContext<BranchControl | null>(null)

/** The widths where the reply editor is the fixed bar (globals.css). */
const PHONE_QUERY = '(max-width: 1023px)'

const plainClick = (event: MouseEvent<HTMLAnchorElement>) =>
  !event.defaultPrevented && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey

/** Only branch state and the one editor live in the browser; post content remains server rendered. */
export function ThreadConversation({
  focus,
  member,
  limited,
  initialRows,
  cursor,
  order,
  version,
  gist,
  limitedNote = 'The conversation author has limited who can reply.',
  children,
}: {
  focus: ReplyTarget
  /** Null for a visitor, and for a member who may not reply here (`limited`). */
  /** `circle`: the name of the circle the conversation is in (docs/adr/0053), for the box's line on who sees replies. */
  member: { handle: string; avatar: string | null; sensitiveLabels?: boolean; gifs?: string[]; circle?: string } | null
  limited: boolean
  initialRows: ThreadRow[]
  cursor: string | null
  /** The focus's replies are in this order; each branch's read oldest first (`branchOrder`). */
  order: ReplyOrder
  version: number
  /** The Gist whose comment section this is; `focus` is then the Gist, not a post. */
  gist?: string
  limitedNote?: string
  children: ReactNode
}) {
  const initial = useCallback((): BranchCache => ({
    [focus.id]: { ...emptyBranch(null), items: initialRows, cursor, loaded: true, open: true, touched: Date.now() },
  }), [focus.id, initialRows, cursor])
  const [branches, setBranches] = useState<BranchCache>(initial)
  const [increments, setIncrements] = useState<Record<string, number>>({})
  const [target, setTarget] = useState(focus)
  const [focusRequest, setFocusRequest] = useState(0)
  const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null)
  // On a phone the fixed reply bar is the one place to write, whoever is answered: moving the
  // editor inline would empty the bar. Desktop widths keep the editor under the reply.
  const [phone, setPhone] = useState(false)
  useEffect(() => {
    const query = window.matchMedia(PHONE_QUERY)
    const update = () => setPhone(query.matches)
    update()
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])
  const [posting, setPosting] = useState(false)
  const [, startTransition] = useTransition()
  const cache = useRef(branches)
  cache.current = branches
  const selected = useRef(target)
  selected.current = target
  const generation = useRef(0)
  const mounted = useRef(true)
  const busy = useRef(new Set<string>())
  const posted = useRef(new Set<string>())
  const revision = useRef(version)

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false; generation.current++ }
  }, [])

  // A server refresh follows delete/block/mute. Discard personalized cached rows,
  // while the mounted Composer retains its text and uploads.
  useEffect(() => {
    if (revision.current === version) return
    revision.current = version
    generation.current++
    busy.current.clear()
    setBranches(initial())
    setIncrements({})
  }, [version, initial])

  // The editor is drawn under the post in focus, by the server too, so loading
  // the page never moves it. Replying to another post on screen moves it there;
  // the move replaces its elements, and the Composer puts focus back.
  const lastFocus = useRef(0)
  useEffect(() => {
    const selectedHost = phone || target.id === focus.id ? null : document.getElementById(`thread-editor-${target.id}`)
    const host = selectedHost && !selectedHost.closest('[hidden]') ? selectedHost : null
    setPortalTarget((current) => current === host ? current : host)
    const shown = host ?? document.getElementById(`thread-editor-${focus.id}`)
    if (focusRequest && focusRequest !== lastFocus.current && shown) {
      lastFocus.current = focusRequest
      // The fixed bar is always in view; there is nothing to scroll to.
      if (phone) return
      shown.scrollIntoView({ block: 'nearest', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
    }
  }, [target, branches, focus.id, focusRequest, phone])

  const select = useCallback((next: ReplyTarget) => {
    if (posting) return
    // The synchronous focus opens the phone keyboard inside the user's tap.
    document.querySelector<HTMLTextAreaElement>('#compose textarea')?.focus({ preventScroll: true })
    setTarget(next)
    setFocusRequest((request) => request + 1)
  }, [posting])

  const collapse = useCallback((id: string) => {
    setBranches((current) => {
      const branch = current[id]
      if (!branch) return current
      return pruneCollapsedBranches({ ...current, [id]: { ...branch, open: false, touched: Date.now() } }, focus.id, selected.current)
    })
  }, [focus.id])

  const load = useCallback((position: Position, more = false) => {
    const current = cache.current[position.id] ?? emptyBranch(position.parentId)
    const gen = generation.current
    const request = `${gen}:${position.id}`
    if (busy.current.has(request)) return
    if (current.loaded && !more) {
      setBranches((all) => ({ ...all, [position.id]: { ...all[position.id], open: true, touched: Date.now() } }))
      return
    }
    if (more && !current.cursor) return
    const next = current.loaded ? current.cursor : null
    busy.current.add(request)
    setBranches((all) => ({
      ...all,
      [position.id]: { ...(all[position.id] ?? current), open: true, status: 'loading', error: undefined, touched: Date.now() },
    }))
    startTransition(async () => {
      const branch = branchOrder(order, position.id === focus.id)
      const result = await (gist
        ? loadGistReplies(gist, position.id === gist ? null : position.id, next, position.depth + 1, position.handle, branch)
        : loadThreadReplies(position.id, next, position.depth + 1, position.handle, branch))
        .catch(() => ({ error: 'Replies could not be loaded. Check your connection and try again.' }))
      busy.current.delete(request)
      if (!mounted.current || gen !== generation.current) return
      startTransition(() => setBranches((all) => {
        const branch = all[position.id]
        if (!branch) return all
        const updated = 'error' in result
          ? { ...branch, status: 'error' as const, error: result.error }
          : { ...appendReplyPage(branch, result.rows, result.cursor), error: undefined, touched: Date.now() }
        return pruneCollapsedBranches({ ...all, [position.id]: updated }, focus.id, selected.current)
      }))
    })
  }, [focus.id, order, gist])

  const submitAction = useMemo(() => (gist ? createGistReply.bind(null, gist) : createThreadReply), [gist])

  const onPosted = useCallback((state: ComposeState) => {
    if (!state.postId || posted.current.has(state.postId)) return
    posted.current.add(state.postId)
    if (!state.reply) return
    const { parentId, row } = state.reply
    setIncrements((current) => ({ ...current, [parentId]: (current[parentId] ?? 0) + 1 }))
    setBranches((current) => {
      const answered = selected.current.id === parentId ? selected.current : null
      // A reply that had none has nothing left to load, so the new one joins its list rather
      // than a "Your reply" spot waiting for the rest.
      const parent = current[parentId] ?? { ...emptyBranch(answered?.parentId ?? null), loaded: answered?.empty === true }
      return {
        ...current,
        [parentId]: { ...insertConfirmedReply(parent, row, branchOrder(order, parentId === focus.id)), touched: Date.now() },
      }
    })
  }, [focus.id, order])

  const editor = member ? (
    <Composer
      handle={member.handle}
      avatar={member.avatar}
      replyTo={target.id}
      replyHandle={target.handle}
      replyLabel={gist && target.id === gist && target.handle === member.handle ? 'this Gist' : undefined}
      replyDepth={target.depth + 1}
      answeringReply={target.id !== focus.id}
      placeholder="Post your reply"
      submitAction={submitAction}
      postedHref={gist ? (id) => postedReplyHref(gist, id) : undefined}
      onPosted={onPosted}
      onPendingChange={setPosting}
      media={!gist}
      sensitiveLabels={member.sensitiveLabels ?? false}
      gifs={member.gifs ?? []}
      circle={member.circle ? { name: member.circle } : undefined}
      portalTarget={portalTarget}
      focusRequest={focusRequest}
    />
  ) : limited ? (
    // A member the conversation's author has not allowed to reply: told so, in the bar's place.
    <p className="reply-signin reply-limited">{limitedNote}</p>
  ) : (
    // Visitors get the same place, with the way in. Plain link, so it works without JavaScript.
    <Link href="/login" prefetch={false} className="reply-signin">
      <span className="reply-signin-avatar" aria-hidden="true" />
      <span>Sign in to reply</span>
    </Link>
  )

  return (
    <Conversation.Provider value={{ order, branches, increments, canReply: member !== null, gist, limited, posting, select, load, collapse, editor }}>
      {children}
    </Conversation.Provider>
  )
}

/** The normal anchor remains usable without JavaScript and with modifier keys. */
export function ThreadReplyAction({ id, parentId, handle, depth, empty, count }: ReplyTarget & { count: number }) {
  const context = useContext(Conversation)
  const added = context?.increments[id] ?? 0
  const total = count + added
  // So the post's other copies, such as its card on a feed the reader goes Back to, count the reply.
  useEffect(() => {
    if (added > 0) remember(id, { replies: { count: total, base: count } })
  }, [id, added, total, count])
  return (
    <Link
      href={`${threadHref(context?.gist, id, keepOrder(context))}#compose`}
      prefetch={false}
      className="icon-btn"
      aria-label={`Reply (${total === 1 ? '1 reply' : `${total} replies`})`}
      aria-disabled={context && (context.posting || context.limited) || undefined}
      onClick={(event) => {
        if (!plainClick(event)) return
        // A member left out has nowhere to reply; a visitor still follows the link to sign in.
        if (context?.limited) {
          event.preventDefault()
          return
        }
        // A reply at the limit would not be drawn in this view, so open the post to answer it.
        if (!context?.canReply || depth >= THREAD_MAX_DEPTH) return
        event.preventDefault()
        context.select({ id, parentId, handle, depth, empty })
      }}
    >
      <BubbleIcon size={18} />
      <span className="tabular-nums">{total}</span>
    </Link>
  )
}

/**
 * Opens or hides a reply's branch from the reply's own action row, so it takes no
 * line of its own between a reply and its answers. Past the depth limit it opens
 * the reply as its own conversation.
 */
export function ThreadToggle() {
  const branch = useContext(BranchToggle)
  const context = useContext(Conversation)
  if (!branch) return null
  if (!branch.inPlace) {
    return <Link prefetch={false} href={threadHref(context?.gist, branch.id, keepOrder(context))} className="thread-toggle is-wide">Continue conversation</Link>
  }
  return (
    <Link
      href={`${threadHref(context?.gist, branch.id, keepOrder(context))}#replies-${branch.id}`}
      prefetch={false}
      className="thread-toggle"
      aria-controls={`replies-${branch.id}`}
      aria-expanded={branch.expanded}
      aria-busy={branch.busy || undefined}
      onClick={(event) => {
        if (!plainClick(event) || !branch.toggle) return
        event.preventDefault()
        branch.toggle()
      }}
    >
      {branch.busy ? 'Loading…' : branch.shown ? 'Hide replies' : 'View replies'}
    </Link>
  )
}

export function ThreadBranch({
  id,
  parentId,
  handle,
  replyCount,
  hasReplies,
  depth,
  root = false,
  children,
}: Position & {
  replyCount: number | null
  hasReplies: boolean
  root?: boolean
  children: ReactNode
}) {
  const context = useContext(Conversation)
  const ancestors = useContext(BranchAncestry)
  const path = nextThreadPath(ancestors, id)
  if (!path) {
    return (
      <p className="thread-context-note" role="note">
        This conversation returns to an earlier post.{' '}
        <Link prefetch={false} href={threadHref(context?.gist, id, keepOrder(context))}>Continue conversation</Link>
      </p>
    )
  }
  const renderChildren = canRenderThreadChildren(depth, path.length, !handle)
  const state = context?.branches[id]
  const busy = state?.status === 'loading'
  const items = state?.items ?? []
  const recent = state?.recent ?? []
  const total = (replyCount ?? 0) + (context?.increments[id] ?? 0)
  const empty = state?.loaded && items.length === 0 && recent.length === 0
  const expandable = !empty && (hasReplies || total > 0 || items.length > 0 || recent.length > 0)
  const open = root || state?.open === true
  const position = { id, parentId, handle, depth }
  const order = branchOrder(context?.order ?? 'newest', root)
  const control: BranchControl | null = !root && expandable ? {
    id,
    inPlace: renderChildren,
    expanded: open,
    shown: open && state?.loaded === true,
    busy,
    toggle: context ? () => {
      if (busy) return
      if (open && state?.loaded) context.collapse(id)
      else context.load(position)
    } : undefined,
  } : null

  return (
    <BranchAncestry.Provider value={path}>
    <div className={`thread-branch ${root ? 'is-root' : ''}`} data-thread-id={id} data-parent-id={parentId ?? ''} data-depth={depth}>
      {/* The indent and the line show whom a reply answers, so it needs no label. */}
      <div className="thread-row"><BranchToggle.Provider value={control}>{children}</BranchToggle.Provider></div>
      {/* The editor stays in the focused branch's tree, so it keeps its text
          and uploads wherever it is shown. Nothing moves it to an unavailable
          post, so that host has no id. */}
      {handle || root ? (
        <div id={handle ? `thread-editor-${id}` : undefined} className="thread-editor-host">{root ? context?.editor : null}</div>
      ) : null}

      {renderChildren && (root || state) ? (
        <section id={`replies-${id}`} className={`thread-children${depth >= THREAD_MAX_DEPTH ? ' is-beyond' : ''}`} aria-label={root ? 'Replies' : `Replies${handle ? ` to @${handle}` : ' to unavailable post'}`} hidden={!open} aria-busy={busy || undefined}>
          {root ? <RepliesHeading id={id} gist={context?.gist} handle={handle} order={order} ordered={items.length + recent.length > 0 || !!state?.cursor} /> : null}
          {items.length ? <ul className="thread-list">{items.map((row) => <li key={row.id}>{row.node}</li>)}</ul> : null}
          {empty ? <p className="thread-empty">{root && total === 0 ? 'No replies yet.' : 'No available replies.'}</p> : null}
          {/* Beside the loaded list, not inside a group of their own, so the same line runs through both. */}
          {recent.length ? <p className="thread-gap">Your reply · Some replies are not loaded yet.</p> : null}
          {recent.length ? <ul className="thread-list">{recent.map((row) => <li key={row.id}>{row.node}</li>)}</ul> : null}
          {state?.error ? <p role="alert" className="thread-error">{state.error}</p> : null}
          {state?.cursor || state?.status === 'error' ? (
            <Link
              href={`${threadHref(context?.gist, id, replyQuery(order, state.cursor))}#replies-${id}`}
              prefetch={false}
              className="thread-more btn btn-secondary btn-sm"
              aria-disabled={busy || undefined}
              onClick={(event) => {
                if (!plainClick(event) || !context) return
                event.preventDefault()
                context.load(position, state.loaded)
              }}
            >
              {busy ? 'Loading replies…' : state.status === 'error' ? 'Try again' : 'More replies'}
            </Link>
          ) : null}
        </section>
      ) : null}
    </div>
    </BranchAncestry.Provider>
  )
}

/** Keep reading controls together, out of the way until the reader asks for them. */
function RepliesHeading({ id, gist, handle, order, ordered }: { id: string; gist?: string; handle: string | null; order: ReplyOrder; ordered: boolean }) {
  return (
    <div className="thread-replies-head">
      <h2 className="thread-replies-heading">Replies</h2>
      {ordered ? (
        <Menu label="Reply options" trigger={<DotsIcon size={18} />} panelClassName="thread-options-panel">
          <nav aria-label="Order of replies" className="thread-order">
            <p className="thread-options-label">Order replies</p>
            {(['newest', 'oldest'] as const).map((value) => (
              <Link
                key={value}
                href={`${threadHref(gist, id, replyQuery(value, null))}#replies-${id}`}
                prefetch={false}
                aria-current={value === order ? 'true' : undefined}
                className="menu-item"
              >
                {value === 'newest' ? 'Newest first' : 'Oldest first'}
              </Link>
            ))}
          </nav>
          <p className="thread-order-rule">
            <strong>Author replies first.</strong>{' '}
            {handle ? `@${handle}'s` : "The author's"} own replies come first, then everyone else's, {order} first.
            Under each reply, its author's replies come first, then everyone else's, oldest first, so a
            back-and-forth reads down the page. Nothing is ranked by likes or reach.
          </p>
        </Menu>
      ) : null}
    </div>
  )
}
