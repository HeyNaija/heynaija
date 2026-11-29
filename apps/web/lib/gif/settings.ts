import { GIF_PROVIDERS, gifProvider } from './providers.ts'
import type { GifProvider } from './types.ts'

/**
 * Each provider's client key, by the name of the server setting that holds it. These keys are
 * public by nature (members' browsers send them to the provider), but they are read when a page
 * is asked for, from each server's own environment, not fixed into the build: staging and
 * production keep their own keys, and a change needs only a restart (docs/deployment/gifs.md).
 */
export const GIF_KEY_SETTINGS: Record<string, string> = { giphy: 'GIPHY_API_KEY', klipy: 'KLIPY_API_KEY' }

/**
 * The feature flag that offers each provider's search, with `giphyGifs` on (docs/feature-flags.md).
 * The API checks the same flag before taking a new post's GIF (apps/api/src/gifs/registry.ts;
 * tests/gif-providers.test.mjs keeps the two equal). With more than one on, the search has a
 * tab for each, in this order.
 */
export const GIF_SEARCH_FLAGS: Record<string, string> = { giphy: 'gifSearchGiphy', klipy: 'gifSearchKlipy' }

/** What members' browsers are told about GIFs: the keys this server has, by provider name. */
export type GifSettings = { keys: Record<string, string> }

/** The GIF settings from a server's environment: each provider's key, when it is set. Read on the server, per request (app/(main)/layout.tsx). */
export function gifSettingsFrom(env: Record<string, string | undefined>, providers: Record<string, GifProvider> = GIF_PROVIDERS): GifSettings {
  const keys: Record<string, string> = {}
  for (const name of Object.keys(providers)) {
    const setting = Object.hasOwn(GIF_KEY_SETTINGS, name) ? GIF_KEY_SETTINGS[name]! : null
    const key = setting ? env[setting]?.trim() : undefined
    if (key) keys[name] = key
  }
  return { keys }
}

/** The providers whose search is on for this member (`me.features`): `giphyGifs`, and each provider's own flag. */
export function gifSearchNames(features: Record<string, boolean> | null | undefined): string[] {
  if (!features?.giphyGifs) return []
  return Object.entries(GIF_SEARCH_FLAGS)
    .filter(([, flag]) => Object.hasOwn(features, flag) && features[flag] === true)
    .map(([name]) => name)
}

/** The post box's searches: each named provider this app knows and this server has a key for, in GIF_SEARCH_FLAGS's order. */
export function gifSearchesOf(
  settings: GifSettings | null,
  names: readonly string[],
  providers: Record<string, GifProvider> = GIF_PROVIDERS,
): { provider: GifProvider; apiKey: string }[] {
  if (!settings) return []
  const searches: { provider: GifProvider; apiKey: string }[] = []
  for (const name of Object.keys(GIF_SEARCH_FLAGS)) {
    const provider = names.includes(name) ? gifProvider(name, providers) : null
    const apiKey = provider && Object.hasOwn(settings.keys, name) ? settings.keys[name] : undefined
    if (provider && apiKey) searches.push({ provider, apiKey })
  }
  return searches
}

/** The key to look up `provider`'s posted GIFs with, or null when this server has none for it. */
export const lookupKeyOf = (settings: GifSettings, provider: string) => (Object.hasOwn(settings.keys, provider) ? settings.keys[provider]! : null)
