// Cloudflare Access in front of ops.heynaija.ng (docs/adr/0042). Access lets in only the
// people the owner names, and adds its own signed token to each request it lets through
// (the Cf-Access-Jwt-Assertion header). The Worker checks that token too, against
// Access's public keys, so the owner's view stays shut if Access is ever switched off
// by mistake.

const TEAM = /^[a-z0-9][a-z0-9-]{0,62}\.cloudflareaccess\.com$/
/** Access's keys are read again after an hour, or when a token names a key not known. */
const KEYS_FOR_MS = 3600_000
const ASK_AGAIN_AFTER_MS = 60_000
/** How far the token's times may be from the Worker's clock. */
const LEEWAY_S = 60

export type Identity = { ok: true; email: string } | { ok: false; status: 401 | 403 | 503; reason: string }

let keys: { team: string; at: number; byId: Map<string, CryptoKey> } | null = null

/** For the tests: forget Access's keys. */
export function forgetAccessKeys(): void {
  keys = null
}

/** The team's domain, as `heynaija.cloudflareaccess.com` (a URL is taken too), or null. */
export function teamDomain(value: string | undefined): string | null {
  const domain = (value ?? '').trim().toLowerCase().replace(/^https:\/\//, '').replace(/\/+$/, '')
  return TEAM.test(domain) ? domain : null
}

function base64url(part: string): Uint8Array {
  const padded = part.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (part.length % 4)) % 4)
  return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0))
}

function decode(part: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(base64url(part)))
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null
  } catch {
    return null
  }
}

async function readKeys(team: string, now: number): Promise<Map<string, CryptoKey>> {
  const res = await fetch(`https://${team}/cdn-cgi/access/certs`, { signal: AbortSignal.timeout(5000) })
  if (!res.ok) {
    await res.arrayBuffer()
    throw new Error(`Access's keys answered ${res.status}`)
  }
  const body = (await res.json()) as { keys?: unknown }
  const byId = new Map<string, CryptoKey>()
  for (const jwk of Array.isArray(body.keys) ? body.keys : []) {
    if (typeof jwk?.kid !== 'string' || jwk.kty !== 'RSA') continue
    try {
      byId.set(jwk.kid, await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']))
    } catch {
      // A key that does not import is left out.
    }
  }
  keys = { team, at: now, byId }
  return byId
}

async function keyFor(team: string, kid: string, now: number): Promise<CryptoKey | null> {
  const fresh = keys && keys.team === team && now - keys.at < KEYS_FOR_MS
  if (fresh && keys!.byId.has(kid)) return keys!.byId.get(kid)!
  if (fresh && now - keys!.at < ASK_AGAIN_AFTER_MS) return null
  return (await readKeys(team, now)).get(kid) ?? null
}

/**
 * Who signed in through Access, from the request's Access token. Only a person (a token
 * with an email) gets the owner's view: a server's service token is for sending reports.
 */
export async function accessIdentity(request: Request, env: Env, now = Date.now()): Promise<Identity> {
  const team = teamDomain(env.ACCESS_TEAM_DOMAIN)
  const audience = env.ACCESS_AUD?.trim()
  if (!team || !audience) return { ok: false, status: 503, reason: 'Access is not set up in the Worker (ACCESS_TEAM_DOMAIN and ACCESS_AUD)' }
  const token = request.headers.get('Cf-Access-Jwt-Assertion') ?? ''
  const parts = token.split('.')
  if (parts.length !== 3 || parts.some((part) => !/^[A-Za-z0-9_-]+$/.test(part))) return { ok: false, status: 401, reason: 'no Access token' }
  const [head, body, signature] = parts as [string, string, string]
  const header = decode(head)
  const claims = decode(body)
  if (!header || !claims || header.alg !== 'RS256' || typeof header.kid !== 'string') return { ok: false, status: 401, reason: 'not an Access token' }
  let key: CryptoKey | null
  try {
    key = await keyFor(team, header.kid, now)
  } catch {
    return { ok: false, status: 503, reason: "Access's keys could not be read" }
  }
  if (!key) return { ok: false, status: 401, reason: 'signed with a key Access does not have' }
  const good = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, base64url(signature), new TextEncoder().encode(`${head}.${body}`))
  if (!good) return { ok: false, status: 401, reason: 'a wrong signature' }
  const seconds = Math.floor(now / 1000)
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud]
  if (claims.iss !== `https://${team}`) return { ok: false, status: 401, reason: 'from another Access team' }
  if (!aud.includes(audience)) return { ok: false, status: 401, reason: 'for another Access application' }
  if (typeof claims.exp !== 'number' || claims.exp + LEEWAY_S < seconds) return { ok: false, status: 401, reason: 'expired' }
  if (typeof claims.nbf === 'number' && claims.nbf - LEEWAY_S > seconds) return { ok: false, status: 401, reason: 'not valid yet' }
  if (typeof claims.email !== 'string' || !claims.email.includes('@')) return { ok: false, status: 403, reason: 'a service token, not a person' }
  return { ok: true, email: claims.email }
}
