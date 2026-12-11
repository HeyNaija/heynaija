// What the Worker keeps over time: when each server was last heard from, one point a
// minute for 7 days, and the last deploys. The clock is a fake one, set by each test.

import { createScheduledController } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import worker from '../src/worker'
import { OPS, accessToken, clearOutside, fetchWorker, forgetPublicData, ownerData, publicData, publishAccessKeys, sampleReport, send, serverIn, stubOutside } from './helpers'

let now = Date.parse('2027-01-04T10:00:05Z')
const at = (ms: number) => {
  now = ms
  vi.setSystemTime(ms)
}
const later = (ms: number) => at(now + ms)

async function cron(): Promise<void> {
  await worker.scheduled(createScheduledController({ scheduledTime: new Date(now), cron: '* * * * *' }), env)
}

async function history(server: string, hours = 24): Promise<Record<string, any>[]> {
  const res = await fetchWorker(`${OPS}/history?server=${server}&hours=${hours}`, { headers: { 'Cf-Access-Jwt-Assertion': await accessToken() } })
  expect(res.status).toBe(200)
  return (await res.json<{ points: Record<string, any>[] }>()).points
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  at(now)
  stubOutside()
  await publishAccessKeys()
})
afterEach(() => {
  clearOutside()
  vi.useRealTimers()
})

describe('heard from', () => {
  it('is "never" for a server that has not reported, then ok, late after 30 seconds and silent after 90', async () => {
    expect(serverIn(await ownerData(), 'video-worker').heard).toEqual({ state: 'never', at: null, ageS: null })
    expect((await send('video-worker', sampleReport('video-worker'))).status).toBe(204)
    const sentAt = now
    expect(serverIn(await ownerData(), 'video-worker').heard).toEqual({ state: 'ok', at: sentAt, ageS: 0 })
    later(30_000)
    expect(serverIn(await ownerData(), 'video-worker').heard.state).toBe('ok')
    later(1_000)
    expect(serverIn(await ownerData(), 'video-worker').heard).toEqual({ state: 'late', at: sentAt, ageS: 31 })
    later(59_000)
    expect(serverIn(await ownerData(), 'video-worker').heard.state).toBe('late')
    later(1_000)
    const silent = serverIn(await ownerData(), 'video-worker')
    expect(silent.heard).toEqual({ state: 'silent', at: sentAt, ageS: 91 })
    // Its last numbers stay, with their time.
    expect(silent.report.host.memUsedMiB).toBe(3412)
    expect((await send('video-worker', sampleReport('video-worker'))).status).toBe(204)
    expect(serverIn(await ownerData(), 'video-worker').heard.state).toBe('ok')
  })

  it('says since when the stand-in serves, by the Worker\'s clock', async () => {
    await send('staging', sampleReport('staging'))
    later(10_000)
    const switched = now
    await send('staging', sampleReport('staging', { serving: 'standin' }))
    later(10_000)
    await send('staging', sampleReport('staging', { serving: 'standin' }))
    let staging = serverIn(await ownerData(), 'staging')
    expect([staging.serving, staging.servingSince]).toEqual(['standin', switched])
    later(10_000)
    await send('staging', sampleReport('staging'))
    staging = serverIn(await ownerData(), 'staging')
    expect([staging.serving, staging.servingSince]).toEqual(['main', now])
  })
})

