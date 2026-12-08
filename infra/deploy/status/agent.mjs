// The status container (docs/adr/0042). Every STATUS_EVERY_S seconds (10), it sends the
// status page's Worker a signed report of this server, over HTTPS, out only: nothing
// listens here. A report holds:
// - the status file, `health-check.sh --status`'s every minute (.health-state/status.json),
//   with the continuous backup's summary cut down to what the page shows;
// - the server's load, CPU and memory, from /proc (inside a container, the server's own);
// - which copy serves (the proxy-state volume, docs/adr/0041);
// - whether the web app and the API answer through the proxy, and whether Kratos answers;
// - the requests the proxy passed on since the last report, from its own counts
//   (proxy/counts.js): how many, how many failed (5xx), and the slowest 5% (p95);
// - the deploy going on or last done, step by step, as deploy.sh writes it
//   (.health-state/deploy-steps), with the requests answered and failed since it began.
//   A new step is sent at once, without waiting for the next 10 seconds.
// It never holds a value from .env, a member's data, an address or a log line. What only
// the owner should see (the checks' sentences, for one) the Worker leaves off the
// public page, which copies only the fields on its allow-list.
//
// It reads only what compose.yml mounts for it (read only) and knows no password: not
// the database's, not Redis's, and it has no Docker socket. When the Worker cannot be
// reached, it keeps going, and its next report says how many sends failed.
//
// No dependencies: Node.js's own image runs this file as it is. agent.test.mjs tests it.

import { readFile, stat, writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { MAX_BODY_BYTES, signedHeaders, validKey } from './sign.mjs'

// --- Settings -------------------------------------------------------------------------

/** What the container was given (compose.yml), and what is wrong with it. */
export function settings(env) {
  const problems = []
  const url = env.STATUS_URL ?? ''
  if (!/^https?:\/\/\S+$/.test(url)) problems.push('STATUS_URL is not set in .env')
  if (!validKey(env.STATUS_KEY ?? '')) problems.push('STATUS_KEY in .env is not 64 hex characters (openssl rand -hex 32)')
  // The server's name, as health-check.sh gives it: COMPOSE_PROJECT_NAME without `heynaija-`.
  const server = (env.STATUS_SERVER || 'heynaija').replace(/^heynaija-/, '')
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(server)) problems.push(`the server's name, ${JSON.stringify(server)}, is not lower-case letters, digits and dashes`)
  const every = Number(env.STATUS_EVERY_S || 10)
  if (!(every >= 2 && every <= 300)) problems.push('STATUS_EVERY_S in .env is not a number of seconds from 2 to 300')
  const access = env.STATUS_ACCESS_CLIENT_ID && env.STATUS_ACCESS_CLIENT_SECRET
    ? { 'CF-Access-Client-Id': env.STATUS_ACCESS_CLIENT_ID, 'CF-Access-Client-Secret': env.STATUS_ACCESS_CLIENT_SECRET }
    : {}
  return {
    problems,
    url,
    key: env.STATUS_KEY ?? '',
    server,
    every,
    access,
    role: env.DEPLOY_ROLE === 'video-worker' ? 'video-worker' : 'app',
    proxy: env.STATUS_PROXY_URL || 'http://proxy:8081',
    kratos: env.STATUS_KRATOS_URL || 'http://kratos:4434/health/ready',
    stateDir: env.STATUS_STATE_DIR || '/state',
    proxyStateDir: env.STATUS_PROXY_STATE_DIR || '/proxy-state',
    procDir: env.STATUS_PROC_DIR || '/proc',
    heartbeat: env.STATUS_HEARTBEAT || '/tmp/heartbeat',
  }
}

// --- The server: /proc ----------------------------------------------------------------

const round2 = (n) => Math.round(n * 100) / 100

/**
 * Load, CPU and memory from /proc's stat, loadavg and meminfo. CPU is the share of
 * all cores busy since the previous sample (null on the first). Returns the numbers
 * and the sample to pass next time.
 */
