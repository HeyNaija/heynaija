// The two views of what the Worker knows (docs/adr/0042, "Who can see it").
//
// - The owner's view (ops.heynaija.ng, behind Access) has everything: each server's last
//   report as it came, refused reports, the outside checks' times, GitHub's token.
// - The public view (status.heynaija.ng) is built from it by publicView, which copies
//   only the fields named below, each checked against what it may hold. A field added to
//   the reports later stays owner-only until it is added here. Left out, on purpose: the
//   servers' load, memory and disks, traffic outside a deploy, queues, database
//   connections, the text of checks and open problems, backup sizes, and anything about
//   GitHub's token.

import type { Deploy } from './history'
import type { GitHubSummary, Job, Run, WorkflowRuns } from './github'
import { livekitKey } from './outside'
import { SERVERS, type Server } from './servers'
import { COMMIT, IMAGE, ISO_TIME, NAME, epochS, list, obj, oneOf, str, type Json } from './read'

/** A server not heard from for this long is late (amber), and then silent (red). */
export const LATE_AFTER_S = 30
export const SILENT_AFTER_S = 90

export interface Heard {
  state: 'ok' | 'late' | 'silent' | 'never'
  /** When its last good report arrived, by the Worker's clock (ms). */
  at: number | null
  ageS: number | null
}

export interface Outside {
  server: string
  /** When the Worker asked the site's /healthz (ms), and whether it answered 200. */
  at: number
  ok: boolean
  status: number | null
  ms: number | null
  error: string | null
}

export interface Refused {
  count: number
  lastAt: number
  lastReason: string
}

export interface Latest {
  receivedAt: number
  seq: number
  servingSince: number | null
  report: Json
}

export interface Release {
  commit: string
  /** When deploy.sh finished deploying it (releases.log). */
  since: string | null
  /** Whether it is the head of the server's branch; null when GitHub is not known. */
  upToDate: boolean | null
  branchHead: string | null
  /** Deployed by one of the workflow's recent runs, or else by hand (`deploy.sh <commit>`). */
  by: 'run' | 'hand' | null
  run: { number: number; url: string | null; title: string | null; pull: number | null } | null
}

export interface OwnerServer {
  name: string
  role: Server['role']
  branch: Server['branch']
  site: string | null
  /** Whether the Worker has this server's key. */
  keySet: boolean
  heard: Heard
  seq: number | null
  serving: 'main' | 'standin' | null
  /** When the Worker first saw this copy serving (ms). */
  servingSince: number | null
  release: Release | null
  outside: Outside | null
  /** Its LiveKit server (Gists), asked from outside; null where there is none. */
  livekit: { site: string; outside: Outside | null } | null
  refused: Refused | null
  /** The last deploys, newest first. */
  deploys: Deploy[]
  /** The last good report, as the server sent it. */
  report: Json | null
}

export interface OwnerData {
  version: 1
  view: 'owner'
  at: number
  servers: OwnerServer[]
  /** Reports refused before their server was known (a name the Worker has no key for). */
  refusedUnknown: Refused | null
  github: GitHubSummary
}

export function heard(receivedAt: number | null | undefined, now: number): Heard {
  if (!receivedAt) return { state: 'never', at: null, ageS: null }
  const ageS = Math.max(0, Math.round((now - receivedAt) / 1000))
  return { state: ageS > SILENT_AFTER_S ? 'silent' : ageS > LATE_AFTER_S ? 'late' : 'ok', at: receivedAt, ageS }
}

function release(server: Server, report: Json | null, github: GitHubSummary): Release | null {
  const sent = obj(report?.release)
  const commit = str(sent?.commit, COMMIT)
  if (!commit) return null
  const head = github.heads[server.branch]
  const runs = github.workflows[server.workflow]
  const all = runs ? [runs.current, ...runs.recent].filter((run): run is Run => run !== null) : []
  const run = all.find((r) => r.sha === commit && r.conclusion === 'success') ?? all.find((r) => r.sha === commit) ?? null
  return {
    commit,
    since: str(sent?.since, ISO_TIME),
    upToDate: head ? head === commit : null,
    branchHead: head,
    by: run ? 'run' : runs ? 'hand' : null,
    run: run ? { number: run.number, url: run.url, title: run.title, pull: run.pull } : null,
  }
}

