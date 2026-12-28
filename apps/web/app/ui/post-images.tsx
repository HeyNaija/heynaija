'use client'

import { type CSSProperties, type ReactNode, useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { PostImage } from '@/lib/api'
import { mediaRow, pictureShape } from '@/lib/media-row'
import { CloseIcon, NextIcon, PreviousIcon } from './icons'
import { GifToggle, useGif, useReducedMotion } from './use-gif'

/**
 * A post's images. One image keeps its own shape (within limits); two to four sit in a
 * row the reader slides, as on X (lib/media-row.ts), or side by side when two fit.
 * Tapping one opens it full screen in a viewer; without JavaScript, or with a modifier
 * key held, the link opens the large image itself.
 */
export function PostImages({ images, compact = false, saver = false }: { images: PostImage[]; compact?: boolean; saver?: boolean }) {
  const [open, setOpen] = useState<number | null>(null)
  const track = useRef<HTMLDivElement>(null)
  const ahead = useNear(track)
  if (images.length === 0) return null
  const single = images.length === 1
  const row = single ? null : mediaRow(images)
  // One photo keeps its shape, narrower when tall (globals.css caps the height); only
  // shapes beyond 9:16 or 2:1 are cropped to the middle.
  const ratio = row?.ratio ?? pictureShape(images[0]!)
  const tiles = images.map((image, i) => (
    <Tile
      key={image.src}
      image={image}
      label={`View ${image.animated ? 'GIF' : 'image'} ${i + 1} of ${images.length}${image.alt.trim() ? `: ${image.alt.trim()}` : ''}`}
      // In a row, phones take the small file whatever their screen: up to four pictures load, on whatever data the reader has.
      sizes={row ? `(max-width: 640px) 50vw, ${Math.round(row.shares[i]! * 560)}px` : '(max-width: 640px) 100vw, 560px'}
      shape={row?.shapes[i]}
      eager={ahead}
      saver={saver}
      onOpen={() => setOpen(i)}
    />
  ))
  const classes = `post-images ${compact ? 'is-compact' : ''} ${row ? `is-${row.kind}` : ''}`

  return (
    <>
      <div className={classes} data-count={images.length} style={{ aspectRatio: ratio, '--ratio': ratio } as CSSProperties}>
        {row?.kind === 'slide' ? <Slider track={track}>{tiles}</Slider> : tiles}
      </div>
      {/* Keep the top-layer viewer outside feed cards and their layout/interaction styles. */}
      {open !== null
        ? createPortal(
            <ImageViewer
              images={images}
              start={open}
              saver={saver}
              onClose={(last) => {
                setOpen(null)
                // The row is left at the picture the reader was looking at.
                show(track.current, last, 'instant')
              }}
            />,
            document.body,
          )
        : null}
    </>
  )
}

/** Slides `track` to its picture number `i`, in the middle where there is room. */
function show(track: HTMLElement | null, i: number, behavior: ScrollBehavior) {
  const tile = track?.children[i]
  if (!track || !(tile instanceof HTMLElement)) return
  track.scrollTo({ left: tile.offsetLeft - (track.clientWidth - tile.offsetWidth) / 2, behavior })
}

/**
 * Whether the row has come near the screen. Its pictures past the edge load then, with
 * the first: left to itself a browser waits until each is slid into view, and shows a gap.
 */
function useNear(track: React.RefObject<HTMLElement | null>): boolean {
  const [near, setNear] = useState(false)
  useEffect(() => {
    if (!track.current) return
    const watch = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return
        setNear(true)
        watch.disconnect()
      },
      { rootMargin: '300px 0px' },
    )
    watch.observe(track.current)
    return () => watch.disconnect()
  }, [track])
  return near
}

/**
 * The row that slides: the browser's own sideways scrolling, so it works by touch,
 * trackpad and keyboard, and without JavaScript. A mouse also gets a button at each end
 * while there is more that way. They are hidden from assistive tech and the Tab order,
 * where every picture is a link of its own that slides into view when it is reached.
 */