export function parseHost({ procStat, loadavg, meminfo }, previous) {
  const lines = procStat.split('\n')
  const fields = (lines.find((line) => line.startsWith('cpu ')) ?? '').trim().split(/\s+/).slice(1, 9).map(Number)
  // user nice system idle iowait irq softirq steal: idle and iowait are not busy.
  const idle = (fields[3] || 0) + (fields[4] || 0)
  const total = fields.reduce((sum, n) => sum + (n || 0), 0)
  const cores = lines.filter((line) => /^cpu\d+ /.test(line)).length || null
  const [load1, load5, load15] = loadavg.trim().split(/\s+/).map((v) => (/^\d+(\.\d+)?$/.test(v) ? Number(v) : null))
  const memory = {}
  for (const line of meminfo.split('\n')) {
    const match = /^(\w+):\s+(\d+) kB/.exec(line)
    if (match) memory[match[1]] = Number(match[2])
  }
  const cpu = previous && total > previous.total ? round2(1 - (idle - previous.idle) / (total - previous.total)) : null
  const known = Number.isFinite(memory.MemTotal) && Number.isFinite(memory.MemAvailable)
  return {
    sample: { idle, total },
    host: {
      cores,
      load1: load1 ?? null,
      load5: load5 ?? null,
      load15: load15 ?? null,
      cpu,
      memUsedMiB: known ? Math.round((memory.MemTotal - memory.MemAvailable) / 1024) : null,
      memTotalMiB: known ? Math.round(memory.MemTotal / 1024) : null,
    },
  }
}

// --- Traffic: the proxy's counts --------------------------------------------------------

/**
 * The p-th share of requests took at most this many ms, from counts in time buckets
 * (upper bounds in boundsMs; one bucket more takes the rest). Within a bucket, the
 * requests are taken to be spread evenly. Over the last bound, the last bound.
 */
export function percentile(boundsMs, counts, p = 0.95) {
  const n = counts.reduce((sum, c) => sum + c, 0)
  if (!n) return null
  const target = p * n
  let seen = 0
  for (let i = 0; i < counts.length; i++) {
    if (counts[i] && seen + counts[i] >= target) {
      if (i >= boundsMs.length) return boundsMs[boundsMs.length - 1]
      const low = i === 0 ? 0 : boundsMs[i - 1]
      return Math.round(low + ((boundsMs[i] - low) * (target - seen)) / counts[i])
    }
    seen += counts[i]
  }
  return boundsMs[boundsMs.length - 1]
}

function minus(now, before) {
  return {
    requests: now.requests - (before?.requests ?? 0),
    status5xx: now.status5xx - (before?.status5xx ?? 0),
    buckets: now.buckets.map((c, i) => c - (before?.buckets?.[i] ?? 0)),
  }
}

/** Whether the proxy's counts started again (a restarted proxy) between two readings. */
export function restarted(before, now) {
  return before.since !== now.since || now.web.requests < before.web.requests || now.api.requests < before.api.requests
}

/** The requests between two readings of the proxy's counts, `seconds` apart. */
export function traffic(before, now, seconds) {
  if (!before || !now) return null
  const reset = restarted(before, now)
  const web = minus(now.web, reset ? null : before.web)
  const api = minus(now.api, reset ? null : before.api)
  return {
    seconds: Math.round(seconds),
    web: web.requests,
    api: api.requests,
    web5xx: web.status5xx,
    api5xx: api.status5xx,
    status5xx: web.status5xx + api.status5xx,
    p95WebMs: percentile(now.bucketsMs, web.buckets),
    p95ApiMs: percentile(now.bucketsMs, api.buckets),
    proxyRestarted: reset,
  }
}

function validCounts(counts) {
  const kind = (k) => k && Number.isFinite(k.requests) && Number.isFinite(k.status5xx) && Array.isArray(k.buckets)
  return counts && Array.isArray(counts.bucketsMs) && kind(counts.web) && kind(counts.api) ? counts : null
}

// --- Deploys: deploy.sh's steps ---------------------------------------------------------

/**
 * The deploy in .health-state/deploy-steps: one line per step, `<time in ms> <step>
 * <release>`, the first one `start`. deploy.sh empties the file when a deploy starts.
 */
export function parseSteps(text) {
  const steps = []
  for (const line of text.split('\n')) {
    const match = /^(\d{13}) ([a-z-]{2,20}) ([0-9a-f]{7,40})$/.exec(line.trim())
    if (match) steps.push({ at: Number(match[1]), step: match[2], release: match[3] })
  }
  if (!steps.length) return null
  const last = steps[steps.length - 1].step
  return {
    release: steps[0].release,
    startedAt: steps[0].at,
    steps: steps.map(({ at, step }) => ({ at, step })),
    finished: last === 'done' || last === 'failed',
    ok: last === 'done' ? true : last === 'failed' ? false : null,
  }
}

