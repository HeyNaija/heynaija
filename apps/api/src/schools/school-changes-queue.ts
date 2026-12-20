import { Inject, Injectable, Logger } from '@nestjs/common'
import { Queue, Worker } from 'bullmq'
import type { Env } from '../env.js'
import type { JobRunner } from '../jobs/job-lock.js'
import { processorFor, stopWorker } from '../jobs/worker.js'
import { ENV } from '../tokens.js'
import { SchoolChangesService } from './school-changes.js'

const QUEUE = 'schools'
const HOUR_MS = 60 * 60 * 1000

/**
 * Find your set's hourly pass (docs/adr/0052), in the API process that runs jobs
 * (docs/adr/0036): a change nobody said no to goes live after 3 days (a merge after
 * 7), and anything still waiting after 14 days lapses. An answer decides a change
 * at once, so this is only for the ones time decides.
 */
@Injectable()
export class SchoolChangesWorker implements JobRunner {
  private readonly log = new Logger(SchoolChangesWorker.name)
  private queue?: Queue
  private worker?: Worker

  constructor(
    @Inject(ENV) private readonly env: Env,
    @Inject(SchoolChangesService) private readonly changes: Pick<SchoolChangesService, 'settleDue'>,
  ) {}

  async startJobs(): Promise<void> {
    const connection = { url: this.env.REDIS_URL, maxRetriesPerRequest: null }
    this.queue = new Queue(QUEUE, { connection, defaultJobOptions: { removeOnComplete: true, removeOnFail: { age: 24 * 3600 } } })
    await this.queue.upsertJobScheduler('settle-school-changes', { every: HOUR_MS }, { name: 'settle', data: {} })
    this.worker = new Worker(
      QUEUE,
      processorFor(this.log, {
        settle: async () => {
          const { live, lapsed } = await this.changes.settleDue()
          if (live || lapsed) this.log.log(`school changes: ${live} went live, ${lapsed} lapsed`)
        },
      }),
      { connection, concurrency: 1 },
    )
    this.worker.on('failed', (job, err) => this.log.warn(`${job?.name} ${job?.id} failed: ${err.message}`))
  }

  async stopJobs(): Promise<void> {
    await stopWorker(this.worker, this.log)
    this.worker = undefined
    await this.queue?.close().catch(() => undefined)
    this.queue = undefined
  }
}
