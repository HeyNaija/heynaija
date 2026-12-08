// Tests for the status container (agent.mjs) and the signing it shares with the status
// page's Worker (sign.mjs). docs/adr/0042. Run: node --test infra/deploy/status/
//
// The last group runs agent.mjs as the container does, against a stand-in proxy,
// Kratos and Worker on this machine, with its files in a scratch folder.

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHmac } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { parseHost, parseSteps, percentile, report, restarted, settings, summariseBackup, traffic } from './agent.mjs'
import { MAX_BODY_BYTES, check, sign, signedHeaders, signedText } from './sign.mjs'

const KEY = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f'
const OTHER_KEY = 'f'.repeat(64)

// --- Signing ------------------------------------------------------------------------------

describe('signing', () => {
  // A worked example, for the Worker's own tests too: this key, server, time, seq and body.
  const example = { server: 'staging', time: 1796768000, seq: 1796768000123, body: '{"server":"staging"}' }
  const exampleSignature = '433eb0031ea06a9a6dc7ccbe31dcedc6f52ba445534d2ee331297e4870d088ee'

  test('signs the server, time, seq and body, one per line, with HMAC-SHA256', async () => {
    assert.equal(signedText(example.server, example.time, example.seq, example.body), 'staging\n1796768000\n1796768000123\n{"server":"staging"}')
    const signature = await sign(KEY, example.server, example.time, example.seq, example.body)
    assert.equal(signature, exampleSignature)
    const expected = createHmac('sha256', Buffer.from(KEY, 'hex'))
      .update(signedText(example.server, example.time, example.seq, example.body))
      .digest('hex')
    assert.equal(signature, expected)
  })

  test('a body with any character signs as Node.js own HMAC does', async () => {
    const body = JSON.stringify({ text: 'Ọ̀ṣun ₦ 😀 "quoted" \\ \n new line' })
    assert.equal(
      await sign(KEY, 'production', 1, 2, body),
      createHmac('sha256', Buffer.from(KEY, 'hex')).update(`production\n1\n2\n${body}`).digest('hex'),
    )
  })

  const keys = { staging: KEY, production: OTHER_KEY }
  const now = example.time
  async function headersFor(overrides = {}, body = example.body, key = KEY) {
    const h = await signedHeaders(key, example.server, example.time, example.seq, body)
    return { ...h, ...overrides }
  }

  test('takes a good report, with headers as an object or as Headers', async () => {
    const plain = await headersFor()
    assert.deepEqual(await check({ headers: plain, body: example.body, keys, lastSeq: undefined, now }), {
      ok: true,
      server: 'staging',
      time: example.time,
      seq: example.seq,
    })
    const result = await check({ headers: new Headers(plain), body: example.body, keys, lastSeq: example.seq - 1, now: now + 60 })
    assert.equal(result.ok, true)
  })

  const refusals = [
    ['a body over 64 KB', async () => ({ body: 'x'.repeat(MAX_BODY_BYTES + 1) }), 'too big'],
    ['a server it has no key for', async () => ({ headers: await headersFor({ 'X-Status-Server': 'video-worker' }) }), 'unknown server'],
    ['a server name that is not one', async () => ({ headers: await headersFor({ 'X-Status-Server': '__proto__' }) }), 'unknown server'],
    ['no headers at all', async () => ({ headers: {} }), 'unknown server'],
    ['a time over a minute behind', async () => ({ now: now + 61 }), 'bad time'],
    ['a time over a minute ahead', async () => ({ now: now - 61 }), 'bad time'],
    ['a time that is not a number', async () => ({ headers: await headersFor({ 'X-Status-Time': '1796768000.5' }) }), 'bad time'],
    ['a seq taken already', async () => ({ lastSeq: example.seq }), 'old seq'],
    ['a seq lower than one taken', async () => ({ lastSeq: example.seq + 1 }), 'old seq'],
    ['a seq that is not a number', async () => ({ headers: await headersFor({ 'X-Status-Seq': '-1' }) }), 'old seq'],
    ['a changed body', async () => ({ body: '{"server":"staging "}' }), 'bad signature'],
    ['another server’s key', async () => ({ headers: await headersFor({}, example.body, OTHER_KEY) }), 'bad signature'],
    ['a signature that is not hex', async () => ({ headers: await headersFor({ 'X-Status-Signature': 'z'.repeat(64) }) }), 'bad signature'],
    ['a signature cut short', async () => ({ headers: await headersFor({ 'X-Status-Signature': exampleSignature.slice(0, 62) }) }), 'bad signature'],
    ['a key in the Worker that is not 64 hex characters', async () => ({ keys: { staging: 'short' } }), 'unknown server'],
  ]
  for (const [what, change, reason] of refusals) {
    test(`refuses ${what}`, async () => {
      const input = { headers: await headersFor(), body: example.body, keys, lastSeq: undefined, now, ...(await change()) }
      assert.deepEqual(await check(input), { ok: false, reason })
    })
  }
})

