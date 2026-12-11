// The status page's Worker (docs/adr/0042). It answers two addresses:
//
// ops.heynaija.ng, behind Cloudflare Access:
//   POST /ingest          each server's signed report (infra/deploy/status/agent.mjs).
//                         Access checks the server's service token first; the Worker
//                         then checks the signature, the time and seq with sign.mjs.
//   GET  /                the page (src/page), with the owner's numbers too.
//   GET  /data            the owner's view, for a person Access let in (access.ts).
//   GET  /history?server=production&hours=24
//                         that server's one-minute points, up to 7 days (168 hours).
//
// status.heynaija.ng, for everyone:
//   GET  /?app=staging    the page (src/page), made from the public view only.
//   GET  /data            the public view (views.ts, publicView).
//                         Both are kept in each Cloudflare data centre's cache for 10
//                         seconds, or 2 seconds while a server deploys. Browsers keep
//                         neither: they ask again each time, and that copy answers.
//   Nothing else: the report address and the owner's data are not there.
//
// The page's script, styles and font are static files in public/ (build.mjs), served by
// Cloudflare before the Worker is asked, on both addresses.
//
// Once a minute (Cron Trigger) it asks each site's /healthz from outside, and hands
// the answers to the Durable Object, which also asks GitHub then.

import { MAX_BODY_BYTES, check } from '../../deploy/status/sign.mjs'
import { accessIdentity } from './access'
import { askLiveKit, askSite } from './outside'
import { deploying } from './page/model'
import { pageResponse } from './page/serve'
import { SERVERS, serverKeys } from './servers'

export { StatusStore } from './store'

// Only the handlers and the Durable Object's class may be exported here: Cloudflare's
// runtime refuses a main module that exports anything else.

/** How long a data centre keeps the public data and page: shorter while a server deploys. */
const PUBLIC_CACHE_S = 10
const DEPLOYING_CACHE_S = 2
const MAX_HISTORY_HOURS = 168

/** What sign.mjs's check gives (a JavaScript file, so said here). */
type Checked = { ok: true; server: string; time: number; seq: number } | { ok: false; reason: string }

const REFUSED: Record<string, number> = {
  'too big': 413,
  'unknown server': 403,
  'bad time': 400,
  'old seq': 409,
  'bad signature': 401,
  'bad body': 400,
}

function store(env: Env) {
  return env.STATUS.get(env.STATUS.idFromName('status'))
}

function say(text: string, status: number, headers: Record<string, string> = {}): Response {
  return new Response(`${text}\n`, { status, headers: { 'content-type': 'text/plain; charset=utf-8', ...headers } })
}

function json(data: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json; charset=utf-8', ...headers } })
}

/** The body as text, or null when it is longer than `limit` bytes (read no further). */
async function readBody(request: Request, limit: number): Promise<string | null> {
  if (!request.body) return ''
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > limit) {
      await reader.cancel()
      return null
    }
    chunks.push(value)
  }
  const all = new Uint8Array(size)
  let at = 0
  for (const chunk of chunks) {
    all.set(chunk, at)
    at += chunk.byteLength
  }
  return new TextDecoder().decode(all)
}

async function ingest(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  if (request.method !== 'POST') return say('Reports are sent with POST.', 405, { allow: 'POST' })
  const keys = serverKeys(env)
  const named = request.headers.get('X-Status-Server') ?? ''
  const known = Object.hasOwn(keys, named) ? named : null
  const refuse = (reason: string) => {
    ctx.waitUntil(store(env).refuse(known, reason))
    return say(`refused: ${reason}`, REFUSED[reason] ?? 400)
  }
  const length = Number(request.headers.get('content-length'))
  const body = length > MAX_BODY_BYTES ? null : await readBody(request, MAX_BODY_BYTES)
  if (body === null) return refuse('too big')
  const checked = (await check({ headers: request.headers, body, keys, lastSeq: undefined, now: Math.floor(Date.now() / 1000) })) as Checked
  if (!checked.ok) return refuse(checked.reason)
  // The object refuses a seq it has taken already, and a body that is not this server's.
  const taken = await store(env).take({ server: checked.server, seq: checked.seq, receivedAt: Date.now(), body })
  if (!taken.ok) return say(`refused: ${taken.reason}`, REFUSED[taken.reason] ?? 400)
  return new Response(null, { status: 204 })
}

