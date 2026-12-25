// The page (src/page): what the Worker sends on both addresses, which must read without
// JavaScript, and the model the page's script shares with it: each step of a deploy,
// the replay, and the boxes' health.

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { STEPS, appView, atStep, deployFacts, phaseAt, stepIndex } from '../src/page/model'
import { renderComing, renderDocument } from '../src/page/render'
import { CSP } from '../src/page/serve'
import type { PublicData } from '../src/views'
import { HEADS, OPS, STATUS, accessToken, clearOutside, fetchWorker, forgetPublicData, publicData, publishAccessKeys, sampleReport, send, stubOutside } from './helpers'

beforeEach(async () => {
  await forgetPublicData()
  stubOutside()
  await publishAccessKeys()
})
afterEach(clearOutside)

async function page(url: string, init?: RequestInit): Promise<{ res: Response; html: string }> {
  const res = await fetchWorker(url, init)
  return { res, html: await res.text() }
}

describe('the public page', () => {
  it('reads without JavaScript: health, the release, the last deploy and its steps', async () => {
    await send('staging', sampleReport('staging'))
    await send('production', sampleReport('production'))
    const { res, html } = await page(`${STATUS}/?app=staging`)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(html).toContain('<b id="crumb">staging</b>')
    expect(html).toMatch(/href="\?app=staging" data-app="staging" aria-current="page"/)
    expect(html).toContain('Heard from the server')
    expect(html).toContain(`>${HEADS.staging.slice(0, 7)}</a>`)
    expect(html).toContain('Deploy OK')
    expect(html).toContain('took <b>40 s</b>')
    expect(html).toContain('Requests: 161 answered, <b>0 failed</b>')
    expect(html).toContain('The stand-in answered for 16 s')
    for (const [i, step] of STEPS.entries()) expect(html).toContain(`<span class="sr">Step ${i + 1}, done: </span>${step.text.replace(/'/g, '&#39;')}`)
    // Every part, in words, for a reader who cannot use the tree.
    expect(html).toContain('id="part-livekit"')
    expect(html).toContain('Carries the live sound in Gists')
    // What only the script can do is hidden until it runs.
    expect(html).toMatch(/<button class="pill primary" type="button" id="replay" hidden/)
    expect(html).toMatch(/id="zoom" hidden/)
    expect(html).toMatch(/id="pause" aria-pressed="false" hidden/)
    expect(html).toMatch(/<button class="theme-btn" type="button" id="theme" [^>]*hidden>/)
    // The web app's wordmark, and its pale lettering for the dark theme: the theme shows one.
    expect(html).toContain('<img class="wordmark only-light" src="/brand/heynaija-wordmark.webp" alt="HeyNaija" width="132" height="44" loading="lazy">')
    expect(html).toContain('<img class="wordmark only-dark" src="/brand/heynaija-wordmark-dark.webp" alt="HeyNaija" width="132" height="44" loading="lazy">')
    expect(html).toContain('<link rel="icon" href="/brand/heynaija-mark.svg" type="image/svg+xml">')
  })

  it('shows production by default, and caches each application apart', async () => {
    await send('staging', sampleReport('staging'))
    expect((await page(`${STATUS}/`)).html).toContain('<b id="crumb">production</b>')
    expect((await page(`${STATUS}/?app=staging`)).html).toContain('<b id="crumb">staging</b>')
    expect((await page(`${STATUS}/?app=anything`)).html).toContain('<b id="crumb">production</b>')
  })

  it('runs only its own files: a strict CSP, no inline script or style', async () => {
    await send('staging', sampleReport('staging'))
    const { res, html } = await page(`${STATUS}/`)
    expect(res.headers.get('content-security-policy')).toBe(CSP)
    expect(CSP).toContain("script-src 'self'")
    expect(CSP).not.toContain('unsafe')
    expect(html).not.toMatch(/<style|\sstyle=|\son[a-z]+=/i)
    // Any script element, in any case.
    const scripts = [...html.matchAll(/<script\b[^>]*>/gi)].map((m) => m[0])
    expect(scripts).toEqual(['<script src="/theme.js">', '<script src="/app.js" defer>', '<script type="application/json" id="status-data">'])
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
  })

  it("gives the script the same public data as /data, and nothing can end its element", async () => {
    await send('staging', sampleReport('staging'))
    const { html } = await page(`${STATUS}/`)
    const json = /<script type="application\/json" id="status-data">(.*?)<\/script\s*>/is.exec(html)?.[1] ?? ''
    expect(json).not.toContain('<')
    const embedded = JSON.parse(json) as { data: PublicData; app: string }
    expect(embedded.app).toBe('production')
    expect(embedded.data.view).toBe('public')
    expect(Object.keys(embedded.data).sort()).toEqual(Object.keys(await publicData()).sort())
  })

  it('escapes what others wrote: pull request titles and the data', () => {
    const data = { version: 1, view: 'public', at: Date.now(), servers: [], github: { checkedAt: null, workflows: { staging: null, production: null }, heads: { main: null, staging: null }, comingNext: { aheadBy: 1, pulls: [{ number: 7, title: '</script><img src=x onerror=alert(1)>', mergedAt: null }], mainOnly: [], openPull: null } } } as unknown as PublicData
    const v = appView(data, 'staging')
    const html = renderComing(v)
    expect(html).not.toContain('<img')
    expect(html).toContain('&lt;/script&gt;&lt;img src=x onerror=alert(1)&gt;')
    const doc = renderDocument({ data, app: 'staging', views: { staging: v, production: appView(data, 'production') } })
    // Only the page's three script elements end: theme.js, app.js and the data.
    expect(doc.match(/<\/script\s*>/gi)?.length).toBe(3)
  })
})