describe('one point a minute', () => {
  it('adds up the reports of each minute, and the Cron Trigger writes a minute that has ended', async () => {
    at(Date.parse('2027-01-05T09:00:00Z'))
    const traffic = (web: number, api: number, p95WebMs: number) => ({ seconds: 10, web, api, web5xx: 1, api5xx: 0, status5xx: 1, p95WebMs, p95ApiMs: 20, proxyRestarted: false })
    const host = (cpu: number) => ({ cores: 4, load1: cpu * 4, load5: 0, load15: 0, cpu, memUsedMiB: 3000 + cpu * 1000, memTotalMiB: 16000 })
    await send('production', sampleReport('production', { traffic: traffic(10, 20, 100), host: host(0.1) }))
    later(10_000)
    await send('production', sampleReport('production', { traffic: traffic(30, 40, 300), host: host(0.3), serving: 'standin' }))
    later(10_000)
    await send('production', sampleReport('production', { traffic: traffic(5, 5, 50), host: host(0.2), answers: { web: null, api: 4, kratos: 3 } }))
    // The minute going on is in the history already, from memory.
    let points = await history('production', 1)
    expect(points.at(-1)).toMatchObject({ at: Date.parse('2027-01-05T09:00:00Z'), reports: 3, web: 45, api: 65, web5xx: 3 })
    later(45_000)
    await cron()
    points = await history('production', 1)
    expect(points.at(-1)).toEqual({
      at: Date.parse('2027-01-05T09:00:00Z'),
      reports: 3,
      cpu: 0.2,
      load1: 1.2,
      memUsedMiB: 3200,
      memTotalMiB: 16000,
      web: 45,
      api: 65,
      web5xx: 3,
      api5xx: 0,
      p95WebMs: 300,
      p95ApiMs: 20,
      standin: true,
      unanswered: 1,
    })
    // A report in the next minute starts a new point.
    await send('production', sampleReport('production', { traffic: traffic(1, 1, 10), host: host(0.5) }))
    points = await history('production', 1)
    expect(points.map((p) => [new Date(p.at).toISOString(), p.reports])).toEqual([
      ['2027-01-05T09:00:00.000Z', 3],
      ['2027-01-05T09:01:00.000Z', 1],
    ])
  })

  it('keeps 7 days, and drops what is older once an hour', async () => {
    at(Date.parse('2027-01-10T08:00:00Z'))
    await send('staging', sampleReport('staging'))
    later(60_000)
    await cron()
    expect((await history('staging', 168)).some((p) => p.at === Date.parse('2027-01-10T08:00:00Z'))).toBe(true)
    later(7 * 86_400_000 + 3600_000)
    await send('staging', sampleReport('staging'))
    await cron()
    const kept = await history('staging', 168)
    expect(kept.some((p) => p.at === Date.parse('2027-01-10T08:00:00Z'))).toBe(false)
    expect(kept.length).toBe(1)
  })

  it('answers only for a server it knows, and for 1 to 168 hours', async () => {
    const token = await accessToken()
    expect((await fetchWorker(`${OPS}/history?server=elsewhere`, { headers: { 'Cf-Access-Jwt-Assertion': token } })).status).toBe(404)
    const res = await fetchWorker(`${OPS}/history?server=staging&hours=100000`, { headers: { 'Cf-Access-Jwt-Assertion': token } })
    expect((await res.json<{ hours: number }>()).hours).toBe(168)
  })
})

describe('deploys', () => {
  it('keeps each step as it arrives, and the last 20 deploys of each server, newest first', async () => {
    at(Date.parse('2027-01-20T12:00:00Z'))
    const startedAt = now
    const deploy = (steps: string[], finished = false) => ({
      release: 'abcdef1234567890abcdef1234567890abcdef12',
      startedAt,
      steps: steps.map((step, i) => ({ at: startedAt + i * 1000, step })),
      finished,
      ok: finished ? true : null,
      requests: { answered: 10 * steps.length, failed: 0, proxyRestarted: false },
    })
    await send('production', sampleReport('production', { deploy: deploy(['start', 'migrate']) }))
    later(2_000)
    await send('production', sampleReport('production', { deploy: deploy(['start', 'migrate', 'standin-start', 'to-standin']) }))
    let production = serverIn(await ownerData(), 'production')
    expect(production.deploys[0]).toEqual(deploy(['start', 'migrate', 'standin-start', 'to-standin']))
    later(2_000)
    await send('production', sampleReport('production', { deploy: deploy(['start', 'migrate', 'standin-start', 'to-standin', 'done'], true) }))
    production = serverIn(await ownerData(), 'production')
    expect(production.deploys[0].steps.at(-1).step).toBe('done')
    expect(production.deploys[0].requests).toEqual({ answered: 50, failed: 0, proxyRestarted: false })

    for (let i = 1; i <= 21; i++) {
      later(60_000)
      await send('production', sampleReport('production', { deploy: { ...deploy(['start', 'done'], true), startedAt: now } }))
    }
    production = serverIn(await ownerData(), 'production')
    expect(production.deploys.length).toBe(20)
    expect(production.deploys[0].startedAt).toBe(now)
    expect(production.deploys.every((d: { startedAt: number }, i: number, all: { startedAt: number }[]) => i === 0 || all[i - 1]!.startedAt > d.startedAt)).toBe(true)
  })

  it('keeps the requests of a finished deploy when a restarted agent sends it again without them', async () => {
    at(Date.parse('2027-01-20T13:00:00Z'))
    const deploy = (startedAt: number, finished: boolean, requests: { answered: number; failed: number; proxyRestarted: boolean } | null) => ({
      release: 'abcdef1234567890abcdef1234567890abcdef12',
      startedAt,
      steps: [{ at: startedAt, step: 'start' }, ...(finished ? [{ at: startedAt + 36_000, step: 'done' }] : [])],
      finished,
      ok: finished ? true : null,
      requests,
    })
    const counted = { answered: 7, failed: 0, proxyRestarted: false }
    const first = now
    await send('staging', sampleReport('staging', { deploy: deploy(first, true, counted) }))
    later(2 * 3600_000)
    // The agent restarted: it reads the same deploy from deploy-steps, but its counts are gone.
    await send('staging', sampleReport('staging', { deploy: deploy(first, true, null) }))
    expect(serverIn(await ownerData(), 'staging').deploys[0].requests).toEqual(counted)

    // A deploy still running when the agent restarted keeps no part-way counts.
    const second = now
    await send('staging', sampleReport('staging', { deploy: deploy(second, false, { answered: 3, failed: 0, proxyRestarted: false }) }))
    later(10_000)
    await send('staging', sampleReport('staging', { deploy: deploy(second, true, null) }))
    const staging = serverIn(await ownerData(), 'staging')
    expect(staging.deploys[0].requests).toBeNull()
    expect(staging.deploys[1].requests).toEqual(counted)
  })
})

