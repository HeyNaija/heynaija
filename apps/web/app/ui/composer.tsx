'use client'

import { Component, type KeyboardEvent, type ReactNode, useActionState, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import dynamic from 'next/dynamic'
import Link from 'next/link'
import { Globe } from 'lucide-react'
import { type ComposeState, createPost } from '@/app/actions'
import { announcementWait } from '@/lib/announcements'
import { insertAtSelection } from '@/lib/emoji-insert'
import { linkLabel } from '@/lib/mentions'
import { insertMention, mentionBeforeCaret } from '@/lib/mention-suggest'
import { expand, linkRanges, linkToAdd, marked, moveLinks, shorten, type ShortLink, spaced, toPost, type WordsLink, wordsRefusal } from '@/lib/short-link'
import { POLL_OPTION_INPUT_MAX, POLL_OPTIONS_MAX } from '@/lib/polls'
import { REPLY_AUDIENCES, type ReplyAudience } from '@/lib/reply-audience'
import { retryOnce } from '@/lib/retry-once'
import { limitSize, type VideoLimits } from '@/lib/video'
import { Avatar } from './avatar'
import { FounderBadge } from './founder-badge'
import { LinkCard } from './link-card'
import { addressAt, useLinkPreview } from './use-link-preview'
import { browserDataSaver } from '@/lib/low-data'
import { BubbleIcon, CloseIcon, GifIcon, ImageIcon, LinkIcon, LockIcon, MegaphoneIcon, PeopleIcon, PlusIcon, SensitiveIcon, SmileIcon, VideoIcon, VoteIcon } from './icons'
import { circleComposerText } from '@/lib/circles'
import { IMAGE_TYPES } from './shrink-image'
import { useAutoGrow } from './use-auto-grow'
import { type VideoDraft, useVideoDraft } from './use-video-draft'
import { type ImageDraft, MAX_IMAGES, useImageDrafts } from './use-image-drafts'
import { type PickerPlace, useFixedPlacement } from './use-fixed-placement'
import { focusOnOpen, usePressedBy } from './use-pressed-by'
import { useMentionSuggestions } from './use-mention-suggestions'
import { PostVideo } from './post-video'
import { composerOffers } from '@/lib/composer-offers'
import { composerContent } from '@/lib/composer-required'
import { gifSearchesOf } from '@/lib/gif/settings'
import type { GifMedia, GifProvider } from '@/lib/gif/types'
import { gifSource } from '@/lib/gif/providers'
import { postedReplyHref } from '@/lib/posted-href'
import { useOneVideo } from './use-one-video'
import { GifToggle, useGif } from './use-gif'
import { useGifSettings } from './gif-settings'
import { VideoPlayer } from './video-player'
import { graphemes, POST_MAX } from '@/lib/post-length'

const LIMIT = POST_MAX

// The emoji list is a separate chunk, fetched when the picker is first opened. A failed
// fetch (a new deploy removed the chunk, or the connection dropped) is remembered by the
// component dynamic() returns, so after one the composer makes a fresh one to try again.
const emojiPicker = () => dynamic(() => retryOnce(() => import('./emoji-picker')), {
  ssr: false,
  loading: () => <span role="status" className="composer-emoji-note">Loading emoji…</span>,
})
// The GIF search is one more, fetched the same way when someone first opens it; it loads the provider's search itself.
const gifPicker = () => dynamic(() => retryOnce(() => import('./gif-picker')), {
  ssr: false,
  loading: () => <span role="status" className="composer-emoji-note">Loading GIFs…</span>,
})

/** Keeps a picker that failed to load from taking the page, and the draft, down with it. */
class PickerBoundary extends Component<{ onError: () => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  componentDidCatch() {
    this.props.onError()
  }
  render() {
    return this.state.failed ? null : this.props.children
  }
}

type Props = {
  /** The member writing; shown as their avatar. */
  handle: string
  avatar?: string | null
  replyTo?: string
  replyHandle?: string
  /** Names the recipient in place of `@replyHandle` (the host answering their own Gist). */
  replyLabel?: string
  replyDepth?: number
  /** The reply is to another reply rather than the post in focus: the recipient stays in view. */
  answeringReply?: boolean
  placeholder?: string
  /** Post straight into this community (used on a community's own page). */
  community?: string
  /**
   * A post in a circle (docs/adr/0053): with `id`, a new post goes into that circle
   * (on the circle's own page); a reply or an update goes where its conversation is,
   * so it needs only the name, for the line that says who will see it.
   */
  circle?: { id?: string; name: string }
  /**
   * With `community`: the member may notify its members of this post (docs/adr/0029),
   * as one of its moderators. `nextAt` is when it can next be done, if today's has gone.
   */
  announcements?: { nextAt: string | null } | null
  /** Or let the member choose among the communities they have joined, which say the same of themselves. */
  choices?: { slug: string; name: string; viewerCanAnnounce?: boolean; nextAnnouncementAt?: string | null }[]
  /** Makes this a quote post of that post, shown under the box as `preview`. */
  quote?: { id: string; preview: ReactNode }
  /**
   * Makes this an update to that story (docs/adr/0024), written at the end of the
   * story as a reply is under its post: the same small box, opened by `#add-update`.
   */
  story?: { id: string }
  /**
   * Edits that post instead of writing a new one (docs/adr/0059): the box opens with
   * its words and its links behind words, with only what can change offered.
   * `attached` is what stays as it was posted (pictures, a video, a GIF, a quoted
   * post), shown under the box; `media` says some of that is a picture, video or
   * GIF, so the post may be left with no words.
   */
  edit?: { id: string; text: string; links: WordsLink[]; attached?: ReactNode; media: boolean }
  submitAction?: (previous: ComposeState, data: FormData) => Promise<ComposeState>
  /** Where "View reply" goes for the reply just posted; a Gist's replies are not served on /p/. */
  postedHref?: (id: string) => string
  onPosted?: (state: ComposeState) => void
  onPendingChange?: (pending: boolean) => void
  /** The Composer stays mounted when its form moves to another reply row. */
  portalTarget?: HTMLElement | null
  focusRequest?: number
  /** From `me.features`: whether polls and reply limits are switched on. Off hides them. */
  polls?: boolean
  replyControls?: boolean
  /** Who the member may let reply, the default first (`Me.replyAudiences`): a minor's never include everyone. */
  replyAudiences?: readonly ReplyAudience[]
  /**
   * The providers whose GIF search is on for this member (`gifSearchNames(me.features)`: giphyGifs,
   * and gifSearchGiphy or gifSearchKlipy). Each is offered if this server has its key
   * (lib/gif/settings.ts); with more than one, the search has a tab for each.
   */
  gifs?: readonly string[]
  /** False for a text-only box: no pictures, GIFs or video to attach. */
  media?: boolean
  /**
   * From `me.videoLimits`: the API's video limits, present only while video is open to this member
   * (the videoPosts flag, in production a bound scanner, and an adult by their date of birth). Null
   * hides the button.
   */
  videoLimits?: VideoLimits | null
  /**
   * From `me` (`canMarkSensitive`): the member may mark a post sensitive (ADR 0020).
   * Offered only once pictures or a video are attached, as X does, and never to a
   * member whose Settings already mark everything they post.
   */
  sensitiveLabels?: boolean
}

const REPLY_AUDIENCE_CHOICE = {
  everyone: 'Everyone can reply',
  following: 'People you follow',
  mentioned: 'Only people mentioned',
} satisfies Record<ReplyAudience, string>

const NO_GIF_SEARCHES: readonly string[] = []

export function Composer({ handle, avatar, replyTo, replyHandle, replyLabel, replyDepth, answeringReply, placeholder, community, circle, announcements = null, choices, quote, story, edit, submitAction, postedHref = postedReplyHref.bind(null, null), onPosted, onPendingChange, portalTarget, focusRequest = 0, polls = true, gifs = NO_GIF_SEARCHES, replyControls = true, replyAudiences = REPLY_AUDIENCES, media = true, videoLimits = null, sensitiveLabels = false }: Props) {
  const inputId = useId()
  const privacyId = `${inputId}-privacy`
  const recipientId = `${inputId}-recipient`
  const [state, action, pending] = useActionState<ComposeState, FormData>(submitAction ?? createPost, {})
  const [text, setText] = useState(edit?.text ?? '')
  // Links drawn short in the box once their card shows, each by its place in the text;
  // `posted` is the text with them put back in full.
  const [shorts, setShorts] = useState<ShortLink[]>([])
  const posted = expand(text, shorts)
  // Links behind words (the Link button), placed in the box's text and kept there as it is
  // edited: every change to the text, however it is made, moves them with it (moveLinks).
  const [wordLinks, setWordLinks] = useState<WordsLink[]>(edit?.links ?? [])
  const lastText = useRef(text)
  useLayoutEffect(() => {
    const before = lastText.current
    lastText.current = text
    if (before === text) return
    setWordLinks((links) => moveLinks(before, text, links))
    setShorts((links) => moveLinks(before, text, links))
  }, [text])
  const sent = toPost(text, shorts, wordLinks)
  // What the highlight behind the box marks: the short labels and the links behind words.
  const highlighted = linkRanges(shorts, wordLinks)
  // The prompt follows the audience picker; the toolbar keeps visibility and posting explicit.
  const [audience, setAudience] = useState('')
  const [replyAudience, setReplyAudience] = useState<ReplyAudience>(replyAudiences[0] ?? 'everyone')
  const [pollOpen, setPollOpen] = useState(false)
  // The Link button's panel: an address to put in the post at the caret.
  const [linkOpen, setLinkOpen] = useState(false)
  const [linkDraft, setLinkDraft] = useState('')
  const [linkWords, setLinkWords] = useState('')
  const [linkError, setLinkError] = useState<string | null>(null)
  const [pollOptions, setPollOptions] = useState(['', ''])
  const [pollMultiple, setPollMultiple] = useState(false)
  const [pollExpiry, setPollExpiry] = useState('7_days')
  const [sensitive, setSensitive] = useState(false)
  const [announce, setAnnounce] = useState(false)
  // Read once: the wait is said in hours, and the API has the last word anyway.
  const [openedAt] = useState(() => Date.now())
  const prompt = placeholder ?? (audience ? `Start a conversation in ${choices?.find((c) => c.slug === audience)?.name ?? 'your community'}…` : 'Start a conversation…')
  const [expanded, setExpanded] = useState(false)
  // Disabled for an empty box only once the page is alive; before that (or without JavaScript) the button works.
  const [live, setLive] = useState(false)
  useEffect(() => setLive(true), [])
  const images = useImageDrafts()
  const { clear: clearImages } = images
  const video = useVideoDraft(videoLimits ?? undefined)
  const { clear: clearVideo } = video
  const clear = useCallback(() => {
    clearImages()
    clearVideo()
  }, [clearImages, clearVideo])
  const videoPicker = useRef<HTMLInputElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  // The one GIF picked from a provider, with the description that goes with it, and its media from
  // the search for a provider whose addresses cannot be built from the id (KLIPY).
  const [gif, setGif] = useState<PickedGif | null>(null)
  // The provider this server searches and its key (lib/gif/settings.ts), once the page has them.
  const gifSettings = useGifSettings()
  const gifSearches = useMemo(() => gifSearchesOf(gifSettings, gifs), [gifSettings, gifs])
  const offers = composerOffers({
    media,
    polls,
    videoAvailable: videoLimits !== null,
    replyTo,
    pollOpen,
    videoDrafted: video.draft !== null,
    gifAvailable: gifSearches.length > 0,
    gifDrafted: gif !== null,
    imagesDrafted: images.drafts.length > 0,
  })
  const form = useRef<HTMLFormElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  // A reply or an update is the small box, in place under what it follows.
  const inline = !!replyTo || !!story
  const formId = story ? 'add-update' : 'compose'
  // A quote keeps the box open: the post being quoted is shown under it.
  const active = expanded || text.length > 0 || images.drafts.length > 0 || !!video.draft || !!gif || !!quote || !!edit || pollOpen
  const rows = active ? (inline ? 2 : 3) : 1
  // Where the caret goes after text put in by a pick: writing the new value moves it to the end.
  // Put back before useAutoGrow's effect, which scrolls to the end when the caret is there.
  const nextCaret = useRef<number | null>(null)
  useLayoutEffect(() => {
    if (nextCaret.current === null) return
    input.current?.setSelectionRange(nextCaret.current, nextCaret.current)
    nextCaret.current = null
  }, [text])
  useAutoGrow(input, text, rows)

  // The @mention being typed at the caret, and members to offer for it.
  const mentionsId = `${inputId}-mentions`
  const [caret, setCaret] = useState(0)
  const [dismissed, setDismissed] = useState<number | null>(null)
  // Who is highlighted, by handle, so the highlight stays on them when the list is replaced.
  const [picked, setPicked] = useState<string | null>(null)
  const typing = mentionBeforeCaret(text, caret)
  const mentions = useMentionSuggestions(typing?.query ?? null)
  const suggestions = mentions.list
  const suggesting = !!typing && suggestions.length > 0 && dismissed !== typing.start && !pending
  const choice = Math.max(0, suggestions.findIndex((m) => m.handle === picked))
  const backdrop = useRef<HTMLDivElement>(null)
  const writingRow = useRef<HTMLDivElement>(null)
  const mentionList = useRef<HTMLUListElement>(null)
  useFixedPlacement(writingRow, mentionList, suggesting)
  useEffect(() => {
    setPicked(null)
    mentionList.current?.scrollTo({ top: 0 })
  }, [typing?.query])
  // Escape closes the list for that one mention; the next one offers members again.
  useEffect(() => setDismissed(null), [typing?.start])

  // The emoji picker: its button, and whether the keyboard or a screen reader opened it (focus then moves in).
  const [emojiOpen, setEmojiOpen] = useState(false)
  const [EmojiPicker, setEmojiPicker] = useState(emojiPicker)
  // Which picker's code could not be downloaded, said under the box until the member does something else.
  const [pickerFailed, setPickerFailed] = useState<'emoji' | 'gif' | null>(null)
  const emojiFailed = () => {
    setEmojiOpen(false)
    setPickerFailed('emoji')
    setEmojiPicker(() => emojiPicker())
  }
  const [emojiByKeyboard, setEmojiByKeyboard] = useState(false)
  const emojiPressedBy = usePressedBy()
  const emojiButton = useRef<HTMLButtonElement>(null)
  const emojiPanel = useRef<HTMLDivElement>(null)
  const toolbar = useRef<HTMLDivElement>(null)
  const pickerPlace: PickerPlace = { anchor: toolbar, clear: writingRow, frame: form, box: input }
  const closeEmoji = () => {
    const inside = emojiPanel.current?.contains(document.activeElement)
    setEmojiOpen(false)
    if (inside) emojiButton.current?.focus({ preventScroll: true })
  }
  // Tab left the picker, which is drawn in the body: carry on from its button, as if it sat in the toolbar.
  const leaveEmoji = (to: 'next' | 'back') => {
    const stops = [...(form.current?.querySelectorAll<HTMLElement>('button, input, select, textarea, a[href]') ?? [])].filter((el) => !el.hasAttribute('disabled') && el.tabIndex >= 0 && el.offsetParent !== null)
    const next = to === 'next' ? stops[stops.indexOf(emojiButton.current!) + 1] : emojiButton.current
    setEmojiOpen(false)
    ;(next ?? emojiButton.current)?.focus()
  }

  // The GIF search: its button, and whether the keyboard opened it (focus then moves in).
  const [gifOpen, setGifOpen] = useState(false)
  // A poll, picture or video that takes the search's place closes it, so taking them away does not
  // open it again (and fetch trending GIFs) or leave the form's Escape handler waiting for it.
  if (gifOpen && !offers.gifSearch) setGifOpen(false)
  const [GifPicker, setGifPicker] = useState(gifPicker)
  const gifFailed = () => {
    setGifOpen(false)
    setPickerFailed('gif')
    setGifPicker(() => gifPicker())
  }
  const [gifByKeyboard, setGifByKeyboard] = useState(false)
  const gifPressedBy = usePressedBy()
  const gifButton = useRef<HTMLButtonElement>(null)
  const gifPanel = useRef<HTMLSpanElement>(null)
  const gifDialog = useRef<HTMLDivElement>(null)
  const closeGifSearch = () => {
    const inside = gifPanel.current?.contains(document.activeElement)
    setGifOpen(false)
    if (inside) gifButton.current?.focus({ preventScroll: true })
  }

  const closeLink = () => {
    setLinkOpen(false)
    setLinkDraft('')
    setLinkWords('')
    setLinkError(null)
  }

  // The Link panel opens with the words chosen in the box, if any, ready to carry the link.
  const openLink = () => {
    const box = input.current
    const chosen = box ? text.slice(Math.min(box.selectionStart, box.selectionEnd), Math.max(box.selectionStart, box.selectionEnd)).trim() : ''
    setLinkWords(/[\r\n]/.test(chosen) ? '' : chosen)
    setLinkOpen(true)
    setExpanded(true)
  }

  // Enter adds the link rather than sending the post; Escape closes the panel.
  const linkPanelKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      addLink()
    } else if (e.key === 'Escape') {
      e.preventDefault()
      closeLink()
      input.current?.focus({ preventScroll: true })
    }
  }

  // Puts the words (or, with none, the address itself) over the box's selection, which the
  // box keeps while the panel has focus, then goes back to the box after them. Words carry
  // the link behind them; an address gets its card and short form as a pasted one does.
  const addLink = () => {
    const link = linkToAdd(linkDraft)
    if (!link) return setLinkError('That is not a web address. Try one like example.com/page.')
    const words = linkWords.trim()
    const refusal = words ? wordsRefusal(words) : null
    if (refusal) return setLinkError(refusal)
    const box = input.current
    const start = box?.selectionStart ?? text.length
    const end = box?.selectionEnd ?? text.length
    const from = Math.min(start, end)
    // Spaced against what is left once the selection is replaced.
    const padded = spaced(text.slice(0, from) + text.slice(Math.max(start, end)), from, words || link)
    const next = insertAtSelection(text, start, end, padded)
    if (words) {
      // Attached here, not when the text changes: words written over the same words (the
      // selection was already "this article") leave the text as it was.
      const added = { start: next.caret - padded.length + (padded.startsWith(' ') ? 1 : 0), length: words.length, url: link }
      lastText.current = next.value
      setShorts((links) => moveLinks(text, next.value, links))
      setWordLinks((links) =>
        [...moveLinks(text, next.value, links).filter((l) => l.start + l.length <= added.start || l.start >= added.start + added.length), added].sort((a, b) => a.start - b.start),
      )
    }
    nextCaret.current = next.caret
    setText(next.value)
    setCaret(next.caret)
    closeLink()
    box?.focus({ preventScroll: true })
  }

  // Puts the emoji over the selection and the caret after it. A mouse pick keeps the box
  // focused. A touch pick leaves focus alone: focusing the box would open the on-screen
  // keyboard over the picker. A keyboard pick stays on the emoji so the next is a keypress away.
  const pickEmoji = (emoji: string, pointer: string | null) => {
    const box = input.current
    if (!box) return
    const next = insertAtSelection(text, box.selectionStart, box.selectionEnd, emoji)
    if (next.value === text) box.setSelectionRange(next.caret, next.caret)
    else nextCaret.current = next.caret
    setText(next.value)
    setCaret(next.caret)
    setExpanded(true)
    if (pointer === 'mouse') box.focus({ preventScroll: true })
  }

  const pickMention = (handle: string) => {
    if (!typing) return
    const next = insertMention(text, typing, caret, handle)
    // The same text (the handle was already written out) renders nothing new, so the caret moves here.
    if (next.text === text) input.current?.setSelectionRange(next.caret, next.caret)
    else nextCaret.current = next.caret
    setText(next.text)
    setCaret(next.caret)
  }

  const onMentionKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!suggesting || !typing || e.nativeEvent.isComposing) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const step = e.key === 'ArrowDown' ? 1 : -1
      // At the last row with more to come, loads them instead of wrapping to the top.
      if (step === 1 && choice === suggestions.length - 1 && mentions.more) {
        mentions.loadMore()
        return
      }
      const next = (choice + step + suggestions.length) % suggestions.length
      setPicked(suggestions[next]!.handle)
      // Keeps the highlighted member in view, including the wrap from last to first.
      mentionList.current?.children[next]?.scrollIntoView({ block: 'nearest' })
    } else if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault()
      pickMention(suggestions[choice]!.handle)
    } else if (e.key === 'Escape') {
      e.preventDefault()
      setDismissed(typing.start)
    }
  }

  // Arriving through a "Reply", "New post" or "Add update" link (…#compose, …#add-update) puts the cursor in the box.
  useEffect(() => {
    if (window.location.hash !== `#${formId}` && focusRequest <= 0) return
    const box = input.current
    // An edit opens with the caret after the words, where a new post's would be.
    if (edit) box?.setSelectionRange(box.value.length, box.value.length)
    box?.focus({ preventScroll: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `edit` is the post the box opened with
  }, [portalTarget, focusRequest, formId])

  useEffect(() => { onPendingChange?.(pending) }, [pending, onPendingChange])

  // A press anywhere outside the form shrinks the box back. On press rather than
  // on blur: Safari does not focus buttons, so a blur would shrink the form under
  // the pointer and swallow a click on the image button.
  useEffect(() => {
    const outside = (e: PointerEvent) => {
      // The @mention list and the pickers are drawn outside the form, but belong to it.
      const target = e.target as Element
      if (emojiPanel.current?.contains(target) || gifPanel.current?.contains(target)) return
      if (form.current?.contains(target)) {
        // A press on the form around its controls is a press on nothing, which closes the pickers.
        if (!target.closest('button, input, select, textarea, label, a[href], video')) {
          setEmojiOpen(false)
          setGifOpen(false)
        }
        return
      }
      if (!mentionList.current?.contains(target)) setExpanded(false)
      setEmojiOpen(false)
      setGifOpen(false)
    }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [])
  // Escape closes a picker wherever focus is, even on nothing; the mention list gets it first.
  useEffect(() => {
    if (!emojiOpen && !gifOpen) return
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      e.preventDefault()
      if (emojiOpen) closeEmoji()
      if (gifOpen) closeGifSearch()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [emojiOpen, gifOpen])
  const [tooMany, setTooMany] = useState(false)

  // React resets the form when an action finishes, and a <select> then shows its
  // first option whatever its state says (text fields keep theirs). Drawing the
  // selects afresh after each result puts the member's choices back, on screen
  // and in the form a retry sends.
  const [results, setResults] = useState(0)
  useEffect(() => setResults((n) => n + 1), [state])

  // Clear the box once the server confirms the post.
  const lastPosted = useRef<number | undefined>(undefined)
  useEffect(() => {
    if (state.postedAt && lastPosted.current !== state.postedAt) {
      lastPosted.current = state.postedAt
      setText('')
      setShorts([])
      setWordLinks([])
      setLinkOpen(false)
      setLinkDraft('')
      setLinkWords('')
      setLinkError(null)
      setAudience('')
      setReplyAudience(replyAudiences[0] ?? 'everyone')
      setPollOpen(false)
      setPollOptions(['', ''])
      setPollMultiple(false)
      setPollExpiry('7_days')
      setSensitive(false)
      setAnnounce(false)
      clear()
      setGif(null)
      setExpanded(false)
      setEmojiOpen(false)
      setGifOpen(false)
      onPosted?.(state)
    }
  }, [state, clear, onPosted])

  /** Opens the file picker offering only `types`: photos, or GIFs. */
  const choose = (types: string[]) => {
    if (!picker.current) return
    picker.current.accept = types.join(',')
    picker.current.click()
  }

  // Notifying a community's members: offered to its moderators, for a new post there.
  const chosen = choices?.find((c) => c.slug === audience)
  const announceOffer = replyTo || story
    ? null
    : community
      ? announcements
      : chosen?.viewerCanAnnounce
        ? { nextAt: chosen.nextAnnouncementAt ?? null }
        : null
  const announceWait = announceOffer ? announcementWait(announceOffer.nextAt, openedAt) : null
  const announcing = announce && announceOffer !== null && announceWait === null
  const left = LIMIT - graphemes(posted.trim())
  // A video that is held, rejected or failed blocks the post until it is removed: only a ready one can go.
  const waiting = images.drafts.some((d) => d.status !== 'ready') || (video.draft !== null && video.draft.status !== 'ready')
  // The card the post will have, shown as a post shows it: only when nothing else is attached.
  // The card is the post's first link's: an address written out, or one behind words when that comes first.
  const firstWritten = addressAt(sent.text)
  const firstWords = sent.links[0]
  const previewFrom = firstWords && (firstWritten < 0 || firstWords.start < firstWritten) ? firstWords.url : posted
  const link = useLinkPreview(previewFrom, images.drafts.length === 0 && !video.draft && !gif && !quote && !edit?.attached)
  const linkPreview = link?.preview ?? null
  // Once the card shows, its address is drawn short in the box, as it will be in the post.
  useEffect(() => {
    if (!link || !text.includes(link.written)) return
    const label = linkLabel(link.written)
    if (label === link.written) return
    const box = input.current
    const done = shorten(text, link.written, label, box?.selectionStart ?? text.length)
    if (!done) return
    if (box && document.activeElement === box) nextCaret.current = done.caret
    // Moved here rather than when the text changes, so the new short link is not moved again.
    // The same address written twice is shortened once more on the next run, and kept apart.
    lastText.current = done.text
    setWordLinks((links) => moveLinks(text, done.text, links))
    setShorts((links) => [...moveLinks(text, done.text, links), done.short].sort((a, b) => a.start - b.start))
    setText(done.text)
  }, [link, text])
  // The mark goes with pictures, video and a link card with a picture; with none there is nothing to offer.
  const markable = sensitiveLabels && (images.drafts.length > 0 || video.draft !== null || gif !== null || !!linkPreview?.image)
  const [saver, setSaver] = useState(false)
  useEffect(() => setSaver(browserDataSaver()), [])
  const { empty, textRequired } = composerContent({ text: posted, images: images.drafts.length + (edit?.media ? 1 : 0), video: video.draft !== null, gif: gif !== null, pollOpen })
  // An edit is saved once something changed. Its links are sent by the page's scripts, so a post that has some waits for them.
  const unchanged = !!edit && sent.text === edit.text && JSON.stringify(sent.links) === JSON.stringify(edit.links)
  const editWaits = !!edit && (live ? unchanged : edit.links.length > 0)
  const pollReady = !pollOpen || (text.trim().length > 0 && pollOptions.length >= 2 && pollOptions.every((option) => option.trim().length > 0))

  const content = (
    <form ref={form} id={formId} action={action} className={`${inline ? 'reply-composer is-reply' : 'square-composer square-card'} ${active ? 'is-expanded' : ''}${answeringReply ? ' is-answering' : ''} scroll-mt-32`}
      onBlur={(e) => {
        // Focus going elsewhere closes a picker; the box and the picker are one place. Focus going to
        // nothing leaves it open: a phone keyboard closed from the search or the box, a tab or app switch.
        const next = e.relatedTarget as Node | null
        if (!next) return
        const away = !form.current?.contains(next) && !emojiPanel.current?.contains(next)
        if (emojiOpen && away) setEmojiOpen(false)
        // The GIF search sits in the form's tab order: Tab or Shift+Tab out of it to anything but the box closes it.
        const leftSearch = gifDialog.current?.contains(e.target) && !gifDialog.current.contains(next) && next !== input.current
        if (gifOpen && (away || leftSearch)) setGifOpen(false)
      }}
      // Sent posts take no more emoji or GIFs: one picked now would not be in the post. The post's own error replaces the picker's.
      onSubmit={() => {
        setEmojiOpen(false)
        setGifOpen(false)
        setPickerFailed(null)
      }}
    >
      {replyTo ? <input type="hidden" name="replyTo" value={replyTo} /> : null}
      {replyDepth ? <input type="hidden" name="threadDepth" value={replyDepth} /> : null}
      {replyHandle ? <input type="hidden" name="replyHandle" value={replyHandle} /> : null}
      {community ? <input type="hidden" name="community" value={community} /> : null}
      {circle?.id && !replyTo && !story ? <input type="hidden" name="circle" value={circle.id} /> : null}
      {/* The text as posted (short links in full, trimmed) and its links behind words. Only once the page is
          alive: before that, or without JavaScript, the box itself sends the text (createPost reads either). */}
      {live ? <input type="hidden" name="postText" value={sent.text} /> : null}
      {live ? <input type="hidden" name="textLinks" value={JSON.stringify(sent.links)} /> : null}
      {quote ? <input type="hidden" name="quote" value={quote.id} /> : null}
      {edit ? <input type="hidden" name="editId" value={edit.id} /> : null}
      {story ? <input type="hidden" name="storyOf" value={story.id} /> : null}
      {!replyTo && replyControls ? <input type="hidden" name="replyAudience" value={replyAudience} /> : null}
      {pollOpen ? <input type="hidden" name="poll" value="1" /> : null}
      {gif ? <input type="hidden" name="gifProvider" value={gif.provider.id} /> : null}
      {gif ? <input type="hidden" name="gif" value={gif.id} /> : null}
      {markable && sensitive ? <input type="hidden" name="sensitive" value="1" /> : null}
      {announcing ? <input type="hidden" name="announce" value="1" /> : null}

      {replyTo && replyHandle ? (
        <p id={recipientId} className="composer-recipient">Replying to <strong>{replyLabel ?? `@${replyHandle}`}</strong></p>
      ) : null}
      <div className={inline ? 'composer-reply-writing' : 'flex gap-3'}>
        {inline ? (
          <div className="composer-reply-avatar" title={`${replyTo ? 'Replying' : 'Posting'} as @${handle}`}>
            <Avatar handle={handle} src={avatar} size={32} />
            <span className="sr-only">{replyTo ? 'Replying' : 'Posting'} as @{handle}</span>
          </div>
        ) : (
          <Avatar handle={handle} src={avatar} size={42} />
        )}
        <div className="min-w-0 flex-1">
          <label htmlFor={inputId} className="sr-only">
            {replyTo ? 'Your reply' : story ? 'Your update' : edit ? 'Your post' : 'New post'}
          </label>
          <div ref={writingRow} className="composer-writing-row">
            <div className="composer-input-wrap">
            <textarea
              ref={input}
              id={inputId}
              name="text"
              rows={rows}
              onScroll={(e) => {
                if (backdrop.current) backdrop.current.scrollTop = e.currentTarget.scrollTop
              }}
              onFocus={() => setExpanded(true)}
              onBlur={(e) => {
                // Tabbing away from the form shrinks it; clicks are handled above.
                const next = e.relatedTarget as Node | null
                if (next && !form.current?.contains(next) && !emojiPanel.current?.contains(next)) setExpanded(false)
              }}
              required={textRequired}
              disabled={pending}
              value={text}
              onChange={(e) => {
                setText(e.target.value)
                setCaret(e.target.selectionStart)
                setPickerFailed(null)
              }}
              onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
              onKeyDown={onMentionKey}
              placeholder={prompt}
              className="composer-input"
              aria-describedby={replyTo && replyHandle ? `${recipientId} ${privacyId}` : privacyId}
              aria-invalid={left < 0 || undefined}
              aria-autocomplete="list"
              aria-controls={suggesting ? mentionsId : undefined}
              aria-activedescendant={suggesting ? `${mentionsId}-${choice}` : undefined}
            />
            {/* The short link's highlight, drawn behind the same words in a copy of the box. */}
            {highlighted.length ? (
              <div ref={backdrop} aria-hidden="true" className="composer-input composer-backdrop">
                {marked(text, highlighted).map((piece, i) => (piece.link ? <mark key={i}>{piece.text}</mark> : piece.text))}
                {'\n'}
              </div>
            ) : null}
            </div>
            {/* In the page's body, fixed to the window (useFixedPlacement), so no scrolling bar around the box clips it. */}
            {suggesting ? createPortal(
              <ul
                ref={mentionList}
                id={mentionsId}
                role="listbox"
                aria-label="Members to mention"
                aria-busy={mentions.loading || undefined}
                className="mention-list"
                // Asks for the next page a couple of rows before the end.
                onScroll={(e) => {
                  const ul = e.currentTarget
                  if (ul.scrollHeight - ul.scrollTop - ul.clientHeight < 120) mentions.loadMore()
                }}
              >
                {suggestions.map((m, i) => (
                  <li
                    key={m.handle}
                    id={`${mentionsId}-${i}`}
                    role="option"
                    aria-selected={i === choice}
                    className="mention-option"
                    // Keeps focus (and the caret) in the box.
                    onPointerDown={(e) => e.preventDefault()}
                    onClick={() => pickMention(m.handle)}
                    onPointerEnter={() => setPicked(m.handle)}
                  >
                    <Avatar handle={m.handle} src={m.avatar} size={36} />
                    <span className="min-w-0 flex-1">
                      <span className="flex min-w-0 items-center gap-1.5">
                        <span className="truncate font-semibold">{m.displayName ?? `@${m.handle}`}</span>
                        {m.founder ? <FounderBadge plain size={14} /> : null}
                      </span>
                      {m.displayName ? <span className="block truncate text-[13px] text-muted">@{m.handle}</span> : null}
                      {m.following ? <span className="block text-xs text-muted">Following</span> : null}
                    </span>
                  </li>
                ))}
                {mentions.loading ? (
                  <li role="presentation" className="mention-loading">
                    Loading…
                  </li>
                ) : null}
              </ul>,
              document.body,
            ) : null}
          </div>

          {images.drafts.length ? (
            <ul className="composer-images" aria-label="Images">
              {images.drafts.map((draft, i) => (
                <DraftRow
                  key={draft.key}
                  draft={draft}
                  index={i}
                  onRemove={() => {
                    setTooMany(false)
                    images.remove(draft.key)
                  }}
                  onDescribe={(alt) => images.describe(draft.key, alt)}
                />
              ))}
            </ul>
          ) : null}
          {gif ? (
            <ul className="composer-images" aria-label="GIF">
              <GifRow gif={gif} onRemove={() => setGif(null)} onDescribe={(description) => setGif({ ...gif, description })} />
            </ul>
          ) : null}
          {video.draft ? (
            <ul className="composer-images" aria-label="Video">
              <VideoRow draft={video.draft} onRemove={video.remove} onRetry={video.retry} onSend={video.send} onDescribe={video.describe} />
            </ul>
          ) : null}
          {markable ? (
            <button
              type="button"
              className="composer-sensitive"
              aria-pressed={sensitive}
              title="Hides it from anyone under 18, and covers it until people tap Show"
              onClick={() => setSensitive((on) => !on)}
            >
              <SensitiveIcon size={15} />
              {sensitive ? 'Marked sensitive' : 'Mark as sensitive'}
            </button>
          ) : null}
          {announceOffer && active ? (
            <button
              type="button"
              className="composer-sensitive"
              aria-pressed={announcing}
              disabled={announceWait !== null}
              title={announceWait ? `This community has notified its members today. It can again ${announceWait}.` : 'Sends every member of this community a notification about this post. Once a day.'}
              onClick={() => setAnnounce((on) => !on)}
            >
              <MegaphoneIcon size={15} />
              {announceWait ? `Members notified today · again ${announceWait}` : announcing ? 'Notifying all members' : 'Notify all members'}
            </button>
          ) : null}
          {quote ? <div className="composer-quote">{quote.preview}</div> : null}
          {edit?.attached ? <div className="composer-quote">{edit.attached}</div> : null}
          {linkPreview ? (
            <div className="composer-link" aria-label="Link preview">
              <LinkCard preview={linkPreview} saver={saver} />
            </div>
          ) : null}
        </div>
      </div>
      {linkOpen ? (
        <div id={`${inputId}-link-panel`} className="composer-poll composer-add-link">
          {/* Neither field has a name: they are not sent with the post. Add puts the words, or the address, in the text. */}
          <label htmlFor={`${inputId}-link-words`}>Words</label>
          <input
            id={`${inputId}-link-words`}
            type="text"
            autoFocus={!linkWords}
            placeholder="this article (optional)"
            maxLength={200}
            value={linkWords}
            aria-describedby={`${inputId}-link-hint${linkError ? ` ${inputId}-link-error` : ''}`}
            onChange={(e) => {
              setLinkWords(e.target.value)
              setLinkError(null)
            }}
            onKeyDown={linkPanelKey}
          />
          <label htmlFor={`${inputId}-link`}>Link</label>
          <div className="composer-poll-option">
            <input
              id={`${inputId}-link`}
              type="text"
              inputMode="url"
              autoComplete="url"
              autoCapitalize="none"
              spellCheck={false}
              autoFocus={!!linkWords}
              placeholder="https://"
              value={linkDraft}
              aria-invalid={linkError ? true : undefined}
              aria-describedby={linkError ? `${inputId}-link-error` : undefined}
              onChange={(e) => {
                setLinkDraft(e.target.value)
                setLinkError(null)
              }}
              onKeyDown={linkPanelKey}
            />
            <button type="button" className="btn btn-primary btn-sm" disabled={!linkDraft.trim()} onClick={addLink}>
              Add
            </button>
          </div>
          <p id={`${inputId}-link-hint`} className="composer-add-link-hint">
            With words, they become the link. Without, the address goes in as written.
          </p>
          {linkError ? (
            <p id={`${inputId}-link-error`} role="alert">
              {linkError}
            </p>
          ) : null}
        </div>
      ) : null}
      {pollOpen ? (
        <fieldset className="composer-poll">
          <legend>Poll choices</legend>
          <div className="composer-poll-options">
            {pollOptions.map((option, index) => (
              <div key={index} className="composer-poll-option">
                <label className="sr-only" htmlFor={`${inputId}-poll-${index}`}>Choice {index + 1}</label>
                <input
                  id={`${inputId}-poll-${index}`}
                  name="pollOption"
                  value={option}
                  required
                  maxLength={POLL_OPTION_INPUT_MAX}
                  placeholder={`Choice ${index + 1}`}
                  onChange={(event) => setPollOptions((current) => current.map((value, at) => at === index ? event.target.value : value))}
                />
                {pollOptions.length > 2 ? (
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label={`Remove choice ${index + 1}`}
                    onClick={() => setPollOptions((current) => current.filter((_, at) => at !== index))}
                  >
                    <CloseIcon size={17} />
                  </button>
                ) : null}
              </div>
            ))}
          </div>
          {pollOptions.length < POLL_OPTIONS_MAX ? (
            <button type="button" className="composer-poll-add" onClick={() => setPollOptions((current) => [...current, ''])}>
              <PlusIcon size={16} /> Add choice
            </button>
          ) : null}
          <div className="composer-poll-settings">
            <label>
              <span>Voting</span>
              <select key={results} name="pollMultiple" value={pollMultiple ? '1' : '0'} onChange={(event) => setPollMultiple(event.target.value === '1')}>
                <option value="0">Choose one</option>
                <option value="1">Choose more than one</option>
              </select>
            </label>
            <label>
              <span>Ends</span>
              <select key={results} name="pollExpiry" value={pollExpiry} onChange={(event) => setPollExpiry(event.target.value)}>
                <option value="1_day">In 1 day</option>
                <option value="3_days">In 3 days</option>
                <option value="7_days">In 7 days</option>
                <option value="30_days">In 30 days</option>
                <option value="never">Never</option>
              </select>
            </label>
          </div>
          <p>Votes and voter names are public. A submitted ballot cannot be changed.</p>
        </fieldset>
      ) : null}
      <div ref={toolbar} className="composer-toolbar">
        {offers.pictures ? (
          <>
            <button
              type="button"
              className="icon-btn composer-photo"
              aria-label={`Add images (up to ${MAX_IMAGES})`}
              title="Add images"
              disabled={images.drafts.length >= MAX_IMAGES || !!video.draft || !offers.pictureFiles}
              onClick={() => choose(IMAGE_TYPES)}
            >
              <ImageIcon size={20} />
              <span className="composer-photo-label">Photo</span>
            </button>
            <span ref={gifPanel} className="contents">
              <button
                ref={gifButton}
                type="button"
                className="icon-btn composer-photo"
                aria-label={offers.gifSearch ? 'Search GIFs' : `Add a GIF (the post can have up to ${MAX_IMAGES} pictures in all)`}
                aria-haspopup={offers.gifSearch ? 'dialog' : undefined}
                aria-expanded={offers.gifSearch ? gifOpen : undefined}
                title={offers.gifSearch ? 'Search for a GIF' : 'Add a GIF'}
                disabled={pending || images.drafts.length >= MAX_IMAGES || !!video.draft || !offers.pictureFiles}
                // The press does not move focus off the box.
                onMouseDown={offers.gifSearch ? (e) => e.preventDefault() : undefined}
                onPointerDown={gifPressedBy.onPointerDown}
                onKeyDown={gifPressedBy.onKeyDown}
                onClick={() => {
                  const focus = focusOnOpen(gifPressedBy.take())
                  if (!offers.gifSearch) return choose(['image/gif'])
                  if (gifOpen) return closeGifSearch()
                  setPickerFailed(null)
                  setGifByKeyboard(focus === 'picker')
                  if (focus === 'box') input.current?.focus({ preventScroll: true })
                  if (typing) setDismissed(typing.start)
                  setEmojiOpen(false)
                  setGifOpen(true)
                  setExpanded(true)
                }}
              >
                <GifIcon size={20} />
                <span className="composer-photo-label">GIF</span>
              </button>
              {gifOpen && offers.gifSearch && gifSearches.length > 0 ? (
                <PickerBoundary onError={gifFailed}>
                  <GifPicker
                    place={pickerPlace}
                    panel={gifDialog}
                    searches={gifSearches}
                    focusSearch={gifByKeyboard}
                    onPick={(picked, pointer, provider) => {
                      setGif({ provider, id: picked.id, description: picked.title, media: picked.media ?? null })
                      setGifOpen(false)
                      if (focusOnOpen(pointer) !== 'none') input.current?.focus({ preventScroll: true })
                    }}
                    onUpload={() => {
                      setGifOpen(false)
                      choose(['image/gif'])
                    }}
                    onScrolled={closeGifSearch}
                  />
                </PickerBoundary>
              ) : null}
            </span>
            {/* One hidden picker for both buttons; each says what it will offer before it opens. */}
            <input
              ref={picker}
              type="file"
              multiple
              className="sr-only"
              tabIndex={-1}
              aria-hidden="true"
              onChange={(e) => {
                const files = [...(e.target.files ?? [])]
                e.target.value = '' // so choosing the same file again still fires
                setExpanded(true)
                setTooMany(images.add(files) > 0)
              }}
            />
          </>
        ) : null}
        {videoLimits && offers.video ? (
          <>
            <button
              type="button"
              className="icon-btn composer-photo"
              aria-label={`Add a video (up to ${videoLimits.maxSeconds} seconds and ${limitSize(videoLimits.maxBytes)})`}
              title="Add a video"
              disabled={images.drafts.length > 0 || !!video.draft}
              onClick={() => videoPicker.current?.click()}
            >
              <VideoIcon size={20} />
              <span className="composer-photo-label">Video</span>
            </button>
            <input
              ref={videoPicker}
              type="file"
              accept="video/mp4,video/quicktime,video/webm"
              className="sr-only"
              tabIndex={-1}
              aria-hidden="true"
              onChange={(e) => {
                const file = e.target.files?.[0]
                e.target.value = ''
                if (!file) return
                setExpanded(true)
                void video.choose(file)
              }}
            />
          </>
        ) : null}
        {offers.poll ? (
          <button
            type="button"
            className="icon-btn composer-photo"
            aria-label="Poll"
            aria-pressed={pollOpen}
            onClick={() => {
              // The picker would cover the poll's choices.
              if (!pollOpen) closeEmoji()
              setPollOpen(!pollOpen)
              setExpanded(true)
            }}
          >
            <VoteIcon size={20} />
            <span className="composer-photo-label">Poll</span>
          </button>
        ) : null}
        <button
          type="button"
          className="icon-btn composer-photo"
          aria-expanded={linkOpen}
          aria-controls={`${inputId}-link-panel`}
          title="Add a link"
          disabled={pending}
          onClick={() => {
            if (linkOpen) return closeLink()
            openLink()
          }}
        >
          <LinkIcon size={20} />
          <span className="composer-photo-label">Link</span>
        </button>
        {/* In the page from its first paint, so the toolbar does not grow under the reader's
            finger when the scripts arrive (on a touch screen it is taller than the buttons
            beside it). It works once they have; without JavaScript it is hidden (globals.css). */}
        <button
          ref={emojiButton}
          type="button"
          className="icon-btn composer-photo composer-emoji"
          aria-label="Emoji"
          aria-haspopup="dialog"
          aria-expanded={emojiOpen}
          title="Add an emoji"
          disabled={pending}
          // The press does not move focus off the box.
          onMouseDown={(e) => e.preventDefault()}
          onPointerDown={emojiPressedBy.onPointerDown}
          onKeyDown={emojiPressedBy.onKeyDown}
          onClick={() => {
            const focus = focusOnOpen(emojiPressedBy.take())
            if (emojiOpen) return closeEmoji()
            setPickerFailed(null)
            setEmojiByKeyboard(focus === 'picker')
            if (focus === 'box') input.current?.focus({ preventScroll: true })
            // The list of members to mention gives way to the picker.
            if (typing) setDismissed(typing.start)
            setGifOpen(false)
            setEmojiOpen(true)
            setExpanded(true)
          }}
        >
          <SmileIcon size={20} />
          <span className="composer-photo-label">Emoji</span>
        </button>
        {emojiOpen ? <PickerBoundary onError={emojiFailed}><EmojiPicker place={pickerPlace} panel={emojiPanel} focusSearch={emojiByKeyboard} onPick={pickEmoji} onExit={leaveEmoji} onScrolled={closeEmoji} /></PickerBoundary> : null}
        {edit ? null : choices?.length ? (
          <label className="composer-audience">
            <PeopleIcon size={18} />
            <span className="sr-only">Post to</span>
            <select
              key={results}
              name="community"
              value={audience}
              onChange={(e) => { setAudience(e.target.value); setAnnounce(false) }}
              className="min-w-0 max-w-36 rounded-lg bg-transparent py-1 text-xs font-medium text-muted"
            >
              <option value="">Public · Everyone</option>
              {choices.map((c) => (
                <option key={c.slug} value={c.slug}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
        ) : circle ? (
          <span className="composer-audience">
            <LockIcon size={16} />
            This circle
          </span>
        ) : (
          <span className="composer-audience">
            <Globe size={16} aria-hidden="true" />
            {community ? 'This community' : 'Public'}
          </span>
        )}
        {!replyTo && replyControls ? (
          <label className="composer-audience">
            <BubbleIcon size={16} />
            <span className="sr-only">Who can reply</span>
            <select key={results} value={replyAudience} onChange={(event) => setReplyAudience(event.target.value as ReplyAudience)}>
              {replyAudiences.map((choice) => (
                <option key={choice} value={choice}>{REPLY_AUDIENCE_CHOICE[choice]}</option>
              ))}
            </select>
          </label>
        ) : null}
        {active ? (
          <span className={`composer-count text-xs tabular-nums ${left < 0 ? 'text-danger' : 'text-muted'}`}>
            <span aria-hidden="true">{left < 0 ? `${-left} over` : `${left} left`}</span>
            {/* Spoken only near the limit, so screen readers are not read a number per keystroke. */}
            <span role="status" className="sr-only">
              {left <= 20 ? (left < 0 ? `${-left} characters over the limit` : `${left} characters left`) : ''}
            </span>
          </span>
        ) : null}
        <button
          type="submit"
          disabled={pending || left < 0 || (live && empty) || waiting || !pollReady || editWaits}
          className="btn btn-primary btn-sm composer-submit"
        >
          {edit ? (pending ? 'Saving…' : 'Save') : pending ? 'Posting…' : replyTo ? 'Reply' : announcing ? 'Post and notify' : 'Post'}
        </button>
      </div>

      <p id={privacyId} className="composer-privacy">
        {edit
          ? `${circle ? `Everyone in ${circle.name}` : 'Everyone'} will see that this post was edited, and can read what it said before.`
          : circle
          ? circleComposerText(circle.name, replyTo ? 'reply' : story ? 'update' : 'post')
          : `${replyTo ? 'Replies' : story ? 'Updates' : 'Posts'} are public. Anyone can see and copy them.`}
        {!replyTo && replyAudience !== 'everyone' ? ' This post limits who may join its replies.' : ''}
        {announcing ? ' Every member of this community will be notified. A community can do this once a day.' : ''}
      </p>
      <p role="alert" className="mt-1 text-sm text-danger empty:hidden">
        {tooMany ? `A post can have up to ${MAX_IMAGES} images. The rest were left out.` : pickerFailed ? `Could not load ${pickerFailed === 'gif' ? 'GIFs' : 'emoji'}. Try again.` : state.error}
      </p>
      {/* An update shows up in the story right above the box, so this is only said aloud. */}
      {story && state.postId ? <p key={state.postedAt} role="status" className="sr-only">Update posted.</p> : null}
      {submitAction && state.postId ? (
        <p role="status" className="composer-posted">
          Reply posted. <Link prefetch={false} href={postedHref(state.postId)}>View reply</Link>
        </p>
      ) : null}
    </form>
  )
  return portalTarget ? createPortal(content, portalTarget) : content
}

const VIDEO_STATUS: Record<VideoDraft['status'], string> = {
  asking: '',
  uploading: 'Uploading…',
  processing: 'Processing. This can take a few minutes for a long or 4K video; you can post when it is ready.',
  ready: 'Ready',
  held: '',
  rejected: '',
  failed: '',
}

/**
 * The member's own clip, played from their device while it uploads (ADR 0021 section 6), so they
 * can check it is the right one before posting. Where this browser cannot play it (HEVC on some
 * desktop browsers) it says so, and shows the worker's poster once the video is ready. A preview
 * that fails changes nothing else: the upload goes on, and the video can still be posted.
 */
function VideoPreview({ draft }: { draft: VideoDraft }) {
  const [unplayable, setUnplayable] = useState(false)
  const [ratio, setRatio] = useState<number | null>(null)
  const player = useRef<HTMLVideoElement>(null)
  const playing = useOneVideo(player, !unplayable)
  if (unplayable) {
    if (draft.video) return <PostVideo video={draft.video} />
    const coming = draft.status === 'uploading' || draft.status === 'processing'
    return (
      <p className="composer-video-note">
        This browser cannot play this video, so there is no preview.{coming ? ' A still from it will show here once it is ready.' : ''}
      </p>
    )
  }
  return (
    // At most 320px tall: a tall clip is narrowed to fit rather than shown as a black band.
    <div className="composer-video-preview" style={ratio ? { aspectRatio: ratio, maxWidth: `${Math.round(320 * ratio)}px` } : undefined}>
      <VideoPlayer player={player}>
        <video
          ref={player}
          src={draft.preview ?? undefined}
          playsInline
          preload="metadata"
          aria-label={`Preview of ${draft.name}`}
          onPlay={playing}
          onLoadedMetadata={(e) => {
            const { videoWidth: width, videoHeight: height } = e.currentTarget
            // No picture (a codec this browser lacks, with sound it can play) counts as no preview.
            if (width && height) setRatio(Math.min(Math.max(width / height, 9 / 16), 2))
            else setUnplayable(true)
          }}
          onError={() => setUnplayable(true)}
        />
      </VideoPlayer>
    </div>
  )
}

/** The video being attached: its preview, name, upload progress, description, and what went wrong if it did. */
function VideoRow({
  draft,
  onRemove,
  onRetry,
  onSend,
  onDescribe,
}: {
  draft: VideoDraft
  onRemove: () => void
  onRetry: () => void
  onSend: () => void
  onDescribe: (description: string) => void
}) {
  const id = useId()
  const sending = draft.status === 'uploading'
  return (
    <li className="composer-video">
      <div className="min-w-0 flex-1">
        {draft.preview ? <VideoPreview key={draft.preview} draft={draft} /> : null}
        <p className="truncate text-sm font-medium">{draft.name}</p>
        {sending ? <progress value={Math.round(draft.progress * 100)} max={100} aria-label={`Uploading ${draft.name}`} /> : null}
        <label htmlFor={id} className="sr-only">Describe this video</label>
        <input
          id={id}
          name={draft.status === 'ready' ? 'videoDescription' : undefined}
          value={draft.description}
          onChange={(e) => onDescribe(e.target.value)}
          maxLength={1000}
          placeholder="Describe this video, and what is said in it (optional)"
          className="field field-sm mt-2"
        />
        {draft.status === 'ready' && draft.mediaId ? <input type="hidden" name="video" value={draft.mediaId} /> : null}
        {draft.status === 'asking' ? (
          <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
            <p role="status">{draft.question}</p>
            <button type="button" className="btn btn-primary btn-sm" onClick={onSend}>Send video</button>
          </div>
        ) : draft.error ? (
          <p role="alert" className="mt-1 text-xs text-danger">
            {draft.error}{' '}
            {draft.canRetry ? <button type="button" className="underline" onClick={onRetry}>Continue upload</button> : null}
          </p>
        ) : (
          <p role="status" className="mt-1 text-xs text-muted empty:hidden">
            {sending ? `${Math.round(draft.progress * 100)}% sent` : VIDEO_STATUS[draft.status]}
          </p>
        )}
      </div>
      <button type="button" className="icon-btn -mr-1" aria-label="Remove video" onClick={onRemove}>
        <CloseIcon size={18} />
      </button>
    </li>
  )
}

const STATUS: Record<ImageDraft['status'], string> = {
  uploading: 'Uploading…',
  processing: 'Processing…',
  ready: '',
  failed: '',
}

/** One attached image: its preview, its description, and how its upload is going. */
function DraftRow({
  draft,
  index,
  onRemove,
  onDescribe,
}: {
  draft: ImageDraft
  index: number
  onRemove: () => void
  onDescribe: (alt: string) => void
}) {
  const id = `alt-${draft.key}`
  return (
    <li className="composer-image">
      {/* eslint-disable-next-line @next/next/no-img-element -- a local preview of the member's own file */}
      <img src={draft.preview} alt="" className={`composer-thumb ${draft.status === 'ready' ? '' : 'is-busy'}`} />
      <div className="min-w-0 flex-1">
        <label htmlFor={id} className="sr-only">
          Description of {draft.gif ? 'GIF' : 'image'} {index + 1}
        </label>
        <input
          id={id}
          // Named only once the upload exists, so the server can match it to the image.
          name={draft.mediaId ? `alt-${draft.mediaId}` : undefined}
          value={draft.alt}
          onChange={(e) => onDescribe(e.target.value)}
          maxLength={1000}
          placeholder={`Describe this ${draft.gif ? 'GIF' : 'image'} (optional)`}
          className="field field-sm"
        />
        {draft.status === 'ready' && draft.mediaId ? <input type="hidden" name="image" value={draft.mediaId} /> : null}
        {draft.error ? (
          <p role="alert" className="mt-1 text-xs text-danger">
            {draft.error}
          </p>
        ) : (
          <p role="status" className="mt-1 text-xs text-muted empty:hidden">
            {STATUS[draft.status]}
          </p>
        )}
      </div>
      <button type="button" className="icon-btn -mr-1" aria-label={`Remove ${draft.gif ? 'GIF' : 'image'} ${index + 1}`} onClick={onRemove}>
        <CloseIcon size={18} />
      </button>
    </li>
  )
}

type PickedGif = { provider: GifProvider; id: string; description: string; media: GifMedia | null }

/** The GIF picked from a provider: a preview from the provider, its description, and a way to take it off. */
function GifRow({ gif, onRemove, onDescribe }: { gif: PickedGif; onRemove: () => void; onDescribe: (description: string) => void }) {
  const id = useId()
  const { playing, toggle } = useGif()
  const media = gif.provider.media?.(gif.id) ?? gif.media
  return (
    <li className="composer-image">
      {/* eslint-disable-next-line @next/next/no-img-element -- the member's pick, loaded from the provider by their browser */}
      {media ? <img src={gifSource(media, playing)} alt="" className="composer-thumb" referrerPolicy="no-referrer" /> : null}
      <div className="min-w-0 flex-1">
        <label htmlFor={id} className="sr-only">Description of GIF</label>
        <input
          id={id}
          name="gifDescription"
          value={gif.description}
          onChange={(e) => onDescribe(e.target.value)}
          maxLength={1000}
          placeholder="Describe this GIF (optional)"
          className="field field-sm"
        />
        <div className="mt-1 flex items-center gap-2">
          {media ? <GifToggle playing={playing} onToggle={toggle} className="composer-gif-toggle" /> : null}
          <p className="gif-attrib">{gif.provider.attribution}</p>
        </div>
      </div>
      <button type="button" className="icon-btn -mr-1" aria-label="Remove GIF" onClick={onRemove}>
        <CloseIcon size={18} />
      </button>
    </li>
  )
}
