'use client'

import { type ReactNode, useEffect, useRef } from 'react'
import { useFormStatus } from 'react-dom'
import { SearchIcon } from '../icons'

// The search on Find your set (docs/adr/0055): its button, and the heading of its answer.

/** Search, dimmed while the answer is on its way. */
export function SearchButton() {
  const { pending } = useFormStatus()
  return (
    <button type="submit" disabled={pending} className="btn btn-primary">
      <SearchIcon size={18} /> {pending ? 'Searching…' : 'Search'}
    </button>
  )
}

/**
 * The heading over a search's answer: focused when it appears, so it is read out and a
 * phone's keyboard closes, and brought up the screen when the form has pushed it low.
 */
export function AnswerHeading({ id, className, children }: { id: string; className?: string; children: ReactNode }) {
  const ref = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    const heading = ref.current
    const panel = heading?.closest('section')
    if (!heading || !panel) return
    heading.focus({ preventScroll: true })
    // Its first rows must show too, not only the heading.
    if (panel.getBoundingClientRect().top > window.innerHeight * 0.5) {
      panel.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
    }
  }, [])
  return (
    <h2 ref={ref} id={id} tabIndex={-1} className={`outline-none ${className ?? ''}`}>
      {children}
    </h2>
  )
}
