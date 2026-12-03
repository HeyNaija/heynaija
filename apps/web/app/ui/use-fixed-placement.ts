'use client'

import { type RefObject, useLayoutEffect, useRef } from 'react'
import { boxCap, freeSpan, placeList, roomBeside } from '@/lib/placement'

const GAP = 4
const EDGE = 8
// The phone's top bar and bottom tabs paint over a list placed under them, so a list keeps clear of them.
const BARS = '.square-topbar, .square-bottom-nav'
// A search box and three rows of emoji: a list placed beside the box gets at least this much.
const USABLE = 36 + 3 * 44
// A search box, one row and the panel's padding: less than this beside the box and toolbar, and the list covers the toolbar instead.
const FEWEST = 36 + 44 + 24
// Keys that scroll the page when focus is not in something that takes them.
const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '])
// A scroll this soon after a wheel, a finger or pen dragged, or one of those keys is the member's own.
const GESTURE_MS = 500
// How far a finger or pen goes from where it went down before it is a drag: a tap wobbles a few px, and the keyboard it
// opens scrolls the page with no drag at all. Browsers start a touch scroll at about 10 (iOS) to 15px (Chromium).
const SLOP = 10

type Span = { top: number; bottom: number }

/** Where a composer's picker goes: under or over `anchor` (the toolbar), never over `clear` (the writing row), following `frame` (the form) as it grows; `box` gives up height when there is no room. */
export type PickerPlace = {
  anchor: RefObject<HTMLElement | null>
  clear: RefObject<HTMLElement | null>
  frame: RefObject<HTMLElement | null>
  box: RefObject<HTMLTextAreaElement | null>
}

/** The emoji and GIF pickers' placement: held to the side they opened on while only their content changes. The member scrolling the page calls `onScrolled`, which closes them. */
export function usePickerPlacement(place: PickerPlace, panel: RefObject<HTMLElement | null>, size: { tallest: number; widest: number }, onScrolled: () => void) {
  useFixedPlacement(place.anchor, panel, true, { ...size, clear: place.clear, frame: place.frame, box: place.box, keepSide: true, onScrolled })
}

/** The height of one line of `box`, with its padding and border, or its min-height if that is more. */
function oneLine(box: HTMLTextAreaElement) {
  const style = getComputedStyle(box)
  const px = (value: string) => parseFloat(value) || 0
  const line = px(style.lineHeight) || px(style.fontSize) * 1.2
  return Math.max(px(style.minHeight), line + px(style.paddingTop) + px(style.paddingBottom) + px(style.borderTopWidth) + px(style.borderBottomWidth))
}

/** Where the row with the caret ends in `box`'s content, its bottom padding included, measured on a copy laid out with the text before the caret. */
function caretEnd(box: HTMLTextAreaElement) {
  const copy = box.cloneNode() as HTMLTextAreaElement
  copy.style.cssText = `position:absolute;visibility:hidden;height:0;min-height:0;max-height:none;width:${box.offsetWidth}px`
  copy.value = box.value.slice(0, box.selectionEnd)
  box.parentNode?.appendChild(copy)
  const end = copy.scrollHeight
  copy.remove()
  return end
}

/** Whether `box` shows the row with its caret. */
function showsCaret(box: HTMLTextAreaElement) {
  const style = getComputedStyle(box)
  const bottom = caretEnd(box) - (parseFloat(style.paddingBottom) || 0)
  const line = parseFloat(style.lineHeight) || 20
  return bottom - line >= box.scrollTop - 1 && bottom <= box.scrollTop + box.clientHeight + 1
}

/** Scrolls `box` so the row with its caret is in view. */
function showCaret(box: HTMLTextAreaElement) {
  const end = caretEnd(box)
  const line = parseFloat(getComputedStyle(box).lineHeight) || 20
  if (end > box.scrollTop + box.clientHeight) box.scrollTop = end - box.clientHeight
  else if (end - line < box.scrollTop) box.scrollTop = Math.max(0, end - line - parseFloat(getComputedStyle(box).paddingTop))
}