describe("the owner's page", () => {
  it('needs Access, and adds the numbers to watch', async () => {
    await send('staging', sampleReport('staging'))
    expect((await fetchWorker(`${OPS}/`)).status).toBe(401)
    const { res, html } = await page(`${OPS}/?app=staging`, { headers: { 'Cf-Access-Jwt-Assertion': await accessToken() } })
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow')
    expect(res.headers.get('content-security-policy')).toBe(CSP)
    expect(html).toContain('<meta name="robots" content="noindex, nofollow">')
    expect(html).toContain('Numbers to watch')
    expect(html).toContain('load 0.41 of 4 cores')
    expect(html).toContain('12 of 100 database connections are in use.')
    expect(html).toContain('11.8 requests/s')
  })

  it('counts the sign-ups, and says so when the report has no count', async () => {
    const headers = { 'Cf-Access-Jwt-Assertion': await accessToken() }
    const report = sampleReport('staging')
    await send('staging', report)
    const { html } = await page(`${OPS}/?app=staging`, { headers })
    expect(html).toContain('<span>12 today</span>')
    expect(html).toContain('<b>80</b> in the last 7 days')
    expect(html).toContain('<b>1,234</b> members in all')
    expect(html).toContain('Last sign-up 5 min ago')
    // A server whose health-check.sh does not count them yet, or whose Postgres did not answer.
    for (const signups of [undefined, null, { total: 'many', today: 1, last7Days: 1 }]) {
      await send('staging', { ...report, statusFile: { ...(report.statusFile as object), signups } })
      const without = await page(`${OPS}/?app=staging`, { headers })
      expect(without.html).toContain('The last report had no count.')
      expect(without.html).not.toContain('Last sign-up')
    }
    // Before anyone has joined.
    await send('staging', { ...report, statusFile: { ...(report.statusFile as object), signups: { total: 0, today: 0, last7Days: 0, lastAt: null } } })
    const empty = await page(`${OPS}/?app=staging`, { headers })
    expect(empty.html).toContain('<span>0 today</span>')
    expect(empty.html).toContain('Nobody has joined yet')
  })
})

