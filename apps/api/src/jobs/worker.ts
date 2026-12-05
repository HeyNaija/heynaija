import type { Logger } from '@nestjs/common'
import { DelayedError, type Job, type Processor, UnrecoverableError, type Worker } from 'bullmq'

/**
 * How long a job of a kind this process does not know waits before it is offered
 * again. During a deploy the old release may still run jobs while the new one
 * queues a new kind; by the time this has passed, the new release has usually
 * taken over the jobs (docs/adr/0036).
 */
export const UNKNOWN_JOB_RETRY_MS = 30_000

/**
 * How long a stopping worker waits for the jobs it is running. A deploy waits
 * for the old API to exit before starting the new one, so this is kept short:
 * enough for an email, a push or a picture. A longer job (a Keke answer, reading
 * the news feeds) finishes in the background if the process carries on, or is run
 * again by BullMQ once its lock lapses (about 30 seconds) if the process exits.
 */
export const STOP_GRACE_MS = 3_000

/**
 * How long a job stopped part-way waits before it is offered again. Not at once:
 * the stopping worker is usually already waiting for its next job, and BullMQ
 * would hand it this one straight back (stopWorker). By the time this has passed,
 * the process that runs jobs next has usually started its own (docs/adr/0036).
 */
export const STOPPED_RETRY_MS = 1_000

/** One kind of job: its data (as the producer queued it), and a signal that says this process is stopping its jobs. */
export type JobHandler = (data: any, stopping: AbortSignal) => Promise<unknown>

/**
 * A BullMQ processor that runs each job by its name. Two things it does that a
 * plain `if (name === ...)` did not:
 *
 * - **A kind it does not know is put off, not marked done.** An older release
 *   still running jobs during a deploy would otherwise swallow a new kind of job.
 * - **A job stopped part-way goes back in line.** A handler that watches
 *   `stopping` (a chess game being followed) throws when it ends early; the job
 *   then waits, as it was, for whichever process runs jobs next, instead of being
 *   marked done or failed. It is offered again STOPPED_RETRY_MS later.
 */
export function processorFor(
  log: Pick<Logger, 'warn'>,
  handlers: Record<string, JobHandler>,
  { unknownRetryMs = UNKNOWN_JOB_RETRY_MS, stoppedRetryMs = STOPPED_RETRY_MS }: { unknownRetryMs?: number; stoppedRetryMs?: number } = {},
): Processor {
  // Three parameters, so that BullMQ passes the signal (it checks the function's length).
  return async (job: Job, token?: string, signal?: AbortSignal) => {
    const handler = Object.hasOwn(handlers, job.name) ? handlers[job.name] : undefined
    if (!handler) {
      log.warn(`${job.name} ${job.id}: not a kind of job this release runs; offered again in ${unknownRetryMs / 1000} s`)
      await job.moveToDelayed(Date.now() + unknownRetryMs, token)
      throw new DelayedError()
    }
    const stopping = signal ?? new AbortController().signal
    try {
      return await handler(job.data, stopping)
    } catch (err) {
      if (stopping.aborted && !(err instanceof UnrecoverableError)) {
        await job.moveToDelayed(Date.now() + stoppedRetryMs, token)
        throw new DelayedError()
      }
      throw err
    }
  }
}

/** How often a stopping worker tells its jobs again that it is stopping (see stopWorker). */
const STOP_REPEAT_MS = 50

/**
 * Stops a worker: takes no new jobs, tells running ones it is stopping (those
 * that can stop part-way go back in line at once), and waits up to `graceMs` for
 * the rest. Never throws: a worker that will not close in time is left to finish.
 *
 * Jobs are told again every STOP_REPEAT_MS until the worker has closed, not
 * once. A worker that runs several jobs at once is usually already waiting for
 * its next one, and BullMQ still hands it the job that wait brings after close()
 * has begun. Without this, a new chess game queued at that moment would be
 * followed, unstopped, by the process that is stopping. (A job this stop puts
 * back in line waits STOPPED_RETRY_MS first, so that wait cannot bring it back.)
 */
export async function stopWorker(worker: Worker | undefined, log: Pick<Logger, 'warn'>, graceMs = STOP_GRACE_MS): Promise<void> {
  if (!worker) return
  const reason = 'this process is stopping its jobs'
  const closed = worker.close().catch((err: Error) => log.warn(`closing the ${worker.name} worker: ${err.message}`))
  worker.cancelAllJobs(reason)
  const again = setInterval(() => worker.cancelAllJobs(reason), STOP_REPEAT_MS)
  try {
    if (!(await within(closed, graceMs))) {
      log.warn(`${worker.name}: jobs still running after ${graceMs / 1000} s are left to finish, or to be offered again`)
    }
  } finally {
    clearInterval(again)
  }
}

/** Whether `work` settles within `ms`. It is not stopped if it does not; the timer never outlives the call. */
export async function within(work: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      work.then(
        () => true,
        () => true,
      ),
      new Promise<false>((done) => {
        timer = setTimeout(() => done(false), ms)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}