/**
 * Places a `position: fixed` list next to `anchor` while `open`: below it if it
 * fits in what the window shows (the on-screen keyboard taken off), otherwise
 * on whichever side has more room, clear of the phone's top bar and bottom tabs. Fixed to the window, so a scrolling bar
 * around the anchor, like the phone reply bar, cannot clip it. Follows the
 * anchor as the page scrolls, the window or keyboard changes, or it, the list, `clear` or `frame` changes size.
 *
 * `clear` is what sits above the anchor and must stay in view, like the box a picker
 * writes into: the list goes above it or below the anchor, never over either. Where
 * neither side leaves the list `USABLE` room, `box` (the textarea in `clear`) is capped
 * and scrolled to its caret until there is, or down to one line for a shorter list; where
 * even that leaves too little, the list may cover the anchor but still not the box. With `keepSide` the list stays on
 * the side it opened on while that leaves it room and only sizes change (its own content,
 * the composer growing); a change in the window or keyboard chooses again.
 *
 * The cap is worked out afresh, for where the composer is then, when the list opens and
 * when the window, the keyboard or the composer changes size. With `onScrolled` a scroll
 * of the page by the member never changes the box: it calls `onScrolled`, which closes the
 * list, and the box is whole again. A scroll the member did not make (a script, the
 * browser bringing focus or the caret into view) fits the box and places the list afresh,
 * as a resize does. Without it the list follows every scroll. A box its reader scrolled
 * away from the caret stays where they left it; only a box that showed its caret is kept showing it.
 */
