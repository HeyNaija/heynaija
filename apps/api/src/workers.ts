// Runs API_WORKERS copies of the API on one port, so answering requests can use
// more than one CPU core (docs/adr/0039). One API process tops out at about one
// core: in the load test of 4 December 2026 it was the limit for a 4,000-player
// Trivia round (docs/loadtest.md). Like the web app's workers.mjs.
//
// The copies share the port and nothing else. What they must agree on is already
// outside them: sessions, rate limits and job queues in Redis; long-polls woken by
// Postgres NOTIFY, which reaches every process's listener; and the background jobs
// run by whichever process holds the job lock (docs/adr/0036).
//
// The Docker image runs this instead of main.js (Dockerfile, `api` target). With
// API_WORKERS unset or 1 it is main.js and nothing else.
import cluster, { type Worker } from 'node:cluster'

/** Each process's database connections when there are several and DATABASE_POOL_MAX is not set (docs/adr/0039). */
export const POOL_PER_PROCESS = 12

/** A worker that keeps dying is a broken release, not a fluke: past this many restarts in a minute, give up. */
const MAX_RESTARTS = 10
const RESTART_WINDOW_MS = 60_000
/**
 * Each process exits by itself within 15 seconds of SIGTERM (STOP_LIMIT_MS in
 * shutdown.ts). One that has not by this point is stuck: it is killed, so the
 * container stops before Docker's 20 seconds (stop_grace_period in compose.yml).
 */
const STOP_LIMIT_MS = 17_000

const raw = process.env.API_WORKERS?.trim() || '1'
const workers = Number(raw)
if (!/^\d+$/.test(raw) || !Number.isInteger(workers) || workers < 1) {
  console.error(`API_WORKERS must be a positive whole number, got ${process.env.API_WORKERS}`)
  process.exit(1)
}

if (workers === 1 || !cluster.isPrimary) {
  await import('./main.js')
} else {
  // Every process has a pool of its own, so the database sees workers × pool. The
  // default of 20 (packages/db) suits one process; several get fewer each.
  if (!process.env.DATABASE_POOL_MAX?.trim()) process.env.DATABASE_POOL_MAX = String(POOL_PER_PROCESS)
  const pool = Number(process.env.DATABASE_POOL_MAX)
  console.log(`API: ${workers} processes on one port, up to ${pool} database connections each (${workers * pool} in all)`)

  let stopping = false
  /** What this process exits with once its processes have: 1 when it gave up on them. */
  let exitCode = 0
  let restarts: number[] = []

  /**
   * Processes not yet exited. Node removes one from cluster.workers only once its
   * exit and the end of its IPC channel have both been seen, in either order, so
   * a count of cluster.workers can still include the one that just exited.
   */
  const alive = () => Object.values(cluster.workers ?? {}).filter((worker): worker is Worker => worker !== undefined && !worker.isDead())

  for (let i = 0; i < workers; i++) cluster.fork()

  cluster.on('exit', (worker, code, signal) => {
    if (stopping) {
      if (alive().length === 0) process.exit(exitCode)
      return
    }
    // The job lock was on that process's own connection, which ended with it, so
    // another process takes the jobs over within about a second (docs/adr/0036).
    const now = Date.now()
    restarts = [...restarts.filter((at) => now - at < RESTART_WINDOW_MS), now]
    if (restarts.length > MAX_RESTARTS) {
      console.error(`API process ${worker.process.pid} exited (${signal ?? code}); ${MAX_RESTARTS} restarts in a minute, giving up`)
      stop('SIGTERM', 1)
      return
    }
    console.error(`API process ${worker.process.pid} exited (${signal ?? code}); starting another`)
    cluster.fork()
  })

  // `docker stop` signals this process only. Each process stops as one API alone
  // does (shutdown.ts): long-polls answer, requests finish, the job lock is let go.
  // Then they exit, and so does this one.
  const stop = (signal: NodeJS.Signals, code = 0) => {
    if (stopping) return
    stopping = true
    exitCode = code
    setTimeout(() => {
      const left = alive()
      console.error(`${left.length} API processes still stopping after ${STOP_LIMIT_MS / 1000} s; killing them`)
      for (const worker of left) worker.process.kill('SIGKILL')
      process.exit(1)
    }, STOP_LIMIT_MS).unref()
    const left = alive()
    if (left.length === 0) process.exit(exitCode)
    for (const worker of left) worker.process.kill(signal)
  }
  process.on('SIGTERM', () => stop('SIGTERM'))
  process.on('SIGINT', () => stop('SIGINT'))
}
