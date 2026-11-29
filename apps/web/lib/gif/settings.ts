import { GIF_PROVIDERS, gifProvider } from './providers.ts'
import type { GifProvider } from './types.ts'

/**
 * Each provider's client key, by the name of the server setting that holds it. These keys are
 * public by nature (members' browsers send them to the provider), but they are read when a page
 * is asked for, from each server's own environment, not fixed into the build: staging and
 * production keep their own keys, and a change needs only a restart (docs/deployment/gifs.md).
 */
export const GIF_KEY_SETTINGS: Record<string, string> = { giphy: 'GIPHY_API_KEY', klipy: 'KLIPY_API_KEY' }

/** What members' browsers are told about GIFs: the post box's search, and the keys for looking up posted GIFs. */
export type GifSettings = {
  /** The provider the post box searches and its key, or null when there is no search. */
  search: { provider: string; apiKey: string } | null
  /** Keys for providers whose posted GIFs readers' browsers look up (KLIPY), by provider name. */
  lookup: Record<string, string>
}

/**
 * Which provider's search the composer offers, with its key: GIF_SEARCH_PROVIDER (GIPHY when
 * empty or unset) and that provider's key. Null, with no search, when the provider is not one this
 * app knows or it has no key. GIFs already posted are drawn by their own provider, whatever this says.
 */
export function composerGif(
  { provider, keys }: { provider: string | undefined; keys: Record<string, string | undefined> },
  providers: Record<string, GifProvider> = GIF_PROVIDERS,
): { provider: GifProvider; apiKey: string } | null {
  const chosen = gifProvider(provider?.trim() || 'giphy', providers)
  const apiKey = chosen && Object.hasOwn(keys, chosen.id) ? keys[chosen.id]?.trim() : undefined
  return chosen && apiKey ? { provider: chosen, apiKey } : null
}

/**
 * The GIF settings from a server's environment (GIF_SEARCH_PROVIDER and each provider's key).
 * Only what browsers need goes out: the searched provider's key, and the keys of providers whose
 * posted GIFs are looked up. Read on the server, per request (app/(main)/layout.tsx).
 */
export function gifSettingsFrom(env: Record<string, string | undefined>, providers: Record<string, GifProvider> = GIF_PROVIDERS): GifSettings {
  const keys: Record<string, string | undefined> = {}
  for (const [name, setting] of Object.entries(GIF_KEY_SETTINGS)) keys[name] = env[setting]
  const chosen = composerGif({ provider: env.GIF_SEARCH_PROVIDER, keys }, providers)
  const lookup: Record<string, string> = {}
  for (const [name, provider] of Object.entries(providers)) {
    const key = Object.hasOwn(keys, name) ? keys[name]?.trim() : undefined
    if (provider.lookup && key) lookup[name] = key
  }
  return { search: chosen ? { provider: chosen.provider.id, apiKey: chosen.apiKey } : null, lookup }
}

/** The post box's search from the settings: the provider and its key, or null. */
export function gifSearchOf(settings: GifSettings | null, providers: Record<string, GifProvider> = GIF_PROVIDERS): { provider: GifProvider; apiKey: string } | null {
  const provider = settings?.search ? gifProvider(settings.search.provider, providers) : null
  return provider && settings?.search ? { provider, apiKey: settings.search.apiKey } : null
}

/** The key to look up `provider`'s posted GIFs with, or null when this server has none for it. */
export const lookupKeyOf = (settings: GifSettings, provider: string) => (Object.hasOwn(settings.lookup, provider) ? settings.lookup[provider]! : null)
