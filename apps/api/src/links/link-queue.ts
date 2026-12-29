import { createHash } from 'node:crypto'
import { Inject, Injectable, Logger, type OnModuleDestroy } from '@nestjs/common'
import { type ConnectionOptions, Queue, Worker } from 'bullmq'
import type { Env } from '../env.js'
import type { JobRunner } from '../jobs/job-lock.js'
import { processorFor, stopWorker } from '../jobs/worker.js'
import { ENV } from '../tokens.js'
import { LINK_JOBS, type LinkJobs, LinksService } from './links.service.js'

const QUEUE = 'links'
const SWEEP_EVERY_MS = 60 * 60 * 1000
// Reading other people's pages is mostly waiting, but each one can be slow: a few
// at a time, so one dead site does not hold up the rest.
const CONCURRENCY = 4
// A backstop: a preview is a page and a picture, each held to a few seconds by the
// fetcher. If something still hangs, the job fails (and is retried) instead of
// keeping one of the four slots for good.
export const JOB_TIMEOUT_MS = 60_000

/** Rejects if `work` has not settled within `ms`; the timer never outlives the call. */
export async function withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, fail) => {
        timer = setTimeout(() => fail(new Error(`job timed out after ${ms} ms`)), ms)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

const connection = (env: Env): ConnectionOptions => ({
  url: env.REDIS_URL,
  // Workers block on Redis; BullMQ requires retries to be left to it.
  maxRetriesPerRequest: null,
})

/** The producer side: a BullMQ queue on Redis. */
@Injectable()
export class BullLinkJobs implements LinkJobs, OnModuleDestroy {
  readonly queue: Queue

  constructor(@Inject(ENV) env: Env) {
    this.queue = new Queue(QUEUE, {
      connection: connection(env),
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: 'exponential', delay: 5000 },
        // Finished jobs go at once, so the same address can be queued again when its preview is due.
        removeOnComplete: true,
        removeOnFail: { age: 24 * 3600 },
      },
    })
  }

  async buildPreview(url: string): Promise<void> {
    // The address as job ID: queueing it twice while one is waiting runs it once.
    await this.queue.add('preview', { url }, { jobId: `preview-${createHash('sha1').update(url).digest('hex')}` })
  }

  async onModuleDestroy(): Promise<void> {
    await this.queue.close()
  }
}

/** The consumer side, in the API process that runs jobs (docs/adr/0036), like the media worker. */
@Injectable()
export class LinkWorker implements JobRunner {
  private readonly log = new Logger(LinkWorker.name)
  private worker?: Worker

  constructor(
    @Inject(ENV) private readonly env: Env,
    @Inject(LinksService) private readonly links: LinksService,
    @Inject(LINK_JOBS) private readonly jobs: BullLinkJobs,
  ) {}

  async startJobs(): Promise<void> {
    await this.jobs.queue.upsertJobScheduler('sweep-links', { every: SWEEP_EVERY_MS }, { name: 'sweep', data: {} })
    this.worker = new Worker(
      QUEUE,
      processorFor(this.log, {
        preview: (data: { url: string }) => withDeadline(this.links.buildPreview(data.url), JOB_TIMEOUT_MS),
        sweep: async () => {
          await this.links.sweep()
          await this.links.checkXPosts()
        },
      }),
      { connection: connection(this.env), concurrency: CONCURRENCY },
    )
    this.worker.on('failed', (job, err) => this.log.warn(`${job?.name} ${job?.id} failed: ${err.message}`))
  }

  async stopJobs(): Promise<void> {
    await stopWorker(this.worker, this.log)
    this.worker = undefined
  }
}
