/**
 * Keys readers' browsers need to show GIFs already posted: only a provider with a lookup (KLIPY)
 * has one, since each reader's browser asks it for a GIF's addresses. Pages that show posts carry
 * it; it is public by nature, like every NEXT_PUBLIC_* value, fixed into the bundle by `next build`
 * and written out because Next.js replaces only `process.env.NAME` as written.
 */
export const LOOKUP_KEYS: Record<string, string | undefined> = {
  klipy: process.env.NEXT_PUBLIC_KLIPY_API_KEY,
}

/** The key to ask `provider` with, or null when this build has none for it. */
export const lookupKey = (provider: string, keys: Record<string, string | undefined> = LOOKUP_KEYS) =>
  (Object.hasOwn(keys, provider) ? keys[provider]?.trim() : undefined) || null
