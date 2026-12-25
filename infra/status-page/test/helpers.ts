// What the Worker's tests share: signed reports as the agent sends them, GitHub's
// answers replayed from saved copies (test/github, trimmed from real answers on
// 2026-12-09), and Access tokens signed with a key made for the tests.

import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { vi } from 'vitest'
import { signedHeaders } from '../../deploy/status/sign.mjs'
import worker from '../src/worker'
import compareAhead from './github/compare.json'
import compareBehind from './github/compare-back.json'
import jobsProduction from './github/jobs-production.json'
import jobsStaging from './github/jobs-staging.json'
import pulls from './github/pulls.json'
import runsProduction from './github/runs-production.json'
import runsStaging from './github/runs-staging.json'
import headMain from './github/head-main.txt?raw'
import headStaging from './github/head-staging.txt?raw'

/** The keys in vitest.config.ts. */
export const KEYS: Record<string, string> = { staging: '1'.repeat(64), production: '2'.repeat(64), 'video-worker': '3'.repeat(64) }
export const OPS = 'https://ops.heynaija.ng'
export const STATUS = 'https://status.heynaija.ng'
export const TEAM = 'heynaija-test.cloudflareaccess.com'
export const HEADS = { main: headMain.trim(), staging: headStaging.trim() }

export const store = () => env.STATUS.get(env.STATUS.idFromName('status'))

// seq only goes up, across every test in a file, as an agent's does.
let lastSeq = 1_796_768_000_000
export const nextSeq = () => ++lastSeq

/** A request to the Worker, answered once what it does after answering is done too. */
export async function fetchWorker(input: string, init?: RequestInit): Promise<Response> {
  const ctx = createExecutionContext()
  const res = await worker.fetch(new Request(input, init) as Parameters<typeof worker.fetch>[0], env, ctx)
  await waitOnExecutionContext(ctx)
  return res
}

/** Sends a report as the agent does: signed, with its time and the next seq. */
export async function send(
  server: string,
  report: unknown,
  options: { key?: string; time?: number; seq?: number; body?: string; named?: string; headers?: Record<string, string> } = {},
): Promise<Response> {
  const body = options.body ?? JSON.stringify(report)
  const time = options.time ?? Math.floor(Date.now() / 1000)
  const seq = options.seq ?? nextSeq()
  const named = options.named ?? server
  const headers = {
    'Content-Type': 'application/json',
    ...(await signedHeaders(options.key ?? KEYS[server] ?? '0'.repeat(64), named, time, seq, body)),
    ...options.headers,
  }
  return fetchWorker(`${OPS}/ingest`, { method: 'POST', headers, body })
}

