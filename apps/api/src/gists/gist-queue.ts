import { Inject, Injectable, Logger } from '@nestjs/common'
import { type ConnectionOptions, Queue, Worker } from 'bullmq'
import type { Env } from '../env.js'
import type { JobRunner } from '../jobs/job-lock.js'
import { processorFor, stopWorker } from '../jobs/worker.js'
import { ENV } from '../tokens.js'
import { livekitConfigured } from './gists-enabled.guard.js'
import { GistsService } from './gists.service.js'

const QUEUE = 'gists'
const SCHEDULER = 'reconcile-gists'
// A lost webhook is put right within a minute, and the reconcile's two-minute
// absences (a host, a speaker) are acted on soon after they are due.
const RECONCILE_EVERY_MS = 60_000

const connection = (env: Env): ConnectionOptions => ({
  url: env.REDIS_URL,
  // Workers block on Redis; BullMQ requires retries to be left to it.
  maxRetriesPerRequest: null,
})

/**
 * Runs GistsService.reconcile once a minute while LiveKit is configured, in the
 * API process that runs jobs (docs/adr/0036). BullMQ's job scheduler keeps it to
 * one run a minute.
 * It runs whatever the `gists` flag says, since the flag can change at any time:
 * with it off, the reconcile takes everyone out of Gists still live, and their
 * rooms then end. Without LiveKit the schedule is taken away, so nothing runs.
 */
@Injectable()
export class GistReconciler implements JobRunner {
  private readonly log = new Logger(GistReconciler.name)
  private queue?: Queue
  private worker?: Worker

  constructor(
    @Inject(ENV) private readonly env: Env,
    @Inject(GistsService) private readonly gists: GistsService,
  ) {}

  async startJobs(): Promise<void> {
    this.queue = new Queue(QUEUE, {
      connection: connection(this.env),
      defaultJobOptions: { removeOnComplete: true, removeOnFail: { age: 24 * 3600 } },
    })
    if (!livekitConfigured(this.env)) {
      await this.queue.removeJobScheduler(SCHEDULER)
      return
    }
    await this.queue.upsertJobScheduler(SCHEDULER, { every: RECONCILE_EVERY_MS }, { name: 'reconcile', data: {} })
    this.worker = new Worker(QUEUE, processorFor(this.log, { reconcile: () => this.gists.reconcile() }), { connection: connection(this.env) })
    this.worker.on('failed', (job, err) => this.log.warn(`${job?.name} ${job?.id} failed: ${err.message}`))
  }

  async stopJobs(): Promise<void> {
    await stopWorker(this.worker, this.log)
    await this.queue?.close().catch(() => undefined)
    this.worker = undefined
    this.queue = undefined
  }
}
