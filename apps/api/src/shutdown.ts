import { type INestApplication, Logger } from '@nestjs/common'
import { DiscoveryService } from '@nestjs/core'
import type { FastifyInstance } from 'fastify'
import { JobLock, providersWith } from './jobs/job-lock.js'
import { within } from './jobs/worker.js'

/** A part of the API holding requests open while it waits for something (the chess and Trivia long-polls). */
export interface DrainsRequests {
  /** The process is stopping: every waiting request answers now, and new ones do not wait. */
  drainRequests(): void
}

export const drainsRequests = (x: unknown): x is DrainsRequests => typeof (x as DrainsRequests | null)?.drainRequests === 'function'

/** How long requests under way may take to finish once the API stops taking new ones. */
export const HTTP_DRAIN_MS = 8_000
/** How often, while the HTTP server closes, connections that have finished their last request are closed. */
export const IDLE_SWEEP_MS = 50
/** The most a stop may take before the process exits regardless. Docker waits longer (stop_grace_period in compose.yml). */
export const STOP_LIMIT_MS = 15_000

/**
 * Stops the API cleanly when Docker (or a person) asks it to, so a deploy loses
 * nothing (docs/adr/0036). Nest's own shutdown hooks close the database and Redis
 * before the HTTP server, which would fail the requests still under way, so the
 * order is ours:
 *
 * 1. Long-polls answer at once, so they do not hold the stop for 25 seconds.
 * 2. The HTTP server stops taking requests and finishes those under way, while
 *    the background jobs stop and the job lock is let go, for the next process.
 *    A connection is closed as soon as its last request has its answer. Node
 *    closes only the connections idle when the close begins; one whose long-poll
 *    answered just after stayed open for the client's keep-alive (nginx's to the
 *    API, 60 s), and held the stop until it gave up after 15 s (docs/adr/0039).
 * 3. Everything else closes (queues, Redis, listeners), through Nest's hooks.
 */
export async function stopCleanly(app: INestApplication, log: Pick<Logger, 'log' | 'warn'> = new Logger('Stop')): Promise<void> {
  const began = Date.now()
  const took = (from: number) => `${Date.now() - from} ms`
  for (const part of providersWith(app.get(DiscoveryService), drainsRequests)) part.drainRequests()
  const http = app.getHttpAdapter().getInstance() as FastifyInstance
  let requests = '', jobs = ''
  const sweep = setInterval(() => http.server.closeIdleConnections(), IDLE_SWEEP_MS)
  const [drained] = await Promise.all([
    within(http.close(), HTTP_DRAIN_MS).finally(() => {
      clearInterval(sweep)
      requests = took(began)
    }),
    app.get(JobLock).stop().finally(() => (jobs = took(began))),
  ])
  if (!drained) log.warn(`requests still under way after ${HTTP_DRAIN_MS / 1000} s; closing the rest anyway`)
  const closing = Date.now()
  await app.close()
  log.log(`stopped in ${took(began)}: requests ${requests}, jobs ${jobs}, the rest ${took(closing)}`)
}

/** Stops cleanly on SIGTERM (Docker) or SIGINT (Ctrl-C), once, and exits; past STOP_LIMIT_MS it exits regardless. */
export function stopOnSignals(app: INestApplication, log: Pick<Logger, 'log' | 'warn' | 'error'> = new Logger('Stop')): void {
  let stopping = false
  const stop = (signal: NodeJS.Signals) => {
    if (stopping) return
    stopping = true
    log.log(`${signal}: stopping`)
    setTimeout(() => {
      log.error(`still stopping after ${STOP_LIMIT_MS / 1000} s; exiting`)
      process.exit(1)
    }, STOP_LIMIT_MS).unref()
    stopCleanly(app, log).then(
      () => process.exit(0),
      (err: Error) => {
        log.error(`stopping: ${err.stack ?? err.message}`)
        process.exit(1)
      },
    )
  }
  process.on('SIGTERM', stop)
  process.on('SIGINT', stop)
}