function Slider({ track, children }: { track: React.RefObject<HTMLDivElement | null>; children: ReactNode }) {
  const [ends, setEnds] = useState({ start: true, end: false })
  const read = useCallback(() => {
    const row = track.current
    if (!row) return
    const start = row.scrollLeft <= 1
    const end = row.scrollLeft + row.clientWidth >= row.scrollWidth - 1
    setEnds((was) => (was.start === start && was.end === end ? was : { start, end }))
  }, [track])
  useEffect(() => {
    if (!track.current) return
    // A wide post, as on a tablet, may hold the whole row: then there is nowhere to slide to.
    const watch = new ResizeObserver(read)
    watch.observe(track.current)
    return () => watch.disconnect()
  }, [read, track])

  const go = (step: 1 | -1) => {
    const row = track.current
    if (!row) return
    const middle = row.scrollLeft + row.clientWidth / 2
    const tiles = [...row.children] as HTMLElement[]
    const centres = tiles.map((tile) => tile.offsetLeft + tile.offsetWidth / 2)
    // The next picture whose middle is past the row's own; at either end, the last one that way.
    const next = step === 1 ? centres.findIndex((centre) => centre > middle + 1) : centres.findLastIndex((centre) => centre < middle - 1)
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    show(row, next === -1 ? (step === 1 ? tiles.length - 1 : 0) : next, still ? 'instant' : 'smooth')
  }

  return (
    <>
      <div
        ref={track}
        className="post-images-track"
        onScroll={read}
        onFocus={(e) => {
          // Reached with the keyboard, a picture comes into full view; a browser leaves one that is half in view where it is.
          if (!e.target.matches(':focus-visible')) return
          const i = [...e.currentTarget.children].findIndex((tile) => tile.contains(e.target))
          if (i >= 0) show(e.currentTarget, i, 'instant')
        }}
      >
        {children}
      </div>
      <button type="button" className="post-images-btn is-prev" tabIndex={-1} aria-hidden="true" hidden={ends.start} onClick={() => go(-1)}>
        <PreviousIcon size={20} />
      </button>
      <button type="button" className="post-images-btn is-next" tabIndex={-1} aria-hidden="true" hidden={ends.end} onClick={() => go(1)}>
        <NextIcon size={20} />
      </button>
    </>
  )
}

/** One image in the post; a GIF has a pause button beside its link, since a button cannot sit inside one. */
function Tile({ image, label, sizes, shape, eager, saver, onOpen }: {
  image: PostImage
  label: string
  sizes: string
  /** Its width over its height, in a row; a picture on its own fills its frame. */
  shape?: number
  eager: boolean
  saver: boolean
  onOpen: () => void
}) {
  const { playing, toggle } = useGif()
  // Saving data: nothing is fetched until the reader taps. Without JavaScript the
  // placeholder is a plain link to the small version, so it still works. The tap
  // is the reader's own choice, so a GIF then plays as it would for anyone else.
  const [loaded, setLoaded] = useState(false)
  const still = image.animated && !playing
  const style = shape ? ({ '--shape': shape } as CSSProperties) : undefined
  if (saver && !loaded) {
    const kind = image.animated ? 'GIF' : 'image'
    return (
      <a
        href={`${image.src}/640.webp`}
        target="_blank"
        rel="noopener"
        className="post-image media-held"
        style={style}
        // The name starts with the visible words (WCAG 2.5.3 Label in Name).
        aria-label={`Tap to load ${label.replace(/^View /, '')}`}
        onClick={(e) => {
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return
          e.preventDefault()
          setLoaded(true)
        }}
      >
        <span className="media-held-label">{`Tap to load ${kind}`}</span>
        {image.alt.trim() ? <span className="media-held-alt">{image.alt.trim()}</span> : null}
      </a>
    )
  }
  const link = (
    <a
      href={`${image.src}/1600.webp`}
      target="_blank"
      rel="noopener"
      className={image.animated ? 'post-image-link' : 'post-image'}
      style={image.animated ? undefined : style}
      aria-label={label}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return
        e.preventDefault()
        onOpen()
      }}
    >
      {/* eslint-disable-next-line @next/next/no-img-element -- already resized to the sizes we need */}
      <img
        src={`${image.src}/${still ? 'still' : '640'}.webp`}
        srcSet={still || saver ? undefined : `${image.src}/640.webp 640w, ${image.src}/1600.webp 1600w`}
        sizes={sizes}
        alt={image.alt}
        width={image.width}
        height={image.height}
        loading={eager ? 'eager' : 'lazy'}
        decoding="async"
      />
    </a>
  )
  if (!image.animated) return link
  return (
    <div className="post-image is-animated" style={style}>
      {link}
      <GifToggle playing={playing} onToggle={toggle} />
    </div>
  )
}