describe('the outside checks', () => {
  it('ask each site once a minute; the owner sees how fast, the public only whether it answered', async () => {
    at(Date.parse('2027-01-21T12:00:00Z'))
    const { answer, asked } = await import('./helpers')
    answer((url) => (url.hostname === 'staging.heynaija.ng' ? new Response('bad gateway', { status: 502 }) : undefined))
    await cron()
    expect(asked.filter((url) => url.endsWith('/healthz')).sort()).toEqual(['https://heynaija.ng/healthz', 'https://staging.heynaija.ng/healthz'])
    const data = await ownerData()
    expect(serverIn(data, 'production').outside).toMatchObject({ ok: true, status: 200, error: null })
    expect(serverIn(data, 'staging').outside).toMatchObject({ ok: false, status: 502, error: 'answered 502' })
    expect(serverIn(data, 'video-worker').outside).toBe(null)

    answer((url) => {
      if (url.hostname === 'heynaija.ng') throw new TypeError('connection refused')
      return undefined
    })
    later(60_000)
    await cron()
    expect(serverIn(await ownerData(), 'production').outside).toMatchObject({ ok: false, status: null, ms: null, error: 'could not connect' })
  })

  it("ask each LiveKit server once a minute, apart from its site", async () => {
    at(Date.parse('2027-01-21T12:00:00Z'))
    const { answer, asked } = await import('./helpers')
    answer(async (url) => {
      if (url.hostname === 'rtc.heynaija.ng') throw new TypeError('connection refused')
      return undefined
    })
    await cron()
    // Staging has no LiveKit server (taken down 9 December 2026), so only production's is asked.
    expect(asked.filter((url) => url.startsWith('https://rtc'))).toEqual(['https://rtc.heynaija.ng/'])
    const owner = await ownerData()
    expect(serverIn(owner, 'production').livekit).toMatchObject({ site: 'https://rtc.heynaija.ng', outside: { ok: false, error: 'could not connect' } })
    expect(serverIn(owner, 'production').outside).toMatchObject({ ok: true })
    expect(serverIn(owner, 'staging').livekit).toBe(null)
    expect(serverIn(owner, 'video-worker').livekit).toBe(null)

    clearOutside()
    stubOutside()
    later(60_000)
    await cron()
    await forgetPublicData()
    const everyone = await publicData()
    expect(serverIn(everyone, 'production').livekit).toEqual({ site: 'https://rtc.heynaija.ng', outside: { at: Date.parse('2027-01-21T12:01:00Z'), ok: true } })
    expect(serverIn(everyone, 'staging').livekit).toBe(null)
  })
})
