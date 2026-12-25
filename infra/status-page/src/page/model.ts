// What the page shows, worked out from the Worker's data: the same code runs in the
// Worker (the page as first sent, which works without JavaScript) and in the browser
// (each refresh, and the replay). It has no DOM and no Worker APIs.

import type { Deploy } from '../history'
import type { Job, Run, WorkflowRuns } from '../github'
import { publicView, type Level, type OwnerData, type OwnerServer, type PublicData, type PublicServer } from '../views'
import { PART_ORDER, type PartId } from './layout'
import { PARTS } from './parts'

export type AppName = 'production' | 'staging'

export const APPS: { name: AppName; host: string; branch: 'main' | 'staging' }[] = [
  { name: 'production', host: 'heynaija.ng', branch: 'main' },
  { name: 'staging', host: 'staging.heynaija.ng', branch: 'staging' },
]

export function appFrom(value: string | null | undefined): AppName {
  return value === 'staging' ? 'staging' : 'production'
}

/** A box's state: its health level, or what it is doing during a deploy. */
export type State = 'ok' | 'warn' | 'bad' | 'prog' | 'idle' | 'stopping' | 'unknown'

/**
 * A deploy's steps as the page shows them (deploy.sh, ADR 0041). Each holds the steps
 * deploy.sh writes for it; `proxy-start` comes only in the first deploy with the proxy.
 */
export const STEPS: { keys: string[]; text: string }[] = [
  { keys: ['start'], text: 'Get the new release' },
  { keys: ['migrate'], text: 'Database changes, while main still answers' },
  { keys: ['standin-start', 'proxy-start'], text: 'Start the new release as the stand-in' },
  { keys: ['standin-check'], text: 'Check the stand-in answers' },
  { keys: ['to-standin'], text: 'Send everyone to the stand-in' },
  { keys: ['main-replace', 'main-check'], text: 'Replace the main copy' },
  { keys: ['to-main'], text: 'Send everyone back to main' },
  { keys: ['standin-stop', 'rest', 'done'], text: 'Stop the stand-in' },
]

export function stepIndex(step: string | null | undefined): number {
  if (!step) return -1
  return STEPS.findIndex((s) => s.keys.includes(step))
}

/** What the copies and the database are doing at one step of a deploy. */
export interface Phase {
  serving: 'main' | 'standin'
  main: State
  standin: State
  pg: State
  /** Which release each copy runs: the new one once it has started there. */
  mainNew: boolean
  standinOn: boolean
}

export function phaseAt(step: string | null): Phase {
  const p: Phase = { serving: 'main', main: 'ok', standin: 'idle', pg: 'ok', mainNew: false, standinOn: false }
  switch (step) {
    case 'migrate':
      return { ...p, pg: 'prog' }
    case 'standin-start':
    case 'proxy-start':
    case 'standin-check':
      return { ...p, standin: 'prog', standinOn: true }
    case 'to-standin':
      return { ...p, serving: 'standin', standin: 'ok', standinOn: true }
    case 'main-replace':
    case 'main-check':
      return { ...p, serving: 'standin', standin: 'ok', standinOn: true, main: 'prog', mainNew: true }
    case 'to-main':
      return { ...p, standin: 'ok', standinOn: true, mainNew: true }
    case 'standin-stop':
      return { ...p, standin: 'stopping', standinOn: true, mainNew: true }
    case 'rest':
    case 'done':
      return { ...p, mainNew: true }
    case 'failed':
      return { ...p, main: 'bad' }
    default:
      return p
  }
}

export interface DeployFacts {
  release: string
  pull: number | null
  startedAt: number
  /** The last step written, and the step of the page's list it belongs to. */
  lastStep: string | null
  stepIndex: number
  running: boolean
  ok: boolean | null
  /** From the first step to `done` (or the last step), in ms. */
  tookMs: number | null
  /** How long everyone was on the stand-in, in ms. */
  standinMs: number | null
  answered: number | null
  failed: number | null
  steps: Deploy['steps']
}