// --- The continuous backup ------------------------------------------------------------

/** What the page shows of `pgbackrest info --output=json` (continuous-backup.sh keeps it). */
export function summariseBackup(info) {
  const stanza = Array.isArray(info) ? info[0] : null
  if (!stanza || typeof stanza !== 'object') return null
  const backups = (Array.isArray(stanza.backup) ? stanza.backup : []).filter((b) => Number.isFinite(b?.timestamp?.stop))
  const last = (type) => {
    const of = backups.filter((b) => b.type === type)
    return of.length ? of[of.length - 1].timestamp.stop : null
  }
  return {
    status: typeof stanza.status?.message === 'string' ? stanza.status.message : null,
    backups: backups.length,
    // A restore can reach any time from the end of the oldest backup kept.
    earliestRestoreAt: backups.length ? Math.min(...backups.map((b) => b.timestamp.stop)) : null,
    lastFullAt: last('full'),
    lastDiffAt: last('diff'),
    storedBytes: backups.length ? backups.reduce((sum, b) => sum + (Number(b.info?.repository?.delta) || 0), 0) : null,
  }
}

// --- One report -------------------------------------------------------------------------

/** The report, from what was read. `deploy` already carries its requests. */
export function report({ settings: s, at, startedAt, failedSends, statusFile, host, serving, answers, traffic: t, deploy }) {
  let file = null
  if (statusFile && typeof statusFile === 'object') {
    file = { ...statusFile, continuousBackup: summariseBackup(statusFile.continuousBackup) }
  }
  const releases = Array.isArray(statusFile?.releases) ? statusFile.releases : []
  const latest = releases[releases.length - 1]
  return {
    server: s.server,
    role: s.role,
    at: new Date(at).toISOString(),
    agent: { startedAt: new Date(startedAt).toISOString(), everyS: s.every, failedSends },
    serving,
    release: latest ? { commit: latest.commit, since: latest.at } : null,
    host,
    answers,
    traffic: t,
    deploy,
    statusFile: file,
  }
}

// --- Running ----------------------------------------------------------------------------

async function text(path) {
  try {
    return await readFile(path, 'utf8')
  } catch {
    return null
  }
}

async function json(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(3000) })
    return res.ok ? await res.json() : null
  } catch {
    return null
  }
}

/** How long a URL took to answer 2xx, in ms, or null. */
async function answerMs(url) {
  const begun = performance.now()
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(3000) })
    await res.arrayBuffer()
    return res.ok ? Math.round(performance.now() - begun) : null
  } catch {
    return null
  }
}

