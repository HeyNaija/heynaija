import type { Db } from '@heynaija/db'
import { Logger } from '@nestjs/common'
import type { DiscoveryService } from '@nestjs/core'

/**
 * A part of the API that runs background jobs: BullMQ workers, their schedules,
 * and catch-up work done when jobs start. Only the API process holding the job
 * lock runs them (docs/adr/0036); every process can still queue jobs.
 */
export interface JobRunner {
  /** Starts this part's workers and schedules. Called only in the process that holds the job lock. */
  startJobs(): Promise<void>
  /**
   * Stops them, waiting briefly for jobs under way. Called when the process stops,
   * when it loses the lock, and after a start that failed part-way (so it may come
   * before `startJobs` has finished, or without it). Never throws.
   */
  stopJobs(): Promise<void>
}

export const isJobRunner = (x: unknown): x is JobRunner =>
  typeof (x as JobRunner | null)?.startJobs === 'function' && typeof (x as JobRunner | null)?.stopJobs === 'function'

/** Every provider of the app that `is` matches, once each (a provider registered under two tokens is one instance). */
export function providersWith<T>(discovery: Pick<DiscoveryService, 'getProviders'>, is: (x: unknown) => x is T): T[] {
  const found = new Set<T>()
  for (const wrapper of discovery.getProviders()) {
    const instance: unknown = wrapper.instance
    if (wrapper.isDependencyTreeStatic() && is(instance)) found.add(instance)
  }
  return [...found]
}

/** The little of a pg pool client the lock needs. */
export type LockClient = {
  query(text: string, values?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>
  on(event: 'error', listener: (err: Error) => void): unknown
  on(event: 'end', listener: () => void): unknown
  /** `true` closes the connection instead of returning it to the pool. */
  release(destroy?: boolean): void
}

/** Beside the migrations' lock (MIGRATE_LOCK_KEY, 7_340_001). */
export const JOB_LOCK_KEY_BASE = 7_340_100

/**
 * The lock's key: one per Redis database, since that is where the queues are.
 * Every API process of a server reaches the same Redis database, by whatever
 * address, so they share one lock. A second API run against the same Postgres
 * with queues of its own (development, on another Redis database) has its own.
 */
export function jobLockKey(redisUrl: string): number {
  const db = Number(new URL(redisUrl).pathname.slice(1) || 0)
  return JOB_LOCK_KEY_BASE + (Number.isInteger(db) && db >= 0 ? db : 0)
}

export type JobLockTiming = {
  /** How often a process without the lock asks for it. */
  pollMs: number
  /** How often the holder checks its connection is still there, and how long it waits for an answer. */
  heartbeatMs: number
  /** How long to wait after losing the connection before connecting again. */
  retryMs: number
}

export const JOB_LOCK_TIMING: JobLockTiming = { pollMs: 1000, heartbeatMs: 5000, retryMs: 2000 }

/**
 * Runs the background jobs in one API process at a time: the one holding a
 * Postgres advisory lock (docs/adr/0036). The lock belongs to a database
 * connection of its own, so Postgres lets go of it when that connection ends,
 * however the process ended. If the connection drops, this process stops its jobs
 * before it connects again, so two processes never knowingly run jobs at once.
 */
export class JobLock {
  private readonly log = new Logger('Jobs')
  private loop?: Promise<void>
  private stopping = false
  private held = false
  private started: JobRunner[] = []
  private wake?: () => void

  constructor(
    private readonly connect: () => Promise<LockClient>,
    private readonly key: number,
    private readonly runners: () => JobRunner[],
    private readonly timing: JobLockTiming = JOB_LOCK_TIMING,
  ) {}

  /** Whether this process runs the background jobs now. */
  get running(): boolean {
    return this.held
  }

  /** Starts asking for the lock, and running the jobs once it has it. */
  start(): void {
    this.loop ??= this.run()
  }

  /** Stops the jobs (if this process runs them) and lets go of the lock. */
  async stop(): Promise<void> {
    this.stopping = true
    this.wake?.()
    await this.loop
  }

  /** Nest's hook, for an app closed some other way than stopCleanly (tests, a CLI): the same as stop. */
  async onModuleDestroy(): Promise<void> {
    await this.stop()
  }

  private async run(): Promise<void> {
    let told = false
    while (!this.stopping) {
      let client: LockClient | undefined
      // Set by the connection's own events too, so kept in an object TypeScript does not narrow.
      const connection: { lost?: Error } = {}
      try {
        client = await this.connect()
        client.on('error', (err) => {
          connection.lost ??= err
          this.wake?.()
        })
        client.on('end', () => {
          connection.lost ??= new Error('the connection ended')
          this.wake?.()
        })
        while (!this.stopping && !connection.lost) {
          if (!this.held) {
            const { rows } = await client.query('select pg_try_advisory_lock($1) as locked', [this.key])
            if (rows[0]?.locked === true) await this.startRunners()
            else if (!told) this.log.log('another API process runs the background jobs; this one takes over when it stops')
            told = true
          } else {
            await answersWithin(client, this.timing.heartbeatMs)
          }
          if (!this.stopping && !connection.lost) await this.sleep(this.held ? this.timing.heartbeatMs : this.timing.pollMs)
        }
      } catch (err) {
        connection.lost ??= err as Error
      }
      const { lost } = connection
      // The jobs stop before the lock is let go, and before it is asked for again.
      if (this.held) await this.stopRunners(this.stopping ? 'this process is stopping' : lost?.message)
      // Closed, not returned to the pool: ending the session is what lets go of the lock.
      client?.release(true)
      if (lost && !this.stopping) {
        this.log.warn(`job lock: ${lost.message}; trying again in ${this.timing.retryMs / 1000} s`)
        await this.sleep(this.timing.retryMs)
      }
    }
  }

  private async startRunners(): Promise<void> {
    this.held = true
    const runners = this.runners()
    for (const runner of runners) {
      this.started.push(runner)
      try {
        await runner.startJobs()
      } catch (err) {
        // All or nothing: what did start is stopped, the lock let go, and the start tried again.
        throw new Error(`starting the background jobs failed: ${(err as Error).message}`)
      }
    }
    this.log.log(`this API process runs the background jobs (${runners.length} parts)`)
  }

  private async stopRunners(why = 'the job lock was lost'): Promise<void> {
    const started = this.started
    this.started = []
    this.held = false
    await Promise.all(
      started.map((runner) =>
        runner.stopJobs().catch((err: Error) => this.log.warn(`stopping ${runner.constructor.name}: ${err.message}`)),
      ),
    )
    this.log.log(`stopped the background jobs: ${why}`)
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((done) => {
      const finish = () => {
        clearTimeout(timer)
        done()
      }
      const timer = setTimeout(finish, ms)
      this.wake = finish
    })
  }
}

/** Throws if the connection does not answer within `ms`: one that hangs is as good as lost. */
async function answersWithin(client: LockClient, ms: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined
  try {
    await Promise.race([
      client.query('select 1'),
      new Promise<never>((_, fail) => {
        timer = setTimeout(() => fail(new Error(`the job lock's connection did not answer within ${ms / 1000} s`)), ms)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

/** The app's job lock: a connection from the app's own pool (held while the process runs), and every JobRunner provider. */
export function jobLockFor(db: Db, redisUrl: string, discovery: Pick<DiscoveryService, 'getProviders'>): JobLock {
  // drizzle keeps the pg pool it was made with as `$client`.
  const pool = (db as unknown as { $client: { connect(): Promise<LockClient> } }).$client
  return new JobLock(() => pool.connect(), jobLockKey(redisUrl), () => providersWith(discovery, isJobRunner))
}