export function ownerView(input: {
  now: number
  latest: Map<string, Latest>
  refused: Map<string, Refused>
  outside: Map<string, Outside>
  deploys: Map<string, Deploy[]>
  keys: Record<string, string>
  github: GitHubSummary
}): OwnerData {
  const { now, latest, refused, outside, deploys, keys, github } = input
  return {
    version: 1,
    view: 'owner',
    at: now,
    servers: SERVERS.map((server) => {
      const last = latest.get(server.name)
      return {
        name: server.name,
        role: server.role,
        branch: server.branch,
        site: server.site,
        keySet: Object.hasOwn(keys, server.name),
        heard: heard(last?.receivedAt, now),
        seq: last?.seq ?? null,
        serving: oneOf(last?.report.serving, ['main', 'standin'] as const),
        servingSince: last?.servingSince ?? null,
        release: release(server, last?.report ?? null, github),
        outside: outside.get(server.name) ?? null,
        livekit: server.livekit ? { site: server.livekit, outside: outside.get(livekitKey(server.name)) ?? null } : null,
        refused: refused.get(server.name) ?? null,
        deploys: deploys.get(server.name) ?? [],
        report: last?.report ?? null,
      }
    }),
    refusedUnknown: refused.get('?') ?? null,
    github,
  }
}

// --- The public view ----------------------------------------------------------------------

export type Level = 'ok' | 'warn' | 'bad'

export interface PublicServer {
  name: string
  role: Server['role']
  site: string | null
  heard: Heard
  /** Whether the site answered the Worker's last outside check. */
  outside: { at: number; ok: boolean } | null
  /** Its LiveKit server (Gists), and whether it answered the Worker's last outside check. */
  livekit: { site: string; outside: { at: number; ok: boolean } | null } | null
  serving: 'main' | 'standin' | null
  servingSince: number | null
  release: Release | null
  /** The last 5 releases, newest last, as releases.log has them. */
  releases: { at: string; commit: string }[]
  /** Each service's state, health and image, without its CPU or memory. */
  services: { service: string; state: string | null; health: string | null; image: string | null }[]
  /** Whether the web app, the API and Kratos answered the agent; null on the video worker's server. */
  answering: { web: boolean; api: boolean; kratos: boolean } | null
  /** Each box's health, from health-check.sh's checks; the page says what a level means. */
  boxes: Record<string, Level>
  /** When the backups last moved (seconds since 1970). */
  backups: { walSentAt: number | null; nightlyAt: number | null; continuousAt: number | null; earliestRestoreAt: number | null }
  /** When health-check.sh last wrote the status file (seconds since 1970). */
  statusFileAt: number | null
  /** The last deploys, newest first, with each step and the requests answered and failed. */
  deploys: Deploy[]
}

export interface PublicData {
  version: 1
  view: 'public'
  at: number
  servers: PublicServer[]
  github: {
    checkedAt: number | null
    workflows: Record<'staging' | 'production', WorkflowRuns | null>
    heads: { main: string | null; staging: string | null }
    comingNext: GitHubSummary['comingNext']
  }
}

const SERVICE_STATES = ['running', 'restarting', 'exited', 'created', 'paused', 'dead', 'removing'] as const
const HEALTHS = ['healthy', 'unhealthy', 'starting'] as const
const LEVELS: Record<string, Level> = { ok: 'ok', warn: 'warn', bad: 'bad' }
const WORSE: Record<Level, number> = { ok: 0, warn: 1, bad: 2 }

/** The box a check of health-check.sh belongs to; checks of other kinds are left out. */
export function boxOf(key: string): string | null {
  if (key === 'docker' || key.startsWith('disk:')) return 'server'
  if (key.startsWith('service:')) return str(key.slice('service:'.length), NAME)
  if (key === 'db-connections') return 'postgres'
  if (key.startsWith('queue:')) return 'queues'
  if (key === 'wal' || key === 'backup-continuous') return 'continuous-backup'
  if (key === 'backup-nightly') return 'nightly-backup'
  if (key === 'nginx') return 'nginx'
  return null
}

function checks(file: Json | null): Json[] {
  return list(file?.checks).map(obj).filter((check): check is Json => check !== null)
}

function boxes(file: Json | null): Record<string, Level> {
  const out: Record<string, Level> = {}
  for (const check of checks(file)) {
    const box = typeof check.key === 'string' ? boxOf(check.key) : null
    const level = typeof check.level === 'string' ? LEVELS[check.level] : undefined
    if (!box || !level) continue
    const before = out[box]
    if (!before || WORSE[level] > WORSE[before]) out[box] = level
  }
  return out
}

function checkValue(file: Json | null, key: string, field: string): number | null {
  const check = checks(file).find((c) => c.key === key)
  return epochS(obj(check?.value)?.[field])
}

function publicJob(job: Job): Job {
  return { name: job.name, status: job.status, conclusion: job.conclusion, startedAt: job.startedAt, completedAt: job.completedAt, url: job.url }
}