// --- Settings -------------------------------------------------------------------------------

describe('settings', () => {
  const good = { STATUS_URL: 'https://ops.example.invalid/report', STATUS_KEY: KEY, STATUS_SERVER: 'heynaija-staging' }

  test('names the server as health-check.sh does, and sends every 10 seconds', () => {
    const s = settings(good)
    assert.deepEqual(s.problems, [])
    assert.equal(s.server, 'staging')
    assert.equal(s.every, 10)
    assert.equal(s.role, 'app')
    assert.deepEqual(s.access, {})
    assert.equal(settings({ ...good, STATUS_SERVER: '' }).server, 'heynaija')
    assert.equal(settings({ ...good, DEPLOY_ROLE: 'video-worker' }).role, 'video-worker')
  })

  test('sends the Access token only when both halves are set', () => {
    assert.deepEqual(settings({ ...good, STATUS_ACCESS_CLIENT_ID: 'id' }).access, {})
    assert.deepEqual(settings({ ...good, STATUS_ACCESS_CLIENT_ID: 'id', STATUS_ACCESS_CLIENT_SECRET: 'secret' }).access, {
      'CF-Access-Client-Id': 'id',
      'CF-Access-Client-Secret': 'secret',
    })
  })

  test('says what is wrong, without the values', () => {
    const s = settings({ STATUS_KEY: 'abc123', STATUS_EVERY_S: '1', STATUS_SERVER: 'Staging Server' })
    assert.equal(s.problems.length, 4)
    assert.match(s.problems.join('; '), /STATUS_URL is not set/)
    assert.match(s.problems.join('; '), /STATUS_KEY in \.env is not 64 hex characters/)
    assert.match(s.problems.join('; '), /STATUS_EVERY_S/)
    assert.doesNotMatch(s.problems.join('; '), /abc123/)
    assert.deepEqual(settings({ ...good, STATUS_EVERY_S: '301' }).problems.length, 1)
    assert.deepEqual(settings({ ...good, STATUS_EVERY_S: '2' }).problems, [])
  })
})

// --- The server: /proc -------------------------------------------------------------------

describe('the server’s numbers', () => {
  const loadavg = '0.52 0.61 0.70 2/345 6789\n'
  const meminfo = 'MemTotal:        8000000 kB\nMemFree:          1000000 kB\nMemAvailable:    6000000 kB\n'
  const stat = (user, idle) =>
    `cpu  ${user} 0 0 ${idle} 0 0 0 0 0 0\ncpu0 1 0 0 1 0 0 0 0 0 0\ncpu1 1 0 0 1 0 0 0 0 0 0\nintr 1 2 3\n`

  test('load, cores and memory; CPU from the second sample on', () => {
    const first = parseHost({ procStat: stat(100, 900), loadavg, meminfo }, null)
    assert.deepEqual(first.host, { cores: 2, load1: 0.52, load5: 0.61, load15: 0.7, cpu: null, memUsedMiB: 1953, memTotalMiB: 7813 })
    // 300 more busy, 100 more idle: three quarters busy.
    const second = parseHost({ procStat: stat(400, 1000), loadavg, meminfo }, first.sample)
    assert.equal(second.host.cpu, 0.75)
  })

  test('what it cannot read is null, not a guess', () => {
    const { host } = parseHost({ procStat: '', loadavg: '', meminfo: '' }, null)
    assert.deepEqual(host, { cores: null, load1: null, load5: null, load15: null, cpu: null, memUsedMiB: null, memTotalMiB: null })
  })
})

// --- Traffic -------------------------------------------------------------------------------

const BOUNDS = [10, 25, 50, 100, 200, 300, 500, 750, 1000, 1500, 2000, 3000, 5000, 10000]
function bucketsOf(timesMs) {
  const counts = new Array(BOUNDS.length + 1).fill(0)
  for (const ms of timesMs) {
    const i = BOUNDS.findIndex((bound) => ms <= bound)
    counts[i === -1 ? BOUNDS.length : i] += 1
  }
  return counts
}

