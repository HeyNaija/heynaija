// Signing a status report, and checking one (docs/adr/0042). The status container
// (agent.mjs) signs each report it sends; the status page's Worker checks each one it
// is sent, with this same file. It uses only WebCrypto, which Node.js and Cloudflare
// Workers both have.
//
// Each server has a key of its own: 32 random bytes, written as 64 hex characters
// (`openssl rand -hex 32`), in STATUS_KEY in its .env and, under the server's name, in
// the Worker's secrets. What is signed (HMAC-SHA256) is the server's name, the time in
// seconds, a number that only goes up (`seq`), and the body, one per line. They travel
// in X-Status-Server, X-Status-Time, X-Status-Seq and X-Status-Signature.

export const MAX_BODY_BYTES = 64 * 1024
// How far a report's time may be from the Worker's clock.
export const MAX_SKEW_S = 60

const SERVER = /^[a-z0-9][a-z0-9-]{0,39}$/
const KEY = /^[0-9a-f]{64}$/

export function validKey(key) {
  return typeof key === 'string' && KEY.test(key)
}

function bytes(hex) {
  const out = new Uint8Array(hex.length / 2)
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  return out
}

function hex(buffer) {
  return [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

function key(keyHex, use) {
  return crypto.subtle.importKey('raw', bytes(keyHex), { name: 'HMAC', hash: 'SHA-256' }, false, [use])
}

/** What is signed: the server's name, the time, seq and the body, one per line. */
export function signedText(server, time, seq, body) {
  return `${server}\n${time}\n${seq}\n${body}`
}

/** The signature, as 64 hex characters. */
export async function sign(keyHex, server, time, seq, body) {
  const signature = await crypto.subtle.sign('HMAC', await key(keyHex, 'sign'), new TextEncoder().encode(signedText(server, time, seq, body)))
  return hex(signature)
}

/** The headers a report travels with. */
export async function signedHeaders(keyHex, server, time, seq, body) {
  return {
    'X-Status-Server': server,
    'X-Status-Time': String(time),
    'X-Status-Seq': String(seq),
    'X-Status-Signature': await sign(keyHex, server, time, seq, body),
  }
}

/**
 * Whether to take a report. `headers` has the four X-Status-* values (by those names,
 * as given), `body` is the body as text, `keys` maps each server's name to its key,
 * `lastSeq` is the highest seq taken from that server (or undefined), and `now` is
 * the time in seconds. Returns { ok: true, server, time, seq } or { ok: false, reason }.
 * The signature is checked with crypto.subtle.verify, which compares in constant time.
 */
export async function check({ headers, body, keys, lastSeq, now }) {
  const get = (name) => (typeof headers.get === 'function' ? headers.get(name) : headers[name]) ?? ''
  const server = get('X-Status-Server')
  const time = get('X-Status-Time')
  const seq = get('X-Status-Seq')
  const signature = get('X-Status-Signature')
  if (new TextEncoder().encode(body).length > MAX_BODY_BYTES) return { ok: false, reason: 'too big' }
  if (!SERVER.test(server) || !Object.hasOwn(keys, server) || !validKey(keys[server])) return { ok: false, reason: 'unknown server' }
  if (!/^\d{1,12}$/.test(time) || Math.abs(Number(time) - now) > MAX_SKEW_S) return { ok: false, reason: 'bad time' }
  if (!/^\d{1,15}$/.test(seq) || (lastSeq !== undefined && Number(seq) <= lastSeq)) return { ok: false, reason: 'old seq' }
  if (!/^[0-9a-f]{64}$/.test(signature)) return { ok: false, reason: 'bad signature' }
  const good = await crypto.subtle.verify(
    'HMAC',
    await key(keys[server], 'verify'),
    bytes(signature),
    new TextEncoder().encode(signedText(server, time, seq, body)),
  )
  if (!good) return { ok: false, reason: 'bad signature' }
  return { ok: true, server, time: Number(time), seq: Number(seq) }
}