function publicRun(run: Run | null): Run | null {
  if (!run) return null
  return {
    id: run.id,
    number: run.number,
    status: run.status,
    conclusion: run.conclusion,
    event: run.event,
    sha: run.sha,
    pull: run.pull,
    title: run.title,
    createdAt: run.createdAt,
    startedAt: run.startedAt,
    updatedAt: run.updatedAt,
    url: run.url,
    jobs: run.jobs ? run.jobs.map(publicJob) : null,
  }
}

function publicRuns(runs: WorkflowRuns | null): WorkflowRuns | null {
  if (!runs) return null
  // The jobs are the current run's only.
  return { current: publicRun(runs.current), waiting: runs.waiting, recent: runs.recent.map((run) => ({ ...publicRun(run)!, jobs: null })) }
}

function publicDeploy(deploy: Deploy): Deploy {
  return {
    release: deploy.release,
    startedAt: deploy.startedAt,
    steps: deploy.steps.map(({ at, step }) => ({ at, step })),
    finished: deploy.finished,
    ok: deploy.ok,
    requests: deploy.requests
      ? { answered: deploy.requests.answered, failed: deploy.requests.failed, proxyRestarted: deploy.requests.proxyRestarted }
      : null,
  }
}

function publicRelease(r: Release | null): Release | null {
  if (!r) return null
  return {
    commit: r.commit,
    since: r.since,
    upToDate: r.upToDate,
    branchHead: r.branchHead,
    by: r.by,
    run: r.run ? { number: r.run.number, url: r.run.url, title: r.run.title, pull: r.run.pull } : null,
  }
}

function publicServer(server: OwnerServer): PublicServer {
  const report = server.report
  const file = obj(report?.statusFile)
  const answers = server.role === 'app' ? obj(report?.answers) : null
  const backup = obj(file?.continuousBackup)
  return {
    name: server.name,
    role: server.role,
    site: server.site,
    heard: { state: server.heard.state, at: server.heard.at, ageS: server.heard.ageS },
    outside: server.outside ? { at: server.outside.at, ok: server.outside.ok } : null,
    livekit: server.livekit
      ? { site: server.livekit.site, outside: server.livekit.outside ? { at: server.livekit.outside.at, ok: server.livekit.outside.ok } : null }
      : null,
    serving: server.serving,
    servingSince: server.servingSince,
    release: publicRelease(server.release),
    releases: list(file?.releases).slice(-5).flatMap((value) => {
      const at = str(obj(value)?.at, ISO_TIME)
      const commit = str(obj(value)?.commit, COMMIT)
      return at && commit ? [{ at, commit }] : []
    }),
    services: list(file?.services).slice(0, 40).flatMap((value) => {
      const row = obj(value)
      const service = str(row?.service, NAME)
      if (!row || !service) return []
      return [{ service, state: oneOf(row.state, SERVICE_STATES), health: oneOf(row.health, HEALTHS), image: str(row.image, IMAGE) }]
    }),
    answering: answers ? { web: typeof answers.web === 'number', api: typeof answers.api === 'number', kratos: typeof answers.kratos === 'number' } : null,
    boxes: boxes(file),
    backups: {
      walSentAt: checkValue(file, 'wal', 'lastSentAt'),
      nightlyAt: checkValue(file, 'backup-nightly', 'finishedAt'),
      continuousAt: checkValue(file, 'backup-continuous', 'finishedAt'),
      earliestRestoreAt: epochS(backup?.earliestRestoreAt),
    },
    statusFileAt: epochS(file?.at),
    deploys: server.deploys.slice(0, 5).map(publicDeploy),
  }
}

/** The public view: only the fields named here, from the owner's view. */
export function publicView(owner: OwnerData): PublicData {
  const next = owner.github.comingNext
  return {
    version: 1,
    view: 'public',
    at: owner.at,
    servers: owner.servers.map(publicServer),
    github: {
      checkedAt: owner.github.checkedAt,
      workflows: { staging: publicRuns(owner.github.workflows.staging), production: publicRuns(owner.github.workflows.production) },
      heads: { main: owner.github.heads.main, staging: owner.github.heads.staging },
      comingNext: next
        ? {
            aheadBy: next.aheadBy,
            pulls: next.pulls.map(({ number, title, mergedAt }) => ({ number, title, mergedAt })),
            mainOnly: next.mainOnly.map(({ sha, title, at }) => ({ sha, title, at })),
            openPull: next.openPull ? { number: next.openPull.number, title: next.openPull.title, url: next.openPull.url } : null,
          }
        : null,
    },
  }
}