describe('the slowest 5%', () => {
  test('a small worked example', () => {
    // 100 requests: 50 up to 10 ms, 30 up to 25, 15 up to 50, 5 up to 100. The 95th is
    // the last of the 50 ms bucket.
    assert.equal(percentile([10, 25, 50, 100], [50, 30, 15, 5, 0]), 50)
    // The 50th is the last of the first bucket; the 65th halfway through the second.
    assert.equal(percentile([10, 25, 50, 100], [50, 30, 15, 5, 0], 0.5), 10)
    assert.equal(percentile([10, 25, 50, 100], [50, 30, 15, 5, 0], 0.65), 18)
  })

  test('no requests, none; all over the last bound, the last bound', () => {
    assert.equal(percentile(BOUNDS, new Array(15).fill(0)), null)
    assert.equal(percentile([10, 25], [0, 0, 7]), 25)
  })

  test('within a bucket’s width of the exact value, for a known list', () => {
    // 2,000 times from 1 to 2,000 ms, spread evenly: the exact p95 is 1,900 ms.
    const times = Array.from({ length: 2000 }, (_, i) => i + 1)
    const exact = times[Math.ceil(0.95 * times.length) - 1]
    const p95 = percentile(BOUNDS, bucketsOf(times))
    assert.equal(exact, 1900)
    assert.ok(p95 > 1500 && p95 <= 2000, `p95 ${p95} is not in the 1,500–2,000 ms bucket`)
    assert.ok(Math.abs(p95 - exact) <= 25, `p95 ${p95} is far from ${exact}`)
  })
})

describe('requests between two readings', () => {
  const reading = (since, web, api) => ({
    since,
    bucketsMs: BOUNDS,
    web: { requests: web.length, status5xx: web.filter((ms) => ms < 0).length, buckets: bucketsOf(web.map(Math.abs)) },
    api: { requests: api.length, status5xx: 0, buckets: bucketsOf(api) },
  })

  test('counts only what came after the first reading', () => {
    const before = reading(1, [5, 5, 5], [40])
    const now = reading(1, [5, 5, 5, 20, -800, 20], [40, 60, 60, 60])
    assert.deepEqual(traffic(before, now, 10.2), {
      seconds: 10,
      web: 3,
      api: 3,
      web5xx: 1,
      api5xx: 0,
      status5xx: 1,
      // The 95th of 3 web requests is the 2.85th: 85% into the 750–1,000 ms bucket.
      p95WebMs: 962,
      // The API's three are all in the 50–100 ms bucket: 95% into it.
      p95ApiMs: 98,
      proxyRestarted: false,
    })
  })

  test('a restarted proxy counts from zero, and says so', () => {
    const before = reading(1, [5, 5, 5, 5], [40])
    const now = reading(2, [5], [])
    assert.equal(restarted(before, now), true)
    const t = traffic(before, now, 10)
    assert.equal(t.web, 1)
    assert.equal(t.api, 0)
    assert.equal(t.p95ApiMs, null)
    assert.equal(t.proxyRestarted, true)
    // Fewer requests than before, with the same start, is a restart too.
    assert.equal(restarted(reading(1, [5, 5], []), reading(1, [5], [])), true)
  })

  test('no first reading, no traffic yet', () => {
    assert.equal(traffic(null, reading(1, [5], []), 10), null)
  })
})

// --- Deploys and backups -------------------------------------------------------------------

describe('deploy.sh’s steps', () => {
  const release = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678'
  test('a deploy going on', () => {
    const deploy = parseSteps(`1796768000000 start ${release}\n1796768000400 migrate ${release}\nnot a step\n`)
    assert.deepEqual(deploy, {
      release,
      startedAt: 1796768000000,
      steps: [
        { at: 1796768000000, step: 'start' },
        { at: 1796768000400, step: 'migrate' },
      ],
      finished: false,
      ok: null,
    })
  })
  test('done or failed', () => {
    assert.equal(parseSteps(`1796768000000 start ${release}\n1796768009000 done ${release}\n`).ok, true)
    const failed = parseSteps(`1796768000000 start ${release}\n1796768001000 migrate ${release}\n1796768002000 failed ${release}\n`)
    assert.equal(failed.finished, true)
    assert.equal(failed.ok, false)
  })
  test('an empty or unreadable file is no deploy', () => {
    assert.equal(parseSteps(''), null)
    assert.equal(parseSteps('start migrate\n12 start abc\n'), null)
  })
})

