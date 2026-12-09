// The one Durable Object that keeps everything the status page shows (docs/adr/0042):
// - the latest report from each server, and the highest seq taken from it, so a report
//   sent again is refused even after the object restarts;
// - one point a minute for each server, for 7 days;
// - each server's last 20 deploys, step by step, for "Replay last deploy";
// - how many reports were refused, and why;
// - the outside checks, and GitHub's answers (in memory).
// It is SQLite-backed. Its tables are small: about 30,000 points at most.

import { DurableObject } from 'cloudflare:workers'
import { GitHub, RUNS_EVERY_MS } from './github'
import { HISTORY_DAYS, addReport, cleanDeploy, newMinute, toPoint, type Deploy, type Minute, type Point } from './history'
import { obj, oneOf } from './read'
import { SERVERS, serverKeys } from './servers'
import { ownerView, publicView, type Latest, type Outside, type OwnerData, type PublicData, type Refused } from './views'

const DEPLOYS_KEPT = 20
const PRUNE_EVERY_MS = 3600_000

export type Taken = { ok: true } | { ok: false; reason: string }

export class StatusStore extends DurableObject<Env> {
  readonly #sql: SqlStorage
  readonly #latest = new Map<string, Latest>()
  readonly #deploys = new Map<string, Deploy[]>()
  readonly #minutes = new Map<string, Minute>()
  readonly #refused = new Map<string, Refused>()
  readonly #outside = new Map<string, Outside>()
  readonly #github: GitHub
  #refusedChanged = false
  #prunedAt = 0
  #asking: Promise<void> | null = null

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    this.#sql = ctx.storage.sql
    this.#sql.exec(`
      CREATE TABLE IF NOT EXISTS latest (server TEXT PRIMARY KEY, received_at INTEGER NOT NULL, seq INTEGER NOT NULL, serving_since INTEGER, report TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS history (server TEXT NOT NULL, minute INTEGER NOT NULL, point TEXT NOT NULL, PRIMARY KEY (server, minute));
      CREATE TABLE IF NOT EXISTS deploys (server TEXT NOT NULL, started_at INTEGER NOT NULL, deploy TEXT NOT NULL, PRIMARY KEY (server, started_at));
      CREATE TABLE IF NOT EXISTS refused (server TEXT PRIMARY KEY, count INTEGER NOT NULL, last_at INTEGER NOT NULL, last_reason TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS outside (server TEXT PRIMARY KEY, result TEXT NOT NULL);
    `)
    for (const row of this.#sql.exec<{ server: string; received_at: number; seq: number; serving_since: number | null; report: string }>(
      'SELECT server, received_at, seq, serving_since, report FROM latest',
    )) {
      this.#latest.set(row.server, { receivedAt: row.received_at, seq: row.seq, servingSince: row.serving_since, report: JSON.parse(row.report) })
    }
    for (const row of this.#sql.exec<{ server: string; deploy: string }>('SELECT server, deploy FROM deploys ORDER BY started_at DESC')) {
      const list = this.#deploys.get(row.server) ?? []
      list.push(JSON.parse(row.deploy))
      this.#deploys.set(row.server, list)
    }
    for (const row of this.#sql.exec<{ server: string; count: number; last_at: number; last_reason: string }>('SELECT * FROM refused')) {
      this.#refused.set(row.server, { count: row.count, lastAt: row.last_at, lastReason: row.last_reason })
    }
    for (const row of this.#sql.exec<{ server: string; result: string }>('SELECT server, result FROM outside')) {
      this.#outside.set(row.server, JSON.parse(row.result))
    }
    this.#github = new GitHub(env.GITHUB_TOKEN, env.GITHUB_REPO)
  }

  /**
   * A report whose signature the Worker has checked (sign.mjs). Taken if its seq is above
   * the last one taken from that server, and its body is that server's report.
   */
  take(input: { server: string; seq: number; receivedAt: number; body: string }): Taken {
    const { server, seq, receivedAt, body } = input
    const before = this.#latest.get(server)
    if (before && seq <= before.seq) return this.#refuse(server, 'old seq', receivedAt)
    let parsed: unknown
    try {
      parsed = JSON.parse(body)
    } catch {
      return this.#refuse(server, 'bad body', receivedAt)
    }
    const report = obj(parsed)
    if (!report || report.server !== server) return this.#refuse(server, 'bad body', receivedAt)

    const serving = oneOf(report.serving, ['main', 'standin'] as const)
    const servingSince = before && oneOf(before.report.serving, ['main', 'standin'] as const) === serving ? before.servingSince : receivedAt
    this.#sql.exec(
      `INSERT INTO latest (server, received_at, seq, serving_since, report) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (server) DO UPDATE SET received_at = excluded.received_at, seq = excluded.seq,
         serving_since = excluded.serving_since, report = excluded.report`,
      server, receivedAt, seq, servingSince, body,
    )
    this.#latest.set(server, { receivedAt, seq, servingSince, report })
    this.#keepDeploy(server, report.deploy)
    this.#count(server, report, receivedAt)
    return { ok: true }
  }

  /** A report the Worker refused: counted for its server, or under '?' if not known. */
  refuse(server: string | null, reason: string, at = Date.now()): void {
    this.#refuse(server ?? '?', reason, at)
  }

  #refuse(server: string, reason: string, at: number): { ok: false; reason: string } {
    const before = this.#refused.get(server)
    this.#refused.set(server, { count: (before?.count ?? 0) + 1, lastAt: at, lastReason: reason })
    this.#refusedChanged = true
    return { ok: false, reason }
  }

  #keepDeploy(server: string, value: unknown): void {
    const sent = cleanDeploy(value)
    if (!sent) return
    const list = this.#deploys.get(server) ?? []
    const before = list.find((d) => d.startedAt === sent.startedAt)
    // The agent counts a deploy's requests in memory. Restarted, it sends the last deploy
    // again with none, and that copy must not wipe the counts of one that had finished.
    // The counts of one still running stay unknown: they would stop part way through.
    const deploy = sent.requests === null && before?.finished && before.requests ? { ...sent, requests: before.requests } : sent
    if (before && JSON.stringify(before) === JSON.stringify(deploy)) return
    this.#sql.exec(
      'INSERT INTO deploys (server, started_at, deploy) VALUES (?, ?, ?) ON CONFLICT (server, started_at) DO UPDATE SET deploy = excluded.deploy',
      server, deploy.startedAt, JSON.stringify(deploy),
    )
    const kept = [deploy, ...list.filter((d) => d.startedAt !== deploy.startedAt)].sort((a, b) => b.startedAt - a.startedAt)
    if (kept.length > DEPLOYS_KEPT) {
      kept.length = DEPLOYS_KEPT
      this.#sql.exec('DELETE FROM deploys WHERE server = ? AND started_at < ?', server, kept[kept.length - 1]!.startedAt)
    }
    this.#deploys.set(server, kept)
  }

  #count(server: string, report: Record<string, unknown>, at: number): void {
    const minute = Math.floor(at / 60_000)
    let m = this.#minutes.get(server)
    if (m && m.minute !== minute) {
      this.#writePoint(server, m)
      m = undefined
    }
    if (!m) {
      m = newMinute(minute)
      this.#minutes.set(server, m)
    }
    addReport(m, report)
  }

  #writePoint(server: string, m: Minute): void {
    this.#sql.exec(
      'INSERT INTO history (server, minute, point) VALUES (?, ?, ?) ON CONFLICT (server, minute) DO UPDATE SET point = excluded.point',
      server, m.minute, JSON.stringify(toPoint(m)),
    )
  }

  /**
   * Once a minute, from the Worker's Cron Trigger: keep the outside checks, write the
   * minutes that have ended, the refused counts and, once an hour, drop what is older
   * than 7 days. Then ask GitHub again.
   */
  async minute(input: { now: number; outside: Outside[] }): Promise<void> {
    const { now, outside } = input
    for (const result of outside) {
      this.#outside.set(result.server, result)
      this.#sql.exec('INSERT INTO outside (server, result) VALUES (?, ?) ON CONFLICT (server) DO UPDATE SET result = excluded.result', result.server, JSON.stringify(result))
    }
    const minute = Math.floor(now / 60_000)
    for (const [server, m] of this.#minutes) {
      if (m.minute < minute) {
        this.#writePoint(server, m)
        this.#minutes.delete(server)
      }
    }
    if (this.#refusedChanged) {
      for (const [server, r] of this.#refused) {
        this.#sql.exec(
          `INSERT INTO refused (server, count, last_at, last_reason) VALUES (?, ?, ?, ?)
           ON CONFLICT (server) DO UPDATE SET count = excluded.count, last_at = excluded.last_at, last_reason = excluded.last_reason`,
          server, r.count, r.lastAt, r.lastReason,
        )
      }
      this.#refusedChanged = false
    }
    if (now - this.#prunedAt >= PRUNE_EVERY_MS) {
      this.#prunedAt = now
      this.#sql.exec('DELETE FROM history WHERE minute < ?', minute - HISTORY_DAYS * 24 * 60)
    }
    await this.#askGitHub(now, true)
  }

  /**
   * GitHub, at most every 15 seconds; one question at a time. A request that comes while
   * one is out waits for it, so no answer goes out without GitHub's part.
   */
  #askGitHub(now: number, cron = false): Promise<void> {
    if (this.#asking) return this.#asking
    if (!cron && now - this.#github.runsAt < RUNS_EVERY_MS) return Promise.resolve()
    this.#asking = this.#github.refresh(now).finally(() => {
      this.#asking = null
    })
    return this.#asking
  }

  async ownerData(): Promise<OwnerData> {
    await this.#askGitHub(Date.now())
    return ownerView({
      now: Date.now(),
      latest: this.#latest,
      refused: this.#refused,
      outside: this.#outside,
      deploys: this.#deploys,
      keys: serverKeys(this.env),
      github: this.#github.summary,
    })
  }

  async publicData(): Promise<PublicData> {
    return publicView(await this.ownerData())
  }

  /** A server's points since `hours` ago, oldest first, with the minute going on. */
  history(server: string, hours: number): Point[] {
    if (!SERVERS.some((s) => s.name === server)) return []
    const from = Math.floor(Date.now() / 60_000) - Math.round(hours * 60)
    const points = [...this.#sql.exec<{ point: string }>('SELECT point FROM history WHERE server = ? AND minute >= ? ORDER BY minute', server, from)].map(
      (row) => JSON.parse(row.point) as Point,
    )
    const now = this.#minutes.get(server)
    if (now && now.minute >= from) points.push(toPoint(now))
    return points
  }
}
