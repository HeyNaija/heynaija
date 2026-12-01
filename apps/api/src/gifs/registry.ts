import type { Env } from '../env.js'
import type { FlagKey } from '../flags/registry.js'

/**
 * A GIF provider as the API sees it: a name for messages, and what its ids look like. The API
 * never contacts a provider; the member's browser picks the GIF and readers' browsers load it,
 * by the provider's name and this id (docs/adr/0031-gif-providers.md).
 */
export type GifProvider = {
  label: string
  /** No wider than GIF_ID_PATTERN in packages/db: the id goes into the provider's media URL or lookup. */
  id: RegExp
  idRule: string
  /** The feature flag that offers its search and lets new posts name it (docs/feature-flags.md). */
  flag: FlagKey
}

/** The server setting that holds each provider's client key, the same names the web app reads (apps/web/lib/gif/settings.ts). */
export const GIF_KEY_SETTINGS = { giphy: 'GIPHY_API_KEY', klipy: 'KLIPY_API_KEY' } as const satisfies Record<GifProviderName, keyof Env>

/** The keys this server has, by provider name: what the mobile apps are told (docs/deployment/gifs.md). */
export function gifKeysFrom(env: Pick<Env, (typeof GIF_KEY_SETTINGS)[GifProviderName]>): Partial<Record<GifProviderName, string>> {
  const keys: Partial<Record<GifProviderName, string>> = {}
  for (const [name, setting] of Object.entries(GIF_KEY_SETTINGS) as [GifProviderName, (typeof GIF_KEY_SETTINGS)[GifProviderName]][]) {
    const key = env[setting]
    if (key) keys[name] = key
  }
  return keys
}

/** Every provider a new post may name, while its flag is on. Posts already made keep whatever name they were made with. */
export const GIF_PROVIDERS = {
  giphy: { label: 'GIPHY', id: /^[A-Za-z0-9]{1,32}$/, idRule: 'a GIPHY id is letters and digits only, up to 32', flag: 'gifSearchGiphy' },
  // KLIPY's slugs ("hello-hi-662--k5qYOIzM7"), as wide as the database takes: KLIPY asks that
  // its search results are not filtered, so the composer offers every slug that can be stored.
  klipy: { label: 'KLIPY', id: /^[A-Za-z0-9_-]{1,200}$/, idRule: 'a KLIPY id is letters, digits, - and _ only, up to 200', flag: 'gifSearchKlipy' },
} as const satisfies Record<string, GifProvider>

export type GifProviderName = keyof typeof GIF_PROVIDERS

export const UNKNOWN_GIF_PROVIDER = 'not a GIF provider HeyNaija knows'

export const isGifProviderName = (name: string): name is GifProviderName => Object.hasOwn(GIF_PROVIDERS, name)