/**
 * Full-screen viewer on a native modal <dialog>: it traps focus, closes on Escape,
 * and hands focus back to the image that opened it. Arrow keys and swipes move
 * between images.
 */
function ImageViewer({ images, start, saver, onClose }: { images: PostImage[]; start: number; saver: boolean; onClose: (last: number) => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [index, setIndex] = useState(start)
  const swipeFrom = useRef<{ x: number; y: number; id: number } | null>(null)
  const swiped = useRef(false)
  const many = images.length > 1
  const image = images[index]!
  const reduced = useReducedMotion()
  // Chosen per GIF, so pausing one does not pause the next.
  const [chosen, setChosen] = useState<Record<string, boolean>>({})
  const playing = chosen[image.src] ?? (!reduced && !saver)
  const go = (step: number) => setIndex((i) => (i + step + images.length) % images.length)

  // No cleanup: removing the element closes the dialog, while calling close()
  // would fire `close` and shut a viewer that development mode had just reopened.
  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal()
  }, [])

  return (
    // The dialog's own `close` event covers Escape and the close button alike.
    <dialog
      ref={dialog}
      className="image-viewer"
      aria-label={many ? `Image ${index + 1} of ${images.length}` : 'Image'}
      onClose={() => onClose(index)}
      onKeyDown={(e) => {
        if (!many) return
        if (e.key === 'ArrowLeft') go(-1)
        if (e.key === 'ArrowRight') go(1)
      }}
      onClick={(e) => {
        if (swiped.current) {
          swiped.current = false
          return
        }
        // A tap on the dark area around the image closes it.
        if (e.target === e.currentTarget || (e.target as HTMLElement).classList.contains('image-viewer-stage')) {
          dialog.current?.close()
        }
      }}
    >
      <div
        className="image-viewer-stage"
        onPointerDown={(e) => {
          if (!many || !e.isPrimary || e.button !== 0) return
          swiped.current = false
          swipeFrom.current = { x: e.clientX, y: e.clientY, id: e.pointerId }
        }}
        onPointerUp={(e) => {
          const from = swipeFrom.current
          swipeFrom.current = null
          if (!from || from.id !== e.pointerId) return
          const dx = e.clientX - from.x
          const dy = e.clientY - from.y
          if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) {
            // Prevent the click following a swipe from closing the backdrop.
            swiped.current = true
            e.preventDefault()
            go(dx < 0 ? 1 : -1)
          }
        }}
        onPointerCancel={() => { swipeFrom.current = null }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- the stored large version */}
        <img
          key={image.src}
          src={image.animated && !playing ? `${image.src}/still.webp` : `${image.src}/1600.webp`}
          alt={image.alt}
          width={image.width}
          height={image.height}
          draggable={false}
        />
      </div>

      <div className="image-viewer-bar">
        {many ? (
          <span className="tabular-nums" aria-hidden="true">
            {index + 1} / {images.length}
          </span>
        ) : null}
        {image.animated ? (
          <GifToggle playing={playing} onToggle={() => setChosen((all) => ({ ...all, [image.src]: !playing }))} className="is-viewer" />
        ) : null}
        {image.alt ? <p className="image-viewer-caption">{image.alt}</p> : null}
      </div>

      <button type="button" className="image-viewer-btn is-close" aria-label="Close" autoFocus onClick={() => dialog.current?.close()}>
        <CloseIcon size={22} />
      </button>
      {many ? (
        <>
          <button type="button" className="image-viewer-btn is-prev" aria-label="Previous image" onClick={() => go(-1)}>
            <PreviousIcon size={24} />
          </button>
          <button type="button" className="image-viewer-btn is-next" aria-label="Next image" onClick={() => go(1)}>
            <NextIcon size={24} />
          </button>
        </>
      ) : null}
    </dialog>
  )
}