/** A report like the agent's (agent.mjs, report), for a server running `commit`. */
export function sampleReport(server = 'staging', changes: Record<string, unknown> = {}): Record<string, unknown> {
  const now = Date.now()
  const app = server !== 'video-worker'
  const commit = server === 'staging' ? HEADS.staging : HEADS.main
  const started = now - 120_000
  return {
    server,
    role: app ? 'app' : 'video-worker',
    at: new Date(now).toISOString(),
    agent: { startedAt: new Date(now - 3600_000).toISOString(), everyS: 10, failedSends: 0 },
    serving: app ? 'main' : null,
    release: { commit, since: '2026-12-08T23:17:20Z' },
    host: { cores: 4, load1: 0.41, load5: 0.33, load15: 0.25, cpu: 0.12, memUsedMiB: 3412, memTotalMiB: 15990 },
    answers: app ? { web: 12, api: 4, kratos: 3 } : null,
    traffic: app
      ? { seconds: 10, web: 41, api: 77, web5xx: 0, api5xx: 1, status5xx: 1, p95WebMs: 182, p95ApiMs: 38, proxyRestarted: false }
      : null,
    deploy: {
      release: commit,
      startedAt: started,
      steps: [
        ['start', 0], ['migrate', 3000], ['standin-start', 9000], ['standin-check', 14000], ['to-standin', 15000],
        ['main-replace', 16000], ['main-check', 30000], ['to-main', 31000], ['standin-stop', 32000], ['rest', 36000], ['done', 40000],
      ].map(([step, after]) => ({ at: started + (after as number), step })),
      finished: true,
      ok: true,
      requests: { answered: 161, failed: 0 },
    },
    statusFile: {
      version: 1,
      server,
      role: app ? 'app' : 'video-worker',
      at: Math.floor(now / 1000) - 20,
      docker: true,
      checks: [
        { key: 'backup-continuous', level: 'ok', text: 'The last nightly backup of the continuous backup finished 5 hours ago.', value: { ageS: 18000, finishedAt: Math.floor(now / 1000) - 18000 } },
        { key: 'backup-nightly', level: 'ok', text: 'The last nightly backup finished 6 hours ago.', value: { ageS: 21600, finishedAt: Math.floor(now / 1000) - 21600 } },
        { key: 'db-connections', level: 'ok', text: '12 of 100 database connections are in use.', value: { inUse: 12, max: 100 } },
        { key: 'disk:/', level: 'ok', text: 'The disk at / is 41% full.', value: { percent: 41 } },
        { key: 'docker', level: 'ok', text: 'Docker answers.', value: null },
        { key: 'queue:sign-in-mail', level: 'ok', text: 'No sign-in email has waited.', value: { waitedS: 0 } },
        { key: 'service:web', level: 'ok', text: 'The web service is running and healthy.', value: null },
        { key: 'wal', level: 'ok', text: 'Postgres sent its last WAL file 3 minutes ago.', value: { lastSentAt: Math.floor(now / 1000) - 180, lastFailedAt: null } },
      ],
      services: [
        { service: 'web', state: 'running', health: 'healthy', exitCode: 0, image: `heynaija-web:${commit}`, cpu: 0.05, memMiB: 412 },
        { service: 'api', state: 'running', health: 'healthy', exitCode: 0, image: `heynaija-api:${commit}`, cpu: 0.21, memMiB: 380 },
        { service: 'proxy', state: 'running', health: 'healthy', exitCode: 0, image: 'nginx:1.30.8-alpine', cpu: 0.0, memMiB: 9 },
      ],
      queues: [{ name: 'sign-in-mail', paused: false, waitedS: 0 }],
      releases: [
        { at: '2026-12-08T22:30:00Z', commit: '59f2f2cd5a73da63fd41c23c8f3331c6dd53ff01' },
        { at: '2026-12-08T23:17:20Z', commit },
      ],
      openProblems: [],
      signups: { total: 1234, today: 12, last7Days: 80, lastAt: Math.floor(now / 1000) - 300 },
      continuousBackup: { status: 'ok', backups: 9, earliestRestoreAt: Math.floor(now / 1000) - 7 * 86400, lastFullAt: Math.floor(now / 1000) - 86400, lastDiffAt: Math.floor(now / 1000) - 18000, storedBytes: 123456789 },
      tookS: 3,
    },
    ...changes,
  }
}

// --- Outside: GitHub, Access's keys and the sites, all stubbed -------------------------------

type Answer = Response | undefined
let other: ((url: URL, request: Request) => Answer | Promise<Answer>) | null = null
let jwks: unknown = { keys: [] }
export const asked: string[] = []
let githubHeaders: Record<string, string> = {}

/** Headers GitHub adds to every answer, for this test only (a token about to end, say). */
export function githubAdds(headers: Record<string, string>): void {
  githubHeaders = headers
}

/** Answers for this test only, before the saved ones. */
export function answer(handler: (url: URL, request: Request) => Answer | Promise<Answer>): void {
  other = handler
}

function etagOf(body: string): string {
  let hash = 0
  for (let i = 0; i < body.length; i++) hash = (hash * 31 + body.charCodeAt(i)) | 0
  return `"${(hash >>> 0).toString(16)}"`
}

export const GITHUB: Record<string, unknown> = {
  'actions/workflows/deploy-staging.yml/runs': runsStaging,
  'actions/workflows/deploy-production.yml/runs': runsProduction,
  [`actions/runs/${runsStaging.workflow_runs[0]!.id}/jobs`]: jobsStaging,
  [`actions/runs/${runsProduction.workflow_runs[0]!.id}/jobs`]: jobsProduction,
  'compare/main...staging': compareAhead,
  'compare/staging...main': compareBehind,
  pulls,
  'commits/main': HEADS.main,
  'commits/staging': HEADS.staging,
}

