'use client'

import { useEffect, useRef } from 'react'

/**
 * Brings the update a link names (`#post-<id>`, docs/adr/0024) into view once a
 * story's updates arrive. Next scrolls to a link's target as soon as the page's
 * shell is drawn, before the updates stream in, and then finds at most the
 * hidden copy of that post on the page just left: on a slow connection the
 * reader would land at the top of the story. Once per page: coming back to it
 * keeps the reader's place. Without JavaScript the browser scrolls on its own.
 */
export function LinkedUpdateScroll() {
  const done = useRef(false)
  useEffect(() => {
    if (done.current) return
    done.current = true
    const id = decodeURIComponent(window.location.hash.slice(1))
    if (!id.startsWith('post-')) return
    const target = [...document.querySelectorAll(`#${CSS.escape(id)}`)].find((element) => element.getClientRects().length > 0)
    if (!target) return
    const { top, bottom } = target.getBoundingClientRect()
    if (top >= 0 && bottom <= window.innerHeight) return
    target.scrollIntoView({ block: 'start' })
  }, [])
  return null
}