// pgbackrest info --output=json, cut down; continuous-backup.sh keeps it as it is.
const PGBACKREST_INFO = [
  {
    name: 'heynaija',
    status: { code: 0, message: 'ok' },
    repo: [{ cipher: 'aes-256-cbc', key: 1, status: { code: 0, message: 'ok' } }],
    db: [{ id: 1, 'system-id': 7400000000000000000, version: '17' }],
    archive: [{ id: '17-1', min: '000000010000000000000001', max: '000000010000000000000042' }],
    backup: [
      { label: '20261201-010000F', type: 'full', timestamp: { start: 1796086800, stop: 1796087100 }, info: { repository: { delta: 50_000_000 } } },
      { label: '20261201-010000F_20261205-010000D', type: 'diff', timestamp: { start: 1796432400, stop: 1796432460 }, info: { repository: { delta: 2_000_000 } } },
      { label: '20261201-010000F_20261207-010000D', type: 'diff', timestamp: { start: 1796605200, stop: 1796605270 }, info: { repository: { delta: 3_000_000 } } },
    ],
  },
]

describe('the continuous backup', () => {
  test('what the page shows, and nothing else', () => {
    assert.deepEqual(summariseBackup(PGBACKREST_INFO), {
      status: 'ok',
      backups: 3,
      earliestRestoreAt: 1796087100,
      lastFullAt: 1796087100,
      lastDiffAt: 1796605270,
      storedBytes: 55_000_000,
    })
  })
  test('no summary yet, or not one', () => {
    assert.equal(summariseBackup(null), null)
    assert.equal(summariseBackup({ not: 'a list' }), null)
    assert.deepEqual(summariseBackup([{ status: { message: 'no valid backups' }, backup: [] }]), {
      status: 'no valid backups',
      backups: 0,
      earliestRestoreAt: null,
      lastFullAt: null,
      lastDiffAt: null,
      storedBytes: null,
    })
  })
})

describe('one report', () => {
  test('the last release comes from the status file, and the backup is summarised', () => {
    const r = report({
      settings: settings({ STATUS_URL: 'https://x.invalid/', STATUS_KEY: KEY, STATUS_SERVER: 'heynaija-production' }),
      at: Date.UTC(2026, 11, 8, 12),
      startedAt: Date.UTC(2026, 11, 8, 11),
      failedSends: 2,
      statusFile: {
        releases: [
          { at: '2026-12-07T10:00:00Z', commit: 'aaaaaaa' },
          { at: '2026-12-08T09:00:00Z', commit: 'bbbbbbb' },
        ],
        continuousBackup: PGBACKREST_INFO,
      },
      host: null,
      serving: 'main',
      answers: null,
      traffic: null,
      deploy: null,
    })
    assert.equal(r.server, 'production')
    assert.equal(r.at, '2026-12-08T12:00:00.000Z')
    assert.deepEqual(r.agent, { startedAt: '2026-12-08T11:00:00.000Z', everyS: 10, failedSends: 2 })
    assert.deepEqual(r.release, { commit: 'bbbbbbb', since: '2026-12-08T09:00:00Z' })
    assert.equal(r.statusFile.continuousBackup.backups, 3)
    assert.doesNotMatch(JSON.stringify(r), /aes-256-cbc|system-id|000000010000000000000042/)
  })
})

// --- The agent, running --------------------------------------------------------------------

const agentPath = fileURLToPath(new URL('./agent.mjs', import.meta.url))

/** A stand-in HTTP server; `handle` may be swapped while it runs. */
async function stubServer(handle) {
  const box = { handle }
  const server = createServer((req, res) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => box.handle(req, res, Buffer.concat(chunks).toString('utf8')))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  box.url = `http://127.0.0.1:${server.address().port}`
  box.close = () => new Promise((resolve) => server.close(resolve))
  return box
}

/** Waits for a report that matches, for up to `ms`. `reports` may be a function giving them. */
async function waitFor(reports, match, ms, what) {
  const until = Date.now() + ms
  for (;;) {
    const found = (typeof reports === 'function' ? reports() : reports).find(match)
    if (found) return found
    if (Date.now() > until) assert.fail(`no report ${what} within ${ms} ms (${reports.length} received)`)
    await new Promise((r) => setTimeout(r, 25))
  }
}