/** An answer as GitHub gives it, with an ETag, and 304 when the ETag matches. */
export function githubAnswer(request: Request, body: unknown, headers: Record<string, string> = {}): Response {
  const text = typeof body === 'string' ? body : JSON.stringify(body)
  const etag = etagOf(text)
  const common = { etag, 'x-ratelimit-remaining': '4990', 'github-authentication-token-expiration': '2027-12-08 12:00:00 UTC', ...headers }
  if (request.headers.get('if-none-match') === etag) return new Response(null, { status: 304, headers: common })
  return new Response(text, { headers: { 'content-type': typeof body === 'string' ? 'text/plain' : 'application/json', ...common } })
}

export function stubOutside(): void {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const request = new Request(input as RequestInfo, init)
    const url = new URL(request.url)
    asked.push(url.href)
    const custom = await other?.(url, request)
    if (custom) return custom
    if (url.hostname === 'api.github.com') {
      const path = url.pathname.replace(/^\/repos\/HeyNaija\/heynaija\//, '')
      const body = GITHUB[path]
      if (body === undefined) return new Response('{"message":"Not Found"}', { status: 404 })
      return githubAnswer(request, body, githubHeaders)
    }
    if (url.hostname === TEAM && url.pathname === '/cdn-cgi/access/certs') return Response.json(jwks)
    if (url.pathname === '/healthz') return new Response('ok')
    if (url.hostname.startsWith('rtc') && url.pathname === '/') return new Response('OK')
    return new Response('not stubbed', { status: 599 })
  })
}

export function clearOutside(): void {
  other = null
  githubHeaders = {}
  asked.length = 0
  vi.restoreAllMocks()
}

// --- Access ------------------------------------------------------------------------------

const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const encode = (value: unknown) => base64url(new TextEncoder().encode(JSON.stringify(value)))

export async function accessKey(kid = 'test-key'): Promise<{ privateKey: CryptoKey; jwk: JsonWebKey & { kid: string } }> {
  const pair = (await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair
  const jwk = (await crypto.subtle.exportKey('jwk', pair.publicKey)) as JsonWebKey
  return { privateKey: pair.privateKey, jwk: { ...jwk, kid, alg: 'RS256' } }
}

let signer: Promise<{ privateKey: CryptoKey; jwk: JsonWebKey & { kid: string } }> | null = null

/** Access's keys, as its certs address gives them. */
export async function publishAccessKeys(...keys: (JsonWebKey & { kid: string })[]): Promise<void> {
  signer ??= accessKey()
  jwks = { keys: keys.length ? keys : [(await signer).jwk] }
}

/** A token as Access signs it, for a person (with an email) unless changed. */
export async function accessToken(changes: Record<string, unknown> = {}, options: { key?: CryptoKey; kid?: string } = {}): Promise<string> {
  signer ??= accessKey()
  const now = Math.floor(Date.now() / 1000)
  const header = { alg: 'RS256', kid: options.kid ?? 'test-key', typ: 'JWT' }
  const claims = {
    aud: ['test-audience'],
    email: 'owner@example.com',
    exp: now + 3600,
    iat: now,
    nbf: now,
    iss: `https://${TEAM}`,
    type: 'app',
    sub: 'test-person',
    ...changes,
  }
  const head = `${encode(header)}.${encode(claims)}`
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', options.key ?? (await signer).privateKey, new TextEncoder().encode(head))
  return `${head}.${base64url(new Uint8Array(signature))}`
}

/** The owner's view, as a person Access let in sees it. */
export async function ownerData(): Promise<Record<string, any>> {
  const res = await fetchWorker(`${OPS}/data`, { headers: { 'Cf-Access-Jwt-Assertion': await accessToken() } })
  if (res.status !== 200) throw new Error(`the owner's data answered ${res.status}: ${await res.text()}`)
  return res.json()
}

export async function publicData(): Promise<Record<string, any>> {
  const res = await fetchWorker(`${STATUS}/data`)
  if (res.status !== 200) throw new Error(`the public data answered ${res.status}`)
  return res.json()
}

export const serverIn = (data: Record<string, any>, name: string) => data.servers.find((s: { name: string }) => s.name === name)

/** Drops the public data and pages this data centre keeps, so the next ask reaches the object. */
export async function forgetPublicData(): Promise<void> {
  for (const path of ['/data', '/?app=production', '/?app=staging']) await caches.default.delete(new Request(`${STATUS}${path}`))
}
