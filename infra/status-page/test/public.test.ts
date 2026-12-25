// The public view (status.heynaija.ng) holds only what is on its allow-list
// (views.ts, publicView), and status.heynaija.ng serves nothing else.

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { OPS, STATUS, accessToken, clearOutside, fetchWorker, forgetPublicData, ownerData, publicData, publishAccessKeys, sampleReport, send, serverIn, stubOutside } from './helpers'

beforeEach(async () => {
  await forgetPublicData()
  stubOutside()
  await publishAccessKeys()
})
afterEach(clearOutside)

/** Every owner-only value in a report, set to a marker: a word, or a number seen nowhere else. */
const NUMBERS = [271828182, 314159265, 161803398, 141421356, 173205080, 223606797, 244948974, 264575131, 282842712, 316227766, 331662479, 346410161]
const MARK = 'MARKER'

function markedReport(server: string): Record<string, unknown> {
  const base = sampleReport(server)
  const file = base.statusFile as Record<string, any>
  const [a, b, c, d, e, f, g, h, i, j, k, l] = NUMBERS
  return {
    ...base,
    secret: `${MARK}-top-level`,
    agent: { startedAt: `${MARK}-agent`, everyS: a, failedSends: b },
    host: { cores: c, load1: d, load5: d, load15: d, cpu: e, memUsedMiB: f, memTotalMiB: g },
    answers: { web: h, api: i, kratos: j },
    traffic: { seconds: k, web: l, api: a, web5xx: b, api5xx: c, status5xx: d, p95WebMs: e, p95ApiMs: f, proxyRestarted: false, extra: `${MARK}-traffic` },
    statusFile: {
      ...file,
      newField: `${MARK}-new-field`,
      tookS: g,
      checks: [
        ...file.checks.map((check: Record<string, unknown>) => ({ ...check, text: `${MARK}-${check.key}`, value: typeof check.value === 'object' && check.value && !('finishedAt' in check.value) && !('lastSentAt' in check.value) ? { percent: h, inUse: i, max: j, waitedS: k } : check.value })),
        { key: `disk:/${MARK}-mount`, level: 'warn', text: `${MARK}-disk`, value: { percent: l } },
        { key: `${MARK}-key`, level: 'bad', text: `${MARK}-unknown-check`, value: { x: a } },
        { key: 'queue:sign-in-mail', level: 'bad', text: `${MARK}-queue-text`, value: { waitedS: b } },
      ],
      services: file.services.map((service: Record<string, unknown>) => ({ ...service, cpu: c, memMiB: d, exitCode: e, extra: `${MARK}-service` })),
      queues: [{ name: `${MARK}-queue`, paused: false, waitedS: f }],
      openProblems: [{ key: `${MARK}-problem-key`, since: g, text: `${MARK}-problem-text` }],
      signups: { total: j, today: k, last7Days: l, lastAt: a },
      continuousBackup: { ...file.continuousBackup, status: `${MARK}-backup-status`, backups: h, storedBytes: i, lastFullAt: `${MARK}-full`, lastDiffAt: `${MARK}-diff` },
    },
  }
}

function leaves(value: unknown, path = ''): string[] {
  if (Array.isArray(value)) return value.length ? value.flatMap((item) => leaves(item, `${path}[]`)) : [`${path}[]`]
  if (value && typeof value === 'object') {
    return Object.entries(value).flatMap(([key, item]) => leaves(item, path.endsWith('.boxes') ? `${path}.<box>` : path ? `${path}.${key}` : key))
  }
  return [path]
}

const RUN = ['id', 'number', 'status', 'conclusion', 'event', 'sha', 'pull', 'title', 'createdAt', 'startedAt', 'updatedAt', 'url']
const JOB = ['name', 'status', 'conclusion', 'startedAt', 'completedAt', 'url']
const runs = (w: string) => [
  ...RUN.map((f) => `github.workflows.${w}.current.${f}`),
  ...JOB.map((f) => `github.workflows.${w}.current.jobs[].${f}`),
  `github.workflows.${w}.current.jobs`,
  `github.workflows.${w}.current.jobs[]`,
  `github.workflows.${w}.current`,
  `github.workflows.${w}.waiting`,
  ...RUN.map((f) => `github.workflows.${w}.recent[].${f}`),
  `github.workflows.${w}.recent[].jobs`,
  `github.workflows.${w}.recent[]`,
  `github.workflows.${w}`,
]

