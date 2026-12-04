// Signed-in GET /v1/feed/discover against an API, as members opening Home do.
//
//   node http.mjs <api base> <tokens.json> <seconds> <concurrency>
//
// Each worker takes the next member's token in turn and asks for a first page of
// 30. Prints requests a second and latency percentiles.
import { readFile } from 'node:fs/promises'
import { performance } from 'node:perf_hooks'

const [, , base, tokensFile, seconds = '30', concurrency = '1'] = process.argv
const tokens = JSON.parse(await readFile(tokensFile, 'utf8'))
const until = performance.now() + Number(seconds) * 1000
const times = []
let errors = 0
let next = 0

async function worker() {
  while (performance.now() < until) {
    const { token } = tokens[next++ % tokens.length]
    const t = performance.now()
    try {
      const res = await fetch(`${base}/v1/feed/discover?limit=30`, {
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(60_000),
      })
      const body = await res.json()
      if (!res.ok || !Array.isArray(body.posts)) errors++
      else times.push(performance.now() - t)
    } catch {
      errors++
    }
  }
}

const started = performance.now()
await Promise.all(Array.from({ length: Number(concurrency) }, worker))
const elapsed = (performance.now() - started) / 1000
times.sort((a, b) => a - b)
const p = (q) => (times.length ? times[Math.min(times.length - 1, Math.floor(q * times.length))].toFixed(0) : '-')
console.log(
  JSON.stringify({ base, concurrency: Number(concurrency), seconds: Number(elapsed.toFixed(1)), ok: times.length, errors, perSecond: Number((times.length / elapsed).toFixed(1)), p50: p(0.5), p95: p(0.95), max: p(0.999) }),
)