async function exists(path) {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

function log(message) {
  console.log(`${new Date().toISOString()} ${message}`)
}

export async function run(env = process.env) {
  const s = settings(env)
  const startedAt = Date.now()
  const beat = () => writeFile(s.heartbeat, String(Date.now())).catch(() => {})
  if (s.problems.length) {
    // Nothing to send. It stays up, so a deploy's `up --wait` does not fail on it, and
    // says why once an hour; the status page shows this server as silent.
    const say = () => log(`not sending: ${s.problems.join('; ')}`)
    say()
    setInterval(say, 3600_000)
    beat()
    setInterval(beat, 5000)
    return
  }
  log(`sending ${s.server}'s status to ${new URL(s.url).origin} every ${s.every} seconds`)

  // seq starts from the clock in ms, so a restarted agent still counts up.
  let seq = Date.now()
  let failedSends = 0
  let lastProblem = null
  let hostSample = null
  let countsBefore = null
  let countsBeforeAt = 0
  let tracked = null // the deploy being followed: { startedAt, base: counts or null, final }
  let stepsSeen = ''
  let nextDue = 0
  let busy = false
  let again = false

  const statePath = (name) => `${s.stateDir}/${name}`

  async function follow(counts) {
    const steps = await text(statePath('deploy-steps'))
    const deploy = steps ? parseSteps(steps) : null
    if (!deploy) return null
    if (!tracked || tracked.startedAt !== deploy.startedAt) {
      // Counted from here: from its start if seen within 30 seconds of it, else not at all
      // (a deploy that ran while this was stopped).
      tracked = { startedAt: deploy.startedAt, base: Date.now() - deploy.startedAt < 30_000 ? counts : null, final: null }
    }
    let requests = null
    if (tracked.final) requests = tracked.final
    else if (tracked.base && counts) {
      requests = restarted(tracked.base, counts)
        ? { answered: null, failed: null, proxyRestarted: true }
        : {
            answered: counts.web.requests + counts.api.requests - tracked.base.web.requests - tracked.base.api.requests,
            failed: counts.web.status5xx + counts.api.status5xx - tracked.base.web.status5xx - tracked.base.api.status5xx,
          }
      if (deploy.finished) tracked.final = requests
    }
    return { ...deploy, requests }
  }

  async function send() {
    if (busy) {
      again = true
      return
    }
    busy = true
    try {
      const at = Date.now()
      const [procStat, loadavg, meminfo, statusText] = await Promise.all([
        text(`${s.procDir}/stat`),
        text(`${s.procDir}/loadavg`),
        text(`${s.procDir}/meminfo`),
        text(statePath('status.json')),
      ])
      let host = null
      if (procStat && loadavg && meminfo) {
        const parsed = parseHost({ procStat, loadavg, meminfo }, hostSample)
        hostSample = parsed.sample
        host = parsed.host
      }
      let statusFile = null
      try {
        statusFile = statusText ? JSON.parse(statusText) : null
      } catch {
        statusFile = null
      }

      let serving = null
      let answers = null
      let t = null
      let counts = null
      if (s.role === 'app') {
        const [standin, web, api, kratos, read] = await Promise.all([
          exists(`${s.proxyStateDir}/standin`),
          answerMs(`${s.proxy}/answers/web`),
          answerMs(`${s.proxy}/answers/api`),
          answerMs(s.kratos),
          json(`${s.proxy}/counts`),
        ])
        serving = standin ? 'standin' : 'main'
        answers = { web, api, kratos }
        counts = validCounts(read)
        if (counts) {
          t = traffic(countsBefore, counts, (at - countsBeforeAt) / 1000)
          countsBefore = counts
          countsBeforeAt = at
        }
      }
      const deploy = await follow(counts)

      let body = JSON.stringify(report({ settings: s, at, startedAt, failedSends, statusFile, host, serving, answers, traffic: t, deploy }))
      if (new TextEncoder().encode(body).length > MAX_BODY_BYTES - 1024) {
        body = JSON.stringify(report({ settings: s, at, startedAt, failedSends, statusFile: { dropped: 'too big' }, host, serving, answers, traffic: t, deploy }))
      }
      seq += 1
      const time = Math.floor(Date.now() / 1000)
      const headers = { 'Content-Type': 'application/json', ...s.access, ...(await signedHeaders(s.key, s.server, time, seq, body)) }
      let problem = null
      try {
        const res = await fetch(s.url, { method: 'POST', headers, body, signal: AbortSignal.timeout(5000) })
        await res.arrayBuffer()
        if (!res.ok) problem = `the status page answered ${res.status}`
      } catch (error) {
        problem = `could not reach the status page (${error.cause?.code ?? error.name})`
      }
      if (problem) {
        failedSends += 1
        if (problem !== lastProblem) log(`sending failed: ${problem}`)
      } else {
        if (lastProblem) log(`sending works again, after ${failedSends} failed`)
        failedSends = 0
      }
      lastProblem = problem
    } finally {
      busy = false
      if (again) {
        again = false
        setTimeout(send, 0)
      }
    }
  }

  // Once a second: the heartbeat (compose.yml's health check), a new deploy step (sent
  // at once), and the regular report.
  async function tick() {
    beat()
    const steps = (await text(statePath('deploy-steps'))) ?? ''
    const now = Date.now()
    if (steps !== stepsSeen) {
      stepsSeen = steps
      nextDue = now + s.every * 1000
      send()
    } else if (now >= nextDue) {
      nextDue = now + s.every * 1000
      send()
    }
  }
  stepsSeen = (await text(statePath('deploy-steps'))) ?? ''
  setInterval(tick, 1000)
  tick()
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.on('SIGTERM', () => process.exit(0))
  run()
}