/** Every field the public view may have. A new one must be added here on purpose. */
const ALLOWED = new Set([
  'version', 'view', 'at',
  ...['name', 'role', 'site', 'heard.state', 'heard.at', 'heard.ageS', 'outside', 'outside.at', 'outside.ok', 'livekit', 'livekit.site', 'livekit.outside', 'livekit.outside.at', 'livekit.outside.ok', 'serving', 'servingSince',
    'release', 'release.commit', 'release.since', 'release.upToDate', 'release.branchHead', 'release.by', 'release.run', 'release.run.number', 'release.run.url', 'release.run.title', 'release.run.pull',
    'releases[]', 'releases[].at', 'releases[].commit',
    'services[]', 'services[].service', 'services[].state', 'services[].health', 'services[].image',
    'answering', 'answering.web', 'answering.api', 'answering.kratos',
    'boxes.<box>',
    'backups.walSentAt', 'backups.nightlyAt', 'backups.continuousAt', 'backups.earliestRestoreAt',
    'statusFileAt',
    'deploys[]', 'deploys[].release', 'deploys[].startedAt', 'deploys[].steps[]', 'deploys[].steps[].at', 'deploys[].steps[].step', 'deploys[].finished', 'deploys[].ok',
    'deploys[].requests', 'deploys[].requests.answered', 'deploys[].requests.failed', 'deploys[].requests.proxyRestarted',
  ].map((field) => `servers[].${field}`),
  'github.checkedAt',
  ...runs('staging'),
  ...runs('production'),
  'github.heads.main', 'github.heads.staging',
  'github.comingNext', 'github.comingNext.aheadBy',
  'github.comingNext.pulls[]', 'github.comingNext.pulls[].number', 'github.comingNext.pulls[].title', 'github.comingNext.pulls[].mergedAt',
  'github.comingNext.mainOnly[]', 'github.comingNext.mainOnly[].sha', 'github.comingNext.mainOnly[].title', 'github.comingNext.mainOnly[].at',
  'github.comingNext.openPull', 'github.comingNext.openPull.number', 'github.comingNext.openPull.title', 'github.comingNext.openPull.url',
])