const ORDER: Record<string, number> = { ok: 0, unknown: 1, warn: 2, bad: 3 }

function worst(...levels: (Level | State | null | undefined)[]): State {
  let out: State = 'unknown'
  for (const level of levels) {
    if (!level || level === 'unknown') continue
    if (out === 'unknown' || (ORDER[level] ?? 0) > (ORDER[out] ?? 0)) out = level as State
  }
  return out
}

function stepAt(deploy: Deploy, ...names: string[]): number | null {
  return deploy.steps.find((s) => names.includes(s.step))?.at ?? null
}

export function deployFacts(deploy: Deploy, runs: WorkflowRuns | null): DeployFacts {
  const last = deploy.steps[deploy.steps.length - 1] ?? null
  const end = stepAt(deploy, 'done') ?? last?.at ?? null
  const toStandin = stepAt(deploy, 'to-standin')
  const toMain = stepAt(deploy, 'to-main')
  const all = runs ? [runs.current, ...runs.recent].filter((r): r is Run => r !== null) : []
  return {
    release: deploy.release,
    pull: all.find((r) => r.sha === deploy.release)?.pull ?? null,
    startedAt: deploy.startedAt,
    lastStep: last?.step ?? null,
    stepIndex: stepIndex(last?.step),
    running: !deploy.finished,
    ok: deploy.ok,
    tookMs: deploy.finished && end !== null ? end - deploy.startedAt : null,
    standinMs: toStandin !== null && toMain !== null ? toMain - toStandin : null,
    answered: deploy.requests?.answered ?? null,
    failed: deploy.requests?.failed ?? null,
    steps: deploy.steps,
  }
}

export interface Building {
  run: number
  url: string | null
  title: string | null
  pull: number | null
  /** The job going on, and since when. */
  job: string | null
  since: string | null
  waiting: number
}

function building(runs: WorkflowRuns | null): Building | null {
  const run = runs?.current
  if (!run || run.status === 'completed') return null
  const jobs: Job[] = run.jobs ?? []
  const job = jobs.find((j) => j.status === 'in_progress') ?? jobs.find((j) => j.status !== 'completed') ?? null
  return {
    run: run.number,
    url: run.url,
    title: run.title,
    pull: run.pull,
    job: job?.name ?? null,
    since: job?.startedAt ?? run.startedAt ?? run.createdAt,
    waiting: runs?.waiting ?? 0,
  }
}

/** One box of the tree, as the page draws it. */
export interface Box {
  id: PartId
  state: State
  /** A short line under the name (what it is doing now). */
  line: string | null
  /** Small labels: the release, "answering", "every minute", ... */
  chips: { text: string; on?: boolean; warn?: boolean }[]
  /** Facts that change, for the details panel. */
  now: [string, string][]
  /** The owner's numbers, for the box and the details panel. */
  owner: string | null
}

/** Members who joined, as health-check.sh counts them each minute: totals, never who. */
export interface Signups {
  total: number
  /** Since midnight, Nigerian time. */
  today: number
  last7Days: number
  /** When the last one joined (ms). */
  lastAt: number | null
}

export interface OwnerExtras {
  /** The whole server: load, CPU, memory. */
  server: string | null
  signups: Signups | null
  /** health-check.sh's checks, worst first. */
  checks: { level: Level; text: string }[]
  problems: string[]
  refused: string | null
  github: string | null
}

export interface AppView {
  app: AppName
  host: string
  branch: 'main' | 'staging'
  view: 'public' | 'owner'
  at: number
  health: State
  heard: PublicServer['heard'] | null
  siteAnswered: boolean | null
  release: PublicServer['release']
  building: Building | null
  deploy: DeployFacts | null
  deploys: DeployFacts[]
  phase: Phase
  /** What is not working, and what needs a look, by name: for the health panel. */
  trouble: { bad: string[]; warn: string[] }
  /** The release before the deploy shown, for the main copy during a replay. */
  previousRelease: string | null
  boxes: Record<PartId, Box>
  coming: PublicData['github']['comingNext']
  githubCheckedAt: number | null
  owner: OwnerExtras | null
  /** While the page replays the last deploy: the step shown, and the requests so far. */
  replay: { step: string | null; answered: number | null; done: boolean } | null
}

