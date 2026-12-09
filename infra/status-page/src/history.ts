// What the Worker keeps of the reports: a deploy's steps, and one point a minute for
// each server, for 7 days (docs/adr/0042). Reports come every 10 seconds; a point adds
// up the ones that arrived in its minute.

import { COMMIT, STEP, bool, epochMs, int, list, num, obj, str, type Json } from './read'

export const HISTORY_DAYS = 7

export interface Deploy {
  release: string
  /** When deploy.sh wrote its first step, in ms. */
  startedAt: number
  steps: { at: number; step: string }[]
  finished: boolean
  /** true when it ended with `done`, false with `failed`, null while it runs. */
  ok: boolean | null
  /** The requests the proxy passed on since the deploy began, and how many failed (5xx). */
  requests: { answered: number | null; failed: number | null; proxyRestarted: boolean } | null
}

/** A deploy as the agent sends it (agent.mjs, parseSteps), or null if it is not one. */
export function cleanDeploy(value: unknown): Deploy | null {
  const d = obj(value)
  const release = str(d?.release, COMMIT)
  const startedAt = epochMs(d?.startedAt)
  if (!d || !release || startedAt === null) return null
  const steps: Deploy['steps'] = []
  for (const item of list(d.steps).slice(0, 40)) {
    const step = obj(item)
    const at = epochMs(step?.at)
    const name = str(step?.step, STEP)
    if (at !== null && name) steps.push({ at, step: name })
  }
  const requests = obj(d.requests)
  return {
    release,
    startedAt,
    steps,
    finished: d.finished === true,
    ok: bool(d.ok),
    requests: requests
      ? { answered: int(requests.answered), failed: int(requests.failed), proxyRestarted: requests.proxyRestarted === true }
      : null,
  }
}

/** The reports of one minute, while it lasts. */
export interface Minute {
  minute: number
  reports: number
  cpuSum: number
  cpuCount: number
  load1: number | null
  memUsedMiB: number | null
  memTotalMiB: number | null
  web: number
  api: number
  web5xx: number
  api5xx: number
  p95WebMs: number | null
  p95ApiMs: number | null
  standin: boolean
  unanswered: number
}

/** One minute of a server, as kept. */
export interface Point {
  /** The minute's start, in ms. */
  at: number
  reports: number
  /** The share of all cores busy, on average over the minute. */
  cpu: number | null
  load1: number | null
  memUsedMiB: number | null
  memTotalMiB: number | null
  /** Requests the proxy passed on in the minute, and how many were 5xx. */
  web: number
  api: number
  web5xx: number
  api5xx: number
  /**
   * The slowest of the minute's 10-second p95s: the agent sends a p95 for each report,
   * not its counts, so this is an upper bound of the minute's own p95.
   */
  p95WebMs: number | null
  p95ApiMs: number | null
  /** Whether the stand-in served at any time in the minute. */
  standin: boolean
  /** Reports in which the web app, the API or Kratos did not answer the agent. */
  unanswered: number
}

export function newMinute(minute: number): Minute {
  return {
    minute,
    reports: 0,
    cpuSum: 0,
    cpuCount: 0,
    load1: null,
    memUsedMiB: null,
    memTotalMiB: null,
    web: 0,
    api: 0,
    web5xx: 0,
    api5xx: 0,
    p95WebMs: null,
    p95ApiMs: null,
    standin: false,
    unanswered: 0,
  }
}

const max = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : Math.max(a, b))

export function addReport(m: Minute, report: Json): void {
  m.reports += 1
  const host = obj(report.host)
  const cpu = num(host?.cpu)
  if (cpu !== null) {
    m.cpuSum += cpu
    m.cpuCount += 1
  }
  m.load1 = max(m.load1, num(host?.load1))
  m.memUsedMiB = int(host?.memUsedMiB) ?? m.memUsedMiB
  m.memTotalMiB = int(host?.memTotalMiB) ?? m.memTotalMiB
  const traffic = obj(report.traffic)
  m.web += int(traffic?.web) ?? 0
  m.api += int(traffic?.api) ?? 0
  m.web5xx += int(traffic?.web5xx) ?? 0
  m.api5xx += int(traffic?.api5xx) ?? 0
  m.p95WebMs = max(m.p95WebMs, num(traffic?.p95WebMs))
  m.p95ApiMs = max(m.p95ApiMs, num(traffic?.p95ApiMs))
  if (report.serving === 'standin') m.standin = true
  const answers = obj(report.answers)
  if (answers && (answers.web === null || answers.api === null || answers.kratos === null)) m.unanswered += 1
}

export function toPoint(m: Minute): Point {
  return {
    at: m.minute * 60_000,
    reports: m.reports,
    cpu: m.cpuCount ? Math.round((m.cpuSum / m.cpuCount) * 100) / 100 : null,
    load1: m.load1,
    memUsedMiB: m.memUsedMiB,
    memTotalMiB: m.memTotalMiB,
    web: m.web,
    api: m.api,
    web5xx: m.web5xx,
    api5xx: m.api5xx,
    p95WebMs: m.p95WebMs,
    p95ApiMs: m.p95ApiMs,
    standin: m.standin,
    unanswered: m.unanswered,
  }
}