describe('the agent, running', () => {
  // Values no report may hold: the key, the Access secret, and a marker in .env's place.
  const ACCESS_SECRET = 'access-secret-marker-5f1c'
  const ENV_MARKER = 'env-marker-should-never-be-sent-9a7e'
  const release = 'c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00'
  let dir
  let child
  let output = ''
  let proxy
  let kratos
  let worker
  const reports = []
  let lastSeq
  let counts = { since: 1, bucketsMs: BOUNDS, web: { requests: 0, status5xx: 0, buckets: bucketsOf([]) }, api: { requests: 0, status5xx: 0, buckets: bucketsOf([]) } }
  let workerStatus = 200

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'status-agent-'))
    for (const sub of ['state', 'proxy-state', 'proc']) await mkdir(join(dir, sub))
    await writeFile(join(dir, 'proc/stat'), 'cpu  100 0 50 850 0 0 0 0 0 0\ncpu0 1 0 0 1 0 0 0 0 0 0\n')
    await writeFile(join(dir, 'proc/loadavg'), '0.10 0.20 0.30 1/100 1234\n')
    await writeFile(join(dir, 'proc/meminfo'), 'MemTotal: 4000000 kB\nMemAvailable: 3000000 kB\n')
    await writeFile(
      join(dir, 'state/status.json'),
      JSON.stringify({
        version: 1,
        server: 'heynaija-staging',
        checks: [{ key: 'disk', level: 'ok', text: 'Disk 40% full', value: 40 }],
        releases: [{ at: '2026-12-08T09:00:00Z', commit: 'bbbbbbb' }],
        continuousBackup: PGBACKREST_INFO,
      }),
    )

    proxy = await stubServer((req, res) => {
      if (req.url === '/counts') return res.end(JSON.stringify(counts))
      if (req.url === '/answers/web' || req.url === '/answers/api') return res.end('ok')
      res.statusCode = 404
      res.end()
    })
    kratos = await stubServer((req, res) => res.end('{"status":"ok"}'))
    worker = await stubServer(async (req, res, body) => {
      const result = await check({ headers: new Headers(req.headers), body, keys: { staging: KEY }, lastSeq, now: Math.floor(Date.now() / 1000) })
      if (result.ok) {
        lastSeq = result.seq
        reports.push({ body: JSON.parse(body), raw: body, headers: req.headers, at: Date.now() })
      } else {
        reports.push({ refused: result.reason })
      }
      res.statusCode = result.ok ? workerStatus : 401
      res.end()
    })

    child = spawn(process.execPath, [agentPath], {
      env: {
        PATH: process.env.PATH,
        STATUS_URL: `${worker.url}/report`,
        STATUS_KEY: KEY,
        STATUS_SERVER: 'heynaija-staging',
        STATUS_EVERY_S: '60',
        STATUS_ACCESS_CLIENT_ID: 'access-id',
        STATUS_ACCESS_CLIENT_SECRET: ACCESS_SECRET,
        STATUS_PROXY_URL: proxy.url,
        STATUS_KRATOS_URL: `${kratos.url}/health/ready`,
        STATUS_STATE_DIR: join(dir, 'state'),
        STATUS_PROXY_STATE_DIR: join(dir, 'proxy-state'),
        STATUS_PROC_DIR: join(dir, 'proc'),
        STATUS_HEARTBEAT: join(dir, 'heartbeat'),
        // As if compose had passed it more of .env than it does.
        POSTGRES_PASSWORD: ENV_MARKER,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    child.stdout.on('data', (d) => (output += d))
    child.stderr.on('data', (d) => (output += d))
  })

  after(async () => {
    child?.kill('SIGTERM')
    await Promise.all([proxy?.close(), kratos?.close(), worker?.close()])
    await rm(dir, { recursive: true, force: true })
  })

  test('sends a signed report at once, with the Access token, and keeps its heartbeat', async () => {
    const first = await waitFor(reports, (r) => r.body, 3000, 'at start')
    assert.equal(first.headers['x-status-server'], 'staging')
    assert.equal(first.headers['cf-access-client-id'], 'access-id')
    assert.equal(first.headers['cf-access-client-secret'], ACCESS_SECRET)
    assert.equal(first.body.server, 'staging')
    assert.equal(first.body.role, 'app')
    assert.equal(first.body.serving, 'main')
    assert.equal(typeof first.body.answers.web, 'number')
    assert.equal(typeof first.body.answers.api, 'number')
    assert.equal(typeof first.body.answers.kratos, 'number')
    assert.equal(first.body.host.memTotalMiB, 3906)
    assert.deepEqual(first.body.release, { commit: 'bbbbbbb', since: '2026-12-08T09:00:00Z' })
    assert.equal(first.body.statusFile.continuousBackup.backups, 3)
    assert.equal(first.body.deploy, null)
    assert.ok(Date.now() - Number(await readFile(join(dir, 'heartbeat'), 'utf8')) < 5000)
    assert.match(output, /sending staging's status to http:\/\/127\.0\.0\.1:\d+ every 60 seconds/)
  })

  test('sends a deploy’s step at once, with which copy serves and the requests since it began', async () => {
    const started = Date.now()
    await writeFile(join(dir, 'state/deploy-steps'), `${started} start ${release}\n`)
    await waitFor(reports, (r) => r.body?.deploy?.steps?.length === 1, 2500, 'with the start step')
    // Members' requests while the stand-in serves: 40, 2 of them failed.
    counts = {
      ...counts,
      web: { requests: 30, status5xx: 2, buckets: bucketsOf(new Array(30).fill(40)) },
      api: { requests: 10, status5xx: 0, buckets: bucketsOf(new Array(10).fill(15)) },
    }
    await writeFile(join(dir, 'proxy-state/standin'), '')
    await writeFile(join(dir, 'state/deploy-steps'), `${started} start ${release}\n${started + 500} to-standin ${release}\n`)
    const second = await waitFor(reports, (r) => r.body?.deploy?.steps?.length === 2, 2500, 'with the to-standin step')
    assert.equal(second.body.serving, 'standin')
    assert.deepEqual(second.body.deploy.requests, { answered: 40, failed: 2 })
    assert.equal(second.body.deploy.release, release)
    assert.equal(second.body.deploy.finished, false)
    assert.equal(second.body.traffic.web, 30)
    assert.equal(second.body.traffic.status5xx, 2)
    // 30 at 40 ms, all in the 25–50 ms bucket: 95% into it.
    assert.equal(second.body.traffic.p95WebMs, 49)

    await rm(join(dir, 'proxy-state/standin'))
    await writeFile(join(dir, 'state/deploy-steps'), `${started} start ${release}\n${started + 500} to-standin ${release}\n${started + 900} done ${release}\n`)
    const done = await waitFor(reports, (r) => r.body?.deploy?.finished, 2500, 'with the deploy done')
    assert.equal(done.body.deploy.ok, true)
    assert.equal(done.body.serving, 'main')
  })

  test('counts failed sends, says so once, and recovers', async () => {
    workerStatus = 503
    const before = reports.length
    await writeFile(join(dir, 'state/deploy-steps'), `${Date.now()} start ${release}\n`)
    await waitFor(() => reports.slice(before), (r) => r.body?.deploy?.steps?.length === 1, 2500, 'for the failing send')
    workerStatus = 200
    await writeFile(join(dir, 'state/deploy-steps'), `${Date.now()} start ${release}\n${Date.now()} migrate ${release}\n`)
    const next = await waitFor(() => reports.slice(before), (r) => r.body?.deploy?.steps?.length === 2, 2500, 'after the failing send')
    assert.equal(next.body.agent.failedSends, 1)
    assert.match(output, /sending failed: the status page answered 503/)
  })

  test('every report was taken, seq always went up, and none held a secret', () => {
    assert.deepEqual(reports.filter((r) => r.refused), [])
    for (const r of reports.filter((r) => r.raw)) {
      for (const secret of [KEY, ACCESS_SECRET, ENV_MARKER, dir]) assert.ok(!r.raw.includes(secret), `a report held ${secret}`)
    }
    assert.ok(!output.includes(KEY) && !output.includes(ACCESS_SECRET) && !output.includes(ENV_MARKER), 'the log held a secret')
  })
})

describe('the agent, without its settings', () => {
  test('stays up, says why without the values, keeps its heartbeat, and sends nothing', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'status-agent-'))
    const child = spawn(process.execPath, [agentPath], {
      env: { PATH: process.env.PATH, STATUS_KEY: 'not-a-key-marker', STATUS_HEARTBEAT: join(dir, 'heartbeat') },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let output = ''
    child.stdout.on('data', (d) => (output += d))
    child.stderr.on('data', (d) => (output += d))
    try {
      await new Promise((r) => setTimeout(r, 1500))
      assert.equal(child.exitCode, null, 'it stopped')
      assert.match(output, /not sending: STATUS_URL is not set in \.env; STATUS_KEY in \.env is not 64 hex characters/)
      assert.ok(!output.includes('not-a-key-marker'))
      assert.ok(Number(await readFile(join(dir, 'heartbeat'), 'utf8')) > 0)
    } finally {
      child.kill('SIGTERM')
      await rm(dir, { recursive: true, force: true })
    }
  })
})