describe('the public view', () => {
  it('holds none of the owner-only values, given reports full of markers', async () => {
    for (const server of ['production', 'video-worker', 'staging']) expect((await send(server, markedReport(server))).status).toBe(204)
    // Refused reports and a failing outside check, for the owner only.
    await send('staging', sampleReport('staging'), { key: 'f'.repeat(64) })
    const owner = JSON.stringify(await ownerData())
    // The markers did arrive: the owner's view has them all.
    expect(owner).toContain(MARK)
    for (const n of NUMBERS) expect(owner).toContain(String(n))

    const data = await publicData()
    const text = JSON.stringify(data)
    expect(text).not.toContain(MARK)
    for (const n of NUMBERS) expect(text).not.toContain(String(n))
    // Nor the token's end, the refusals, or how long the sites took to answer.
    for (const word of ['expiresAt', 'rateRemaining', 'refused', 'keySet', '"report"', '"seq"', '"ms"', '"error"', 'github-test-token', '2027-12-08']) {
      expect(text).not.toContain(word)
    }

    // The page made from it holds none of them either, nor the owner's parts.
    for (const app of ['production', 'staging']) {
      const page = await (await fetchWorker(`${STATUS}/?app=${app}`)).text()
      expect(page).toContain('How HeyNaija runs')
      expect(page).not.toContain(MARK)
      for (const n of NUMBERS) expect(page).not.toContain(String(n))
      for (const word of ['expiresAt', 'rateRemaining', 'refused', 'keySet', '"report"', 'github-test-token', 'owner only', 'Sign-ups', 'Numbers to watch', 'requests/s', ' cores', 'memory ']) {
        expect(page).not.toContain(word)
      }
    }
    // The owner's page has them.
    const ownerPage = await (await fetchWorker(`${OPS}/?app=staging`, { headers: { 'Cf-Access-Jwt-Assertion': await accessToken() } })).text()
    expect(ownerPage).toContain(MARK)
    expect(ownerPage).toContain('Numbers to watch')
  })

  it('has only the fields on its allow-list', async () => {
    for (const server of ['production', 'video-worker', 'staging']) await send(server, markedReport(server))
    await forgetPublicData()
    const paths = new Set(leaves(await publicData()))
    expect([...paths].filter((path) => !ALLOWED.has(path))).toEqual([])
    // And what it is for is there.
    for (const path of ['servers[].heard.state', 'servers[].release.run.pull', 'servers[].deploys[].steps[].step', 'servers[].boxes.<box>', 'github.workflows.staging.current.jobs[].name', 'github.comingNext.pulls[].title']) {
      expect(paths).toContain(path)
    }
  })

  it("gives each box its worst check's level, and only for checks it knows", async () => {
    await send('staging', markedReport('staging'))
    await forgetPublicData()
    const staging = (await publicData()).servers.find((s: { name: string }) => s.name === 'staging')
    expect(staging.boxes).toEqual({
      'continuous-backup': 'ok',
      'nightly-backup': 'ok',
      postgres: 'ok',
      server: 'warn',
      queues: 'bad',
      web: 'ok',
    })
    expect(staging.answering).toEqual({ web: true, api: true, kratos: true })
    expect(staging.services).toEqual([
      { service: 'web', state: 'running', health: 'healthy', image: expect.stringMatching(/^heynaija-web:[0-9a-f]{40}$/) },
      { service: 'api', state: 'running', health: 'healthy', image: expect.stringMatching(/^heynaija-api:[0-9a-f]{40}$/) },
      { service: 'proxy', state: 'running', health: 'healthy', image: 'nginx:1.30.8-alpine' },
    ])
    expect(Object.values(staging.backups).every((t) => typeof t === 'number')).toBe(true)
    expect(staging.deploys[0].requests).toEqual({ answered: 161, failed: 0, proxyRestarted: false })
  })

  it('drops a value that does not look as it should, rather than pass it on', async () => {
    const report = sampleReport('staging', {
      release: { commit: 'not-a-commit <script>', since: 'yesterday' },
      deploy: { release: 'abc1234', startedAt: Date.now(), steps: [{ at: Date.now(), step: 'Start; rm -rf' }, { at: 'soon', step: 'migrate' }], finished: false, ok: null, requests: null },
    })
    const file = report.statusFile as Record<string, any>
    file.services = [{ service: 'Web App!', state: 'running', health: 'healthy', image: 'x' }, { service: 'web', state: 'MARKER', health: 'MARKER', image: 'MARKER:<b>' }]
    file.releases = [{ at: 'MARKER', commit: 'abc1234' }]
    await send('staging', report)
    await forgetPublicData()
    const staging = serverIn(await publicData(), 'staging')
    expect(staging.release).toBe(null)
    expect(staging.deploys[0].steps).toEqual([])
    expect(staging.services).toEqual([{ service: 'web', state: null, health: null, image: null }])
    expect(staging.releases).toEqual([])
  })

  it('is kept 10 seconds in each data centre, 2 seconds while a server deploys', async () => {
    const kept = async (path: string) => (await caches.default.match(new Request(`${STATUS}${path}`)))?.headers.get('cache-control')
    const report = sampleReport('staging')
    const deploy = report.deploy as Record<string, any>
    const started = Date.now() + 60_000
    await send('staging', { ...report, deploy: { ...deploy, startedAt: started, steps: [{ at: started, step: 'start' }], finished: false, ok: null } })
    await fetchWorker(`${STATUS}/data`)
    await fetchWorker(`${STATUS}/`)
    expect(await kept('/data')).toBe('public, max-age=2')
    expect(await kept('/?app=production')).toBe('public, max-age=2')
    await forgetPublicData()
    await send('staging', { ...report, deploy: { ...deploy, startedAt: started, steps: [{ at: started, step: 'start' }, { at: started + 40_000, step: 'done' }], finished: true, ok: true } })
    const res = await fetchWorker(`${STATUS}/data`)
    expect(await kept('/data')).toBe('public, max-age=10')
    const first = await res.json<{ at: number }>()
    await new Promise((resolve) => setTimeout(resolve, 30))
    const again = await publicData()
    expect(again.at).toBe(first.at)
    await forgetPublicData()
    expect((await publicData()).at).toBeGreaterThan(first.at)
  })

  it('tells browsers to keep nothing, even when the kept copy says 4 hours', async () => {
    await send('staging', sampleReport('staging'))
    for (const path of ['/data', '/', '/?app=staging']) {
      const fresh = await fetchWorker(`${STATUS}${path}`)
      expect(fresh.headers.get('cache-control')).toBe('no-cache')
      const again = await fetchWorker(`${STATUS}${path}`)
      expect(again.headers.get('cache-control')).toBe('no-cache')
    }
    // Cloudflare hands a kept copy back with the zone's Browser Cache TTL (4 hours by
    // default), not the time it was stored with. Seen on status.heynaija.ng, 2026-12-09.
    const key = new Request(`${STATUS}/data`)
    const copy = await caches.default.match(key)
    const body = await copy!.text()
    await caches.default.put(key, new Response(body, { headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=14400' } }))
    const res = await fetchWorker(`${STATUS}/data`)
    expect(await res.text()).toBe(body)
    expect(res.headers.get('cache-control')).toBe('no-cache')
  })
})

describe('status.heynaija.ng', () => {
  it("serves neither the owner's data nor the report address, even with an Access token", async () => {
    const token = await accessToken()
    const data = await (await fetchWorker(`${STATUS}/data`, { headers: { 'Cf-Access-Jwt-Assertion': token } })).json<{ view: string }>()
    expect(data.view).toBe('public')
    expect((await fetchWorker(`${STATUS}/history?server=staging`, { headers: { 'Cf-Access-Jwt-Assertion': token } })).status).toBe(404)
    expect((await fetchWorker(`${STATUS}/ingest`)).status).toBe(404)
    expect((await fetchWorker(`${STATUS}/ingest`, { method: 'POST', body: '{}' })).status).toBe(405)
    expect((await fetchWorker(`${STATUS}/`)).status).toBe(200)
    expect((await fetchWorker(`${STATUS}/anything`)).status).toBe(404)
  })

  it('is the only other address answered: any other host is not found', async () => {
    expect((await fetchWorker('https://heynaija-status.example.workers.dev/data')).status).toBe(404)
    expect((await fetchWorker('https://heynaija-status.example.workers.dev/')).status).toBe(404)
    expect((await fetchWorker(`${OPS}/anything`)).status).toBe(404)
  })
})