export function useFixedPlacement(
  anchor: RefObject<HTMLElement | null>,
  list: RefObject<HTMLElement | null>,
  open: boolean,
  { tallest = 320, widest = 320, clear, frame, box, keepSide = false, onScrolled }: { tallest?: number; widest?: number; clear?: RefObject<HTMLElement | null>; frame?: RefObject<HTMLElement | null>; box?: RefObject<HTMLTextAreaElement | null>; keepSide?: boolean; onScrolled?: () => void } = {},
) {
  const scrolled = useRef(onScrolled)
  useLayoutEffect(() => {
    scrolled.current = onScrolled
  })
  const closes = onScrolled !== undefined
  useLayoutEffect(() => {
    if (!open) return
    let side: 'up' | 'down' | undefined
    let capped: number | null = null
    const textarea = box?.current ?? null
    const measure = () => {
      const view = window.visualViewport
      const offset = view?.offsetTop ?? 0
      const bars = [...document.querySelectorAll(BARS)].map((bar) => bar.getBoundingClientRect())
      const span = freeSpan({ top: offset, bottom: offset + (view?.height ?? window.innerHeight) }, bars, EDGE)
      const at = anchor.current!.getBoundingClientRect()
      const row = clear?.current?.getBoundingClientRect()
      const whole: Span = row ? { top: Math.min(at.top, row.top), bottom: Math.max(at.bottom, row.bottom) } : at
      return { span, at, whole, row: row ?? at }
    }
    // Caps the box so the list has room beside the box and toolbar: USABLE if it can (on `on`, if that side can give it),
    // at least FEWEST with the box at one line, or failing that room beside the box alone. Says which to keep clear.
    const fitBox = (on?: 'up' | 'down'): 'whole' | 'row' => {
      if (!textarea) return 'whole'
      const scrolled = textarea.scrollTop
      // A first cap brings the caret's row into view. A later one keeps it in view only if the box showed it.
      const follow = capped === null || showsCaret(textarea)
      textarea.style.maxHeight = ''
      const full = measure()
      let keep: 'whole' | 'row' = 'whole'
      let cap: number | null = null
      if (roomBeside(full.whole, full.span, GAP, on) < USABLE) {
        const height = textarea.offsetHeight
        const smallest = oneLine(textarea)
        textarea.style.maxHeight = `${smallest}px`
        const least = measure()
        const fitsOn = (part: 'whole' | 'row', side?: 'up' | 'down') => boxCap({ least: USABLE, height, smallest, room: roomBeside(full[part], full.span, GAP, side), roomAtSmallest: roomBeside(least[part], least.span, GAP, side) })
        const fits = (part: 'whole' | 'row') => {
          const held = on ? fitsOn(part, on) : undefined
          return held === undefined ? fitsOn(part) : held
        }
        const whole = fits('whole')
        if (whole !== undefined) cap = whole
        else if (roomBeside(least.whole, least.span, GAP) >= FEWEST) cap = smallest
        else {
          keep = 'row'
          const row = fits('row')
          cap = row === undefined ? smallest : row
        }
      }
      textarea.style.maxHeight = cap === null ? '' : `${cap}px`
      textarea.scrollTop = scrolled
      if (cap !== null && cap !== capped && follow) showCaret(textarea)
      capped = cap
      return keep
    }
    let keepClear: 'whole' | 'row' = 'whole'
    const place = (choose: boolean) => {
      const el = list.current
      if (!el || !anchor.current) return
      const { span, at, whole, row } = measure()
      const part = keepClear === 'whole' ? whole : row
      const { down, maxHeight } = placeList({ anchor: part, span, gap: GAP, tallest, content: el.scrollHeight, side: keepSide && !choose ? side : undefined, least: USABLE })
      side = down ? 'down' : 'up'
      el.style.left = `${at.left}px`
      el.style.width = `${Math.min(widest, at.width)}px`
      el.style.maxHeight = `${maxHeight}px`
      el.style.top = down ? `${part.bottom + GAP}px` : 'auto'
      el.style.bottom = down ? 'auto' : `${document.documentElement.clientHeight - part.top + GAP}px`
    }
    // Fits the box again, then places the list. A list held to its side keeps it while only sizes change.
    const fit = (choose: boolean) => {
      if (!list.current || !anchor.current) return
      keepClear = fitBox(keepSide && !choose ? side : undefined)
      place(choose)
    }
    const refit = () => fit(true)
    refit()
    let gestureAt = -Infinity
    const gesture = () => {
      gestureAt = performance.now()
    }
    const inList = (target: EventTarget | null) => target instanceof Node && !!list.current?.contains(target)
    // Whether `target` is in a part of the list that scrolls itself (the emoji grid, the GIF results): a drag there scrolls
    // that part, not the page. Elsewhere in the list (its search, its edges) a drag scrolls the page like one anywhere else.
    const inListScroller = (target: EventTarget | null) => {
      for (let el = target instanceof Element ? target : null; el && el !== list.current && inList(el); el = el.parentElement) {
        if (/auto|scroll/.test(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight) return true
      }
      return false
    }
    // Where a finger or pen is on the screen: `clientX`/`clientY` are measured from the layout viewport, which on a zoomed
    // page stands still while the visual viewport pans under the finger, so a slow drag there barely moves them. Measured
    // from the visual viewport and scaled by its zoom, the point moves as the finger does, whatever the page does under it.
    const onScreen = ({ clientX, clientY }: { clientX: number; clientY: number }) => {
      const view = window.visualViewport
      return view ? { x: (clientX - view.offsetLeft) * view.scale, y: (clientY - view.offsetTop) * view.scale } : { x: clientX, y: clientY }
    }
    // Where the finger or pen went down; none when it went down in a part of the list that scrolls itself.
    let down: { x: number; y: number } | null = null
    const press = (at: { x: number; y: number }, target: EventTarget | null) => {
      down = inListScroller(target) ? null : at
    }
    const drag = ({ x, y }: { x: number; y: number }) => {
      if (down && Math.hypot(x - down.x, y - down.y) > SLOP) gesture()
    }
    const onPointerDown = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse') press(onScreen(e), e.target)
    }
    const onPointer = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse' && e.buttons) drag(onScreen(e))
    }
    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 1) press(onScreen(e.touches[0]), e.target)
    }
    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length) drag(onScreen(e.touches[0]))
    }
    const onKey = (e: KeyboardEvent) => {
      const at = e.target instanceof Element ? e.target : null
      if (SCROLL_KEYS.has(e.key) && !at?.closest('input, textarea, select, [contenteditable]') && !inList(at)) gesture()
    }
    // The list's own scroll and the box's are not the page's. The visual viewport's scroll has no Node for a target, and
    // a list with no box has no textarea: both are null, and that scroll is the page's.
    const onScroll = (e: Event) => {
      const target = e.target instanceof Node ? e.target : null
      if (target && (list.current?.contains(target) || target === textarea)) return
      if (!closes) return place(true)
      if (performance.now() - gestureAt < GESTURE_MS) scrolled.current?.()
      else refit()
    }
    // The list's own content changing (a search narrowing it) only moves the list.
    const resized = new ResizeObserver((entries) => {
      if (entries.some((entry) => entry.target !== list.current)) fit(false)
      else place(false)
    })
    for (const el of [anchor.current, list.current, clear?.current, frame?.current]) if (el) resized.observe(el)
    const passive = { capture: true, passive: true }
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', refit)
    window.visualViewport?.addEventListener('resize', refit)
    window.visualViewport?.addEventListener('scroll', onScroll)
    if (closes) {
      window.addEventListener('wheel', gesture, passive)
      window.addEventListener('touchstart', onTouchStart, passive)
      window.addEventListener('touchmove', onTouchMove, passive)
      window.addEventListener('pointerdown', onPointerDown, passive)
      window.addEventListener('pointermove', onPointer, passive)
      window.addEventListener('keydown', onKey, true)
    }
    return () => {
      resized.disconnect()
      if (textarea) textarea.style.maxHeight = ''
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', refit)
      window.visualViewport?.removeEventListener('resize', refit)
      window.visualViewport?.removeEventListener('scroll', onScroll)
      window.removeEventListener('wheel', gesture, passive)
      window.removeEventListener('touchstart', onTouchStart, passive)
      window.removeEventListener('touchmove', onTouchMove, passive)
      window.removeEventListener('pointerdown', onPointerDown, passive)
      window.removeEventListener('pointermove', onPointer, passive)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [anchor, list, open, tallest, widest, clear, frame, box, keepSide, closes])
}