describe('a deploy, step by step', () => {
  it('maps each step deploy.sh writes to one of the 8 shown', () => {
    const keys = ['start', 'migrate', 'standin-start', 'proxy-start', 'standin-check', 'to-standin', 'main-replace', 'main-check', 'to-main', 'standin-stop', 'rest', 'done']
    expect(keys.map(stepIndex)).toEqual([0, 1, 2, 2, 3, 4, 5, 5, 6, 7, 7, 7])
    expect(stepIndex('failed')).toBe(-1)
    expect(STEPS).toHaveLength(8)
  })

  it('moves requests to the stand-in and back, and the new release from the stand-in to main', () => {
    const at = (step: string) => {
      const p = phaseAt(step)
      return [p.serving, p.main, p.standin, p.pg, p.mainNew]
    }
    expect(at('migrate')).toEqual(['main', 'ok', 'idle', 'prog', false])
    expect(at('standin-start')).toEqual(['main', 'ok', 'prog', 'ok', false])
    expect(at('to-standin')).toEqual(['standin', 'ok', 'ok', 'ok', false])
    expect(at('main-replace')).toEqual(['standin', 'prog', 'ok', 'ok', true])
    expect(at('to-main')).toEqual(['main', 'ok', 'ok', 'ok', true])
    expect(at('standin-stop')).toEqual(['main', 'ok', 'stopping', 'ok', true])
    expect(at('done')).toEqual(['main', 'ok', 'idle', 'ok', true])
    expect(at('failed')[1]).toBe('bad')
  })

  it('works out how long it took, how long the stand-in answered, and the requests', () => {
    const report = sampleReport('staging')
    const deploy = report.deploy as { release: string; startedAt: number; steps: { at: number; step: string }[] }
    const facts = deployFacts({ ...deploy, finished: true, ok: true, requests: { answered: 161, failed: 0, proxyRestarted: false } }, null)
    expect(facts.tookMs).toBe(40_000)
    expect(facts.standinMs).toBe(16_000)
    expect([facts.answered, facts.failed, facts.running]).toEqual([161, 0, false])
    const running = deployFacts({ ...deploy, steps: deploy.steps.slice(0, 5), finished: false, ok: null, requests: null }, null)
    expect([running.running, running.tookMs, running.stepIndex]).toEqual([true, null, 4])
  })

  it('shows a deploy going on: the stand-in answering with the new release', async () => {
    const report = sampleReport('staging', { serving: 'standin' })
    const deploy = report.deploy as { startedAt: number; steps: { at: number; step: string }[] }
    await send('staging', { ...report, deploy: { ...deploy, release: 'c0ffee1', startedAt: Date.now() + 1000, steps: deploy.steps.slice(0, 7).map((s) => ({ ...s, at: s.at + 200_000 })), finished: false, ok: null } })
    await forgetPublicData()
    const v = appView((await publicData()) as PublicData, 'staging')
    expect(v.deploy?.running).toBe(true)
    expect(v.phase.serving).toBe('standin')
    expect(v.boxes.main.state).toBe('prog')
    expect(v.boxes.main.chips.map((c) => c.text)).toEqual(['c0ffee1'])
    expect(v.boxes.standin.chips.map((c) => c.text)).toEqual(['answering', 'c0ffee1'])
    expect(v.boxes.proxy.line).toBe('sends requests to the stand-in copy')
    const { html, res } = await page(`${STATUS}/?app=staging`)
    expect(res.headers.get('cache-control')).toBe('no-cache')
    expect((await caches.default.match(new Request(`${STATUS}/?app=staging`)))?.headers.get('cache-control')).toBe('public, max-age=2')
    expect(html).toContain('Deploying now')
    expect(html).toContain('<li class="now"><span class="sr">Step 6, now: </span>Replace the main copy</li>')
  })

  it('replays the last deploy: each step as it was, then the end', async () => {
    // A deploy newer than any other test's, so it is the last one.
    const report = sampleReport('staging')
    const deploy = report.deploy as { startedAt: number; steps: { at: number; step: string }[] }
    const later = 10_000_000
    await send('staging', { ...report, deploy: { ...deploy, startedAt: deploy.startedAt + later, steps: deploy.steps.map((s) => ({ ...s, at: s.at + later })) } })
    await forgetPublicData()
    const v = appView((await publicData()) as PublicData, 'staging')
    const previous = v.previousRelease
    expect(previous).toBe('59f2f2cd5a73da63fd41c23c8f3331c6dd53ff01')
    const migrating = atStep(v, 'migrate', 10)
    expect(migrating.boxes.pg.state).toBe('prog')
    expect(migrating.boxes.main.chips.at(-1)?.text).toBe(previous!.slice(0, 7))
    const away = atStep(v, 'main-check', 90)
    expect(away.phase.serving).toBe('standin')
    expect(away.boxes.main.chips.at(-1)?.text).toBe(HEADS.staging.slice(0, 7))
    const end = atStep(v, 'done', 161, true)
    expect(end.boxes.standin.state).toBe('idle')
    expect(end.replay).toEqual({ step: 'done', answered: 161, done: true })
  })
})

describe('the boxes', () => {
  it("names what is down: LiveKit when it does not answer from outside", async () => {
    await send('production', sampleReport('production'))
    await forgetPublicData()
    const data = (await publicData()) as PublicData
    const production = data.servers.find((s) => s.name === 'production')!
    production.livekit!.outside = { at: Date.now(), ok: false }
    const v = appView(data, 'production')
    expect(v.boxes.livekit.state).toBe('bad')
    expect(v.health).toBe('bad')
    expect(v.trouble.bad).toEqual(['LiveKit'])
    production.livekit!.outside = { at: Date.now(), ok: true }
    expect(appView(data, 'production').boxes.livekit.state).toBe('ok')
  })

  it("shows LiveKit off where there is no LiveKit server (staging), and nothing down", async () => {
    await send('staging', sampleReport('staging'))
    await forgetPublicData()
    const v = appView((await publicData()) as PublicData, 'staging')
    expect(v.boxes.livekit.state).toBe('idle')
    expect(v.boxes.livekit.line).toBe('no server for staging')
    expect(v.trouble.bad).not.toContain('LiveKit')
    const { html } = await page(`${STATUS}/?app=staging`)
    expect(html).toContain('staging has no LiveKit server, so its Gists have no sound')
  })

  it("draws production's video worker from its own server, and staging's from staging's", async () => {
    for (const server of ['production', 'video-worker', 'staging']) await send(server, sampleReport(server))
    await forgetPublicData()
    const data = (await publicData()) as PublicData
    expect(appView(data, 'production').boxes.vw.now[0]).toEqual(['Runs on', 'a server of its own'])
    expect(appView(data, 'staging').boxes.vw.now[0]).toEqual(['Runs on', "staging's server"])
  })
})
