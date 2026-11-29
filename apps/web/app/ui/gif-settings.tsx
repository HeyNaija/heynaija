'use client'

import { useEffect, useSyncExternalStore } from 'react'
import type { GifSettings } from '@/lib/gif/settings'

let current: GifSettings | null = null
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/**
 * The GIF settings this server runs with (lib/gif/settings.ts), or null until the page has them.
 * They arrive with the page, a moment after it is drawn: until then there is no GIF search and
 * KLIPY GIFs wait. GIPHY GIFs need nothing from here.
 */
export const useGifSettings = () => useSyncExternalStore(subscribe, () => current, () => null)

/** Hands the server's GIF settings to the page. Rendered once, by the main layout. */
export function GifSettingsHandoff({ settings }: { settings: GifSettings }) {
  useEffect(() => {
    current = settings
    for (const listener of listeners) listener()
  }, [settings])
  return null
}
