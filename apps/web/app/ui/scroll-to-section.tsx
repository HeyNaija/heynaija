'use client'

import { useEffect } from 'react'

/**
 * Put inside the section #`id` when it is drawn after the page's first part: a link to it
 * is followed before it is there, so the browser and Next stay at the top. This brings it
 * into view once it is.
 */
export function ScrollToSection({ id }: { id: string }) {
  useEffect(() => {
    if (window.location.hash === `#${id}`) document.getElementById(id)?.scrollIntoView()
  }, [id])
  return null
}
