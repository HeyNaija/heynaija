import 'server-only'
import { headers } from 'next/headers'

const API_URL = process.env.API_INTERNAL_URL ?? 'http://127.0.0.1:4000'

/**
 * Asks the API as a visitor: never with the cookie or token of whoever asked. For
 * what must be the same for everyone whoever fetches it: a preview picture shows
 * what anyone signed out may see and nothing more (ADR 0020, 0025), and so does
 * the sitemap. Null when the API says there is nothing to see.
 */
export async function asVisitor<T>(path: string, { timeoutMs = 4000 } = {}): Promise<T | null> {
  const address = (await headers()).get('x-real-ip')
  const res = await fetch(`${API_URL}${path}`, {
    headers: address ? { 'x-real-ip': address } : {},
    cache: 'no-store',
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (res.status === 404 || res.status === 403 || res.status === 401) {
    await res.body?.cancel()
    return null
  }
  if (!res.ok) throw new Error(`API ${path} responded ${res.status}`)
  return res.json() as Promise<T>
}