async function owner(request: Request, url: URL, env: Env, ctx: ExecutionContext): Promise<Response> {
  if (url.pathname === '/ingest') return ingest(request, env, ctx)
  if (url.pathname !== '/' && url.pathname !== '/data' && url.pathname !== '/history') return say('Not found.', 404)
  if (request.method !== 'GET' && request.method !== 'HEAD') return say('Only GET here.', 405, { allow: 'GET, HEAD' })
  const who = await accessIdentity(request, env)
  if (!who.ok) return say(`Refused: ${who.reason}.`, who.status)
  if (url.pathname === '/') return pageResponse(await store(env).ownerData(), url.searchParams.get('app'))
  if (url.pathname === '/data') return json(await store(env).ownerData())
  const server = url.searchParams.get('server') ?? ''
  if (!SERVERS.some((s) => s.name === server)) return say('No such server.', 404)
  const asked = Number(url.searchParams.get('hours') ?? 24)
  const hours = Number.isFinite(asked) ? Math.min(MAX_HISTORY_HOURS, Math.max(1, Math.round(asked))) : 24
  return json({ server, hours, points: await store(env).history(server, hours) })
}

async function everyone(request: Request, url: URL, env: Env, ctx: ExecutionContext): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') return say('Only GET here.', 405, { allow: 'GET, HEAD' })
  if (url.pathname !== '/data' && url.pathname !== '/') return say('Not found.', 404)
  // One cached copy of the data, and one of the page for each application.
  const app = url.searchParams.get('app') === 'staging' ? 'staging' : 'production'
  const key = new Request(url.pathname === '/data' ? `https://${env.PUBLIC_HOST}/data` : `https://${env.PUBLIC_HOST}/?app=${app}`)
  const kept = await caches.default.match(key)
  if (kept) return kept
  const data = await store(env).publicData()
  const cache = { 'cache-control': `public, max-age=${deploying(data) ? DEPLOYING_CACHE_S : PUBLIC_CACHE_S}` }
  const fresh = url.pathname === '/data' ? json(data, cache) : pageResponse(data, app, cache)
  ctx.waitUntil(caches.default.put(key, fresh.clone()))
  return fresh
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const url = new URL(request.url)
    const ownerHost = url.hostname === env.OWNER_HOST
    let res: Response
    if (ownerHost) res = await owner(request, url, env, ctx)
    else if (url.hostname === env.PUBLIC_HOST) res = await everyone(request, url, env, ctx)
    else res = say('Not found.', 404)
    res = new Response(res.body, res)
    res.headers.set('x-content-type-options', 'nosniff')
    res.headers.set('referrer-policy', 'no-referrer')
    if (ownerHost) {
      res.headers.set('x-robots-tag', 'noindex, nofollow')
      res.headers.set('cache-control', 'no-store')
    } else {
      // The data centre's copy (everyone()) answers browsers, so they need keep nothing.
      // A copy read back from that cache carries the zone's Browser Cache TTL (4 hours
      // by default) in place of the time it was stored with, and browsers that kept it
      // showed hours-old data. So the header is set here, on every answer.
      res.headers.set('cache-control', 'no-cache')
    }
    return res
  },

  async scheduled(_controller, env): Promise<void> {
    const outside = await Promise.all(
      SERVERS.flatMap((s) => [...(s.site ? [askSite(s.name, s.site)] : []), ...(s.livekit ? [askLiveKit(s.name, s.livekit)] : [])]),
    )
    await store(env).minute({ now: Date.now(), outside })
  },
} satisfies ExportedHandler<Env>
