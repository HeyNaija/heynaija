import { giphy } from './giphy.ts'
import { klipy } from './klipy.ts'
import type { GifMedia, GifProvider } from './types.ts'

/** Every provider this app can draw and search. A post naming any other shows "GIF unavailable". */
export const GIF_PROVIDERS: Record<string, GifProvider> = { giphy, klipy }

/** The provider a post names, or null for one this app does not know. */
export const gifProvider = (name: string, providers: Record<string, GifProvider> = GIF_PROVIDERS): GifProvider | null =>
  Object.hasOwn(providers, name) ? providers[name]! : null

/**
 * How a post's GIF is drawn: its provider and its media when they are built from the id, its
 * provider and no media when the reader's browser must ask the provider for them (`lookup`), or
 * null when the provider is not known or the id does not fit it.
 */
export function gifShow(tag: { provider: string; id: string }, providers: Record<string, GifProvider> = GIF_PROVIDERS): { provider: GifProvider; media: GifMedia | null } | null {
  const provider = gifProvider(tag.provider, providers)
  if (!provider || !provider.idPattern.test(tag.id)) return null
  if (provider.media) {
    const media = provider.media(tag.id)
    return media ? { provider, media } : null
  }
  return provider.lookup ? { provider, media: null } : null
}

/** What to draw for a post's GIF when it is built from the id: its provider and its media, or null otherwise. */
export function gifMedia(tag: { provider: string; id: string }, providers: Record<string, GifProvider> = GIF_PROVIDERS) {
  const shown = gifShow(tag, providers)
  return shown?.media ? { provider: shown.provider, ...shown.media } : null
}

/** What to show: the animation while `playing`, its first frame while paused. */
export const gifSource = (media: GifMedia, playing: boolean) => (playing ? media.animatedUrl : media.stillUrl)