function short(commit: string | null | undefined): string {
  return commit ? commit.slice(0, 7) : '—'
}

export function since(ms: number | null | undefined, now: number): string {
  if (ms === null || ms === undefined) return 'never'
  const s = Math.max(0, Math.round((now - ms) / 1000))
  if (s < 60) return `${s} s ago`
  if (s < 3600) return `${Math.round(s / 60)} min ago`
  if (s < 86_400 * 2) return `${Math.round(s / 3600)} h ago`
  return `${Math.round(s / 86_400)} days ago`
}

export function seconds(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return '—'
  return ms < 10_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms / 1000)} s`
}

const WAT = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Lagos', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false })

/** A time in Nigeria's time zone (WAT), e.g. "9 Dec, 08:14". */
export function wat(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return '—'
  return WAT.format(new Date(ms))
}

function serviceState(server: PublicServer | null, name: string): State | null {
  const s = server?.services.find((x) => x.service === name)
  if (!s) return null
  if (s.state !== 'running') return s.state === 'exited' || s.state === 'dead' ? 'bad' : 'warn'
  if (s.health === 'unhealthy') return 'bad'
  if (s.health === 'starting') return 'prog'
  return 'ok'
}

function heardState(server: PublicServer | null): State {
  if (!server) return 'unknown'
  if (server.heard.state === 'silent') return 'bad'
  if (server.heard.state === 'late') return 'warn'
  if (server.heard.state === 'never') return 'unknown'
  return 'ok'
}

function ownerServer(data: PublicData | OwnerData, name: string): OwnerServer | null {
  return data.view === 'owner' ? (data.servers.find((s) => s.name === name) ?? null) : null
}

type Json = Record<string, unknown>
const asObj = (v: unknown): Json | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : null)
const asList = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const asNum = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const asStr = (v: unknown): string | null => (typeof v === 'string' ? v : null)

function percent(share: number | null): string {
  return share === null ? '—' : `${Math.round(share * 100)}%`
}

function gib(mib: number | null): string {
  return mib === null ? '—' : `${(mib / 1024).toFixed(1)} GB`
}

function signupsOf(file: Json | null): Signups | null {
  const s = asObj(file?.signups)
  const total = asNum(s?.total)
  const today = asNum(s?.today)
  const last7Days = asNum(s?.last7Days)
  if (total === null || today === null || last7Days === null) return null
  const lastAt = asNum(s?.lastAt)
  return { total, today, last7Days, lastAt: lastAt === null ? null : lastAt * 1000 }
}

function ownerExtras(server: OwnerServer | null, data: OwnerData): OwnerExtras {
  const report = asObj(server?.report)
  const host = asObj(report?.host)
  const file = asObj(report?.statusFile)
  const checks = asList(file?.checks)
    .map(asObj)
    .flatMap((c) => {
      const level = asStr(c?.level)
      const text = asStr(c?.text)
      return (level === 'ok' || level === 'warn' || level === 'bad') && text ? [{ level: level as Level, text }] : []
    })
    .sort((a, b) => (ORDER[b.level] ?? 0) - (ORDER[a.level] ?? 0))
  const cores = asNum(host?.cores)
  const load = asNum(host?.load1)
  const serverLine = host
    ? [
        load !== null && cores !== null ? `load ${load.toFixed(2)} of ${cores} cores` : null,
        `CPU ${percent(asNum(host.cpu))}`,
        `memory ${gib(asNum(host.memUsedMiB))} of ${gib(asNum(host.memTotalMiB))}`,
      ]
        .filter(Boolean)
        .join(' · ')
    : null
  const problems = asList(file?.openProblems).flatMap((p) => {
    const text = asStr(asObj(p)?.text) ?? asStr(p)
    return text ? [text] : []
  })
  const refused = server?.refused ? `${server.refused.count} reports refused, the last ${since(server.refused.lastAt, data.at)}: ${server.refused.lastReason}` : null
  const token = data.github.token
  const github = data.github.error
    ? `GitHub: ${data.github.error}`
    : token.warn
      ? `The GitHub token ends ${token.expiresAt?.slice(0, 10) ?? 'soon'}: make a new one.`
      : null
  return { server: serverLine, signups: signupsOf(file), checks, problems, refused, github }
}

/** The owner's numbers for each box, from the last report. */
function ownerNumbers(server: OwnerServer | null): Partial<Record<PartId, string>> {
  const report = asObj(server?.report)
  const traffic = asObj(report?.traffic)
  const file = asObj(report?.statusFile)
  const services = asList(file?.services).map(asObj)
  const use = (...names: string[]) => {
    const rows = services.filter((s) => names.includes(asStr(s?.service) ?? ''))
    if (!rows.length) return null
    const cpu = rows.reduce((sum, s) => sum + (asNum(s?.cpu) ?? 0), 0)
    const mem = rows.reduce((sum, s) => sum + (asNum(s?.memMiB) ?? 0), 0)
    return `CPU ${cpu.toFixed(2)} · ${mem >= 1024 ? `${(mem / 1024).toFixed(1)} GB` : `${Math.round(mem)} MB`}`
  }
  const check = (key: string) => {
    const c = asList(file?.checks).map(asObj).find((x) => asStr(x?.key) === key)
    return asObj(c?.value)
  }
  const out: Partial<Record<PartId, string>> = {}
  if (traffic) {
    const web = asNum(traffic.web) ?? 0
    const api = asNum(traffic.api) ?? 0
    const secs = asNum(traffic.seconds) ?? 10
    out.cf = `${((web + api) / secs).toFixed(1)} requests/s`
    const p95 = asNum(traffic.p95WebMs)
    if (p95 !== null) out.proxy = `slowest 5% of pages ${Math.round(p95)} ms`
  }
  const main = use('web', 'api')
  if (main) out.main = main
  const standin = use('web-standin', 'api-standin')
  if (standin) out.standin = standin
  const kratos = use('kratos')
  if (kratos) out.kratos = kratos
  const db = check('db-connections')
  if (db && asNum(db.inUse) !== null) out.pg = `${asNum(db.inUse)} of ${asNum(db.max) ?? '?'} connections`
  const queues = asList(file?.queues).map(asObj)
  if (queues.length) {
    const waited = Math.max(...queues.map((q) => asNum(q?.waitedS) ?? 0))
    out.redis = `oldest job waited ${waited} s`
  }
  const vw = use('video-worker')
  if (vw) out.vw = vw
  return out
}

/** The whole page for one application, from the public or the owner data. */
export function appView(data: PublicData | OwnerData, app: AppName): AppView {
  const pub: PublicData = data.view === 'owner' ? publicView(data) : data
  const info = APPS.find((a) => a.name === app)!
  const server = pub.servers.find((s) => s.name === app) ?? null
  const runs = pub.github.workflows[app] ?? null
  const deploys = (server?.deploys ?? []).map((d) => deployFacts(d, runs))
  const deploy = deploys[0] ?? null
  const live = deploy?.running ? deploy : null
  const phase = phaseAt(live ? live.lastStep : null)
  if (server?.serving) phase.serving = server.serving
  const boxes = server?.boxes ?? {}
  const answering = server?.answering ?? null
  const worker = app === 'production' ? (pub.servers.find((s) => s.name === 'video-worker') ?? null) : server
  const owner = data.view === 'owner' ? ownerNumbers(ownerServer(data, app)) : {}
  const ownerWorker = data.view === 'owner' && app === 'production' ? ownerNumbers(ownerServer(data, 'video-worker')).vw : null

  const releases = server?.releases ?? []
  const shown = deploy?.release ?? server?.release?.commit ?? null
  const at = releases.findIndex((r) => r.commit === shown)
  const previousRelease = at > 0 ? (releases[at - 1]?.commit ?? null) : null
  const current = server?.release?.commit ?? null
  // During a deploy the server still names the release it ran before: the main copy
  // runs the new one from the step that replaces it.
  const mainRelease = live && phase.mainNew ? live.release : current
  const standinRunning = serviceState(server, 'web-standin') !== null || serviceState(server, 'api-standin') !== null

  const box = (id: PartId, state: State, extra: Partial<Box> = {}): Box => ({
    id,
    state,
    line: null,
    chips: [],
    now: [],
    owner: owner[id] ?? null,
    ...extra,
  })

  const mainState: State = live ? phase.main : worst(boxes.web, boxes.api, serviceState(server, 'web'), serviceState(server, 'api'), answering && (!answering.web || !answering.api) ? 'bad' : null)
  const standinState: State = live
    ? phase.standin
    : standinRunning
      ? worst(serviceState(server, 'web-standin'), serviceState(server, 'api-standin'))
      : 'idle'
  const serving = phase.serving
  const livekit = server?.livekit ?? null
  const lkOk = livekit?.outside ? livekit.outside.ok : null
  const backups = server?.backups

  const out: Record<PartId, Box> = {
    cf: box('cf', server?.outside ? (server.outside.ok ? 'ok' : 'bad') : 'unknown', {
      now: [['From outside', server?.outside ? (server.outside.ok ? `${info.host} answered ${since(server.outside.at, pub.at)}` : `${info.host} did not answer ${since(server.outside.at, pub.at)}`) : 'not asked yet']],
    }),
    nginx: box('nginx', worst(boxes.nginx), { chips: [{ text: 'sign-in limits on' }] }),
    proxy: box('proxy', worst(boxes.proxy, serviceState(server, 'proxy')), {
      line: `sends requests to the ${serving === 'standin' ? 'stand-in copy' : 'main copy'}`,
      now: [['Sends requests to', serving === 'standin' ? 'the stand-in copy' : 'the main copy']],
    }),
    main: box('main', mainState, {
      chips: [...(serving === 'main' ? [{ text: 'answering', on: true }] : []), { text: short(mainRelease) }],
      now: [
        ['Release', short(mainRelease)],
        ['Running since', server?.release?.since ? wat(Date.parse(server.release.since)) : '—'],
      ],
    }),
    standin: box('standin', standinState, {
      chips:
        standinState === 'idle'
          ? [{ text: 'runs only during a deploy' }]
          : [...(serving === 'standin' ? [{ text: 'answering', on: true }] : []), { text: short(live?.release ?? current) }],
      now: [
        ['Now', standinState === 'idle' ? 'off' : `running ${short(live?.release ?? current)}`],
        ...(deploy && !live && deploy.standinMs !== null ? ([['Last deploy', `answered for ${seconds(deploy.standinMs)}`]] as [string, string][]) : []),
      ],
    }),
    kratos: box('kratos', worst(boxes.kratos, serviceState(server, 'kratos'), answering && !answering.kratos ? 'bad' : null)),
    pg: box('pg', live && phase.pg === 'prog' ? 'prog' : worst(boxes.postgres, serviceState(server, 'postgres')), {
      line: live && phase.pg === 'prog' ? 'adding to the database…' : null,
    }),
    redis: box('redis', worst(boxes.redis, boxes.queues, serviceState(server, 'redis'))),
    // An application with no LiveKit server (staging, since 9 December 2026) shows it off:
    // Gists have no sound there, and nothing is down.
    livekit:
      server && !livekit
        ? box('livekit', 'idle', {
            line: `no server for ${app}`,
            chips: [{ text: 'off' }],
            now: [['Now', `${app} has no LiveKit server, so its Gists have no sound`]],
          })
        : box('livekit', lkOk === null ? 'unknown' : lkOk ? 'ok' : 'bad', {
            chips: [{ text: 'own server' }],
            now: [
              ['Address', livekit ? livekit.site.replace(/^https:\/\//, '') : '—'],
              ['From outside', livekit?.outside ? `${lkOk ? 'answered' : 'did not answer'} ${since(livekit.outside.at, pub.at)}` : 'not asked yet'],
            ],
          }),
    cbk: box('cbk', worst(boxes['continuous-backup']), {
      chips: [{ text: 'every minute' }],
      now: [['Last change sent', backups?.walSentAt ? since(backups.walSentAt * 1000, pub.at) : '—']],
    }),
    nbk: box('nbk', worst(boxes['nightly-backup']), {
      chips: [{ text: 'every night' }],
      now: [['Last finished', backups?.nightlyAt ? wat(backups.nightlyAt * 1000) : '—']],
    }),
    vw: box('vw', app === 'production' ? worst(heardState(worker), worker?.boxes['video-worker'], serviceState(worker, 'video-worker')) : worst(boxes['video-worker'], serviceState(server, 'video-worker')), {
      chips: [{ text: app === 'production' ? 'own server' : 'same server' }],
      owner: app === 'production' ? (ownerWorker ?? null) : (owner.vw ?? null),
      now: [['Runs on', app === 'production' ? 'a server of its own' : "staging's server"]],
    }),
  }
  if (app === 'production' && worker) out.vw.now.push(['Heard from', since(worker.heard.at, pub.at)])

  const health = worst(heardState(server), boxes.server, ...Object.values(out).map((b) => (b.state === 'prog' || b.state === 'idle' || b.state === 'stopping' ? null : b.state)))
  const named = (level: State) => [
    ...(heardState(server) === level || boxes.server === level ? ['the server itself'] : []),
    ...PART_ORDER.filter((id) => out[id].state === level).map((id) => PARTS[id].name),
  ]

  return {
    app,
    host: info.host,
    branch: info.branch,
    view: data.view,
    at: pub.at,
    health,
    heard: server?.heard ?? null,
    siteAnswered: server?.outside ? server.outside.ok : null,
    release: server?.release ?? null,
    building: building(runs),
    deploy,
    deploys,
    phase,
    trouble: { bad: named('bad'), warn: named('warn') },
    previousRelease,
    boxes: out,
    coming: pub.github.comingNext,
    githubCheckedAt: pub.github.checkedAt,
    owner: data.view === 'owner' ? ownerExtras(ownerServer(data, app), data) : null,
    replay: null,
  }
}

/**
 * The page at one step of a replay of the last deploy: the proxy, the copies and the
 * database as they were at that step, and the releases each copy ran.
 */
export function atStep(v: AppView, step: string | null, answered: number | null, done = false): AppView {
  const d = v.deploy
  if (!d) return v
  const phase = phaseAt(done ? 'done' : step)
  const mainRelease = phase.mainNew ? d.release : (v.previousRelease ?? d.release)
  const toStandin = phase.serving === 'standin'
  const boxes = { ...v.boxes }
  boxes.proxy = {
    ...boxes.proxy,
    line: `sends requests to the ${toStandin ? 'stand-in copy' : 'main copy'}`,
    now: [['Sends requests to', toStandin ? 'the stand-in copy' : 'the main copy']],
  }
  boxes.main = { ...boxes.main, state: phase.main, chips: [...(toStandin ? [] : [{ text: 'answering', on: true }]), { text: short(mainRelease) }] }
  boxes.standin = {
    ...boxes.standin,
    state: phase.standin,
    chips: phase.standinOn ? [...(toStandin ? [{ text: 'answering', on: true }] : []), { text: short(d.release) }] : [{ text: 'runs only during a deploy' }],
  }
  boxes.pg = { ...boxes.pg, state: phase.pg === 'prog' ? 'prog' : v.boxes.pg.state, line: phase.pg === 'prog' ? 'adding to the database…' : null }
  return { ...v, phase, boxes, replay: { step, answered, done } }
}

/** Whether any server is in the middle of a deploy: the page then asks more often. */
export function deploying(data: PublicData | OwnerData): boolean {
  return data.servers.some((s) => s.deploys[0] && !s.deploys[0].finished)
}
