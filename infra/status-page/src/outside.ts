// The Worker's own check from outside, once a minute: whether each site answers its
// /healthz (the web app's), and how fast. This is what still works when a server, its
// Docker or its network is down (docs/adr/0042, "Heard from").

import type { Outside } from './views'

/** Whether a site answers its /healthz from outside, and how fast. */
export async function askSite(server: string, site: string): Promise<Outside> {
  const at = Date.now()
  try {
    const res = await fetch(`${site}/healthz`, {
      redirect: 'manual',
      cache: 'no-store',
      headers: { 'User-Agent': 'heynaija-status-page' },
      signal: AbortSignal.timeout(10_000),
    })
    await res.arrayBuffer()
    const ok = res.status === 200
    return { server, at, ok, status: res.status, ms: Date.now() - at, error: ok ? null : `answered ${res.status}` }
  } catch (error) {
    const late = error instanceof Error && error.name === 'TimeoutError'
    return { server, at, ok: false, status: null, ms: null, error: late ? 'no answer in 10 seconds' : 'could not connect' }
  }
}
