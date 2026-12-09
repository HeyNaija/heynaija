// The Worker's own checks from outside, once a minute. Whether each site answers its
// /healthz (the web app's), and whether each LiveKit server answers at all, and how fast.
// This is what still works when a server, its Docker or its network is down
// (docs/adr/0042, "Heard from").

import type { Outside } from './views'

/** The key a LiveKit check is kept under: one per server, beside the site's. */
export function livekitKey(server: string): string {
  return `${server}:livekit`
}

/** Whether a site answers its /healthz from outside, and how fast. */
export function askSite(server: string, site: string): Promise<Outside> {
  return ask(server, `${site}/healthz`)
}

/** Whether a LiveKit server answers from outside, and how fast. It says "OK" at `/`. */
export function askLiveKit(server: string, livekit: string): Promise<Outside> {
  return ask(livekitKey(server), `${livekit}/`)
}

async function ask(key: string, url: string): Promise<Outside> {
  const at = Date.now()
  try {
    const res = await fetch(url, {
      redirect: 'manual',
      cache: 'no-store',
      headers: { 'User-Agent': 'heynaija-status-page' },
      signal: AbortSignal.timeout(10_000),
    })
    await res.arrayBuffer()
    const ok = res.status === 200
    return { server: key, at, ok, status: res.status, ms: Date.now() - at, error: ok ? null : `answered ${res.status}` }
  } catch (error) {
    const late = error instanceof Error && error.name === 'TimeoutError'
    return { server: key, at, ok: false, status: null, ms: null, error: late ? 'no answer in 10 seconds' : 'could not connect' }
  }
}
