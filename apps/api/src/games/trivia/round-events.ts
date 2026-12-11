import type { Db } from '@heynaija/db'
import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common'
import type { DrainsRequests } from '../../shutdown.js'
import { DB } from '../../tokens.js'

const CHANNEL = 'trivia_round'

type PoolClient = {
  on(event: 'notification', listener: (msg: { payload?: string }) => void): void
  on(event: 'error', listener: (err: Error) => void): void
  query(text: string): Promise<unknown>
  release(err?: Error): void
}

const poolOf = (db: Db) => (db as unknown as { $client: { connect(): Promise<PoolClient> } }).$client

/** Waits for a round to change, for the long-poll. */
export interface RoundChanges {
  /**
   * Starts listening for changes to `roundId` now. Call it before reading the round:
   * a change that commits after this call wakes the wait even if its NOTIFY arrives
   * before `wait` is called, and one that committed before it is in what the read sees.
   */
  watch(roundId: string): RoundWatch
}

/** One request's listening for a round's changes, from `RoundChanges.watch`. */
export interface RoundWatch {
  /**
   * Ends at once if the round changed since `watch`, else when it changes or after `ms`,
   * whichever is first; then stops listening. When many of a round's requests end at the same
   * moment, each resolves a little later than the moment, at random, over at most SPREAD_MS.
   */
  wait(ms: number): Promise<void>
  /** Stops listening; for a request that answers without waiting. Safe to call again. */
  stop(): void
}

export const ROUND_CHANGES = Symbol('ROUND_CHANGES')

/**
 * Pages that wake at one moment (a question appears, closes or is judged) are spread over at
 * most this long, so 2,000 replies do not ask for the database and the process all at once, and
 * answers being sent still get through. Nobody is always last: each wake-up's order is random.
 */
export const SPREAD_MS = 500
/** How much each page woken in the same moment adds to the spread, up to SPREAD_MS: about what one reply costs. */
export const SPREAD_PER_PAGE_MS = 0.25
/** Waits ending this close together count as one moment. */
const MOMENT_MS = 50

/**
 * One `LISTEN trivia_round` connection per API process, as chess's GameEvents: a
 * question opened, judged or voided in any process wakes every process's
 * long-polls (notifyRound in trivia.service.ts). If it drops, waiters time out as
 * usual and it reconnects.
 */
@Injectable()
export class RoundEvents implements RoundChanges, DrainsRequests, OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('TriviaEvents')
  private readonly waiters = new Map<string, Set<() => void>>()
  /** Every watch not yet stopped, to end them all when the process stops. */
  private readonly watches = new Set<() => void>()
  private draining = false
  /** Per round, the moment its waits last ended together, and how many were waiting then. */
  private readonly moments = new Map<string, { at: number; waiting: number }>()
  private client?: PoolClient
  private closed = false

  constructor(@Inject(DB) private readonly db: Db) {}

  async onApplicationBootstrap() {
    await this.connect()
  }

  async onModuleDestroy() {
    this.closed = true
    this.client?.release()
  }

  /** The process is stopping: every waiting long-poll answers now, and new ones do not wait (docs/adr/0036). */
  drainRequests() {
    this.draining = true
    for (const stop of [...this.watches]) stop()
  }

  watch(roundId: string): RoundWatch {
    const set = this.waiters.get(roundId) ?? new Set()
    this.waiters.set(roundId, set)
    let changed = false
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let release: ((afterMs: number) => void) | undefined
    const leave = () => {
      stopped = true
      clearTimeout(timer)
      set.delete(onChange)
      this.watches.delete(stop)
      if (!set.size && this.waiters.get(roundId) === set) this.waiters.delete(roundId)
    }
    const stop = () => {
      if (stopped) return
      leave()
      release?.(0)
    }
    // The wait is over: the round changed, or its time is up.
    const end = () => {
      if (stopped) return
      const afterMs = this.spread(roundId, set.size)
      leave()
      release?.(afterMs)
    }
    const onChange = () => {
      changed = true
      if (release) end()
    }
    set.add(onChange)
    this.watches.add(stop)
    if (this.draining) stop()
    return {
      wait: (ms) =>
        new Promise<void>((resolve) => {
          if (stopped) return resolve()
          release = (afterMs) => (afterMs > 0 ? setTimeout(resolve, afterMs) : resolve())
          if (changed) return end()
          timer = setTimeout(end, Math.max(0, ms))
        }),
      stop,
    }
  }

  /** How long after its moment one ending wait resolves: at random, within a spread that grows with the pages waking together. */
  private spread(roundId: string, waiting: number): number {
    const now = performance.now()
    let moment = this.moments.get(roundId)
    if (!moment || now - moment.at > MOMENT_MS) {
      moment = { at: now, waiting }
      this.moments.set(roundId, moment)
      for (const [id, old] of this.moments) if (now - old.at > 60_000) this.moments.delete(id)
    }
    // A lone wait that ended just before the crowd does not set the crowd's spread.
    moment.waiting = Math.max(moment.waiting, waiting)
    return Math.random() * Math.min(SPREAD_MS, moment.waiting * SPREAD_PER_PAGE_MS)
  }

  private wake(roundId: string) {
    for (const onChange of [...(this.waiters.get(roundId) ?? [])]) onChange()
  }

  private async connect(): Promise<void> {
    if (this.closed) return
    try {
      const client = await poolOf(this.db).connect()
      client.on('notification', (msg) => msg.payload && this.wake(msg.payload))
      client.on('error', (err) => {
        this.logger.warn(`lost the ${CHANNEL} listener: ${err.message}; reconnecting`)
        client.release(err)
        this.client = undefined
        setTimeout(() => void this.connect(), 1000)
      })
      await client.query(`LISTEN ${CHANNEL}`)
      this.client = client
    } catch (err) {
      this.logger.warn(`could not listen for ${CHANNEL}: ${(err as Error).message}; trying again`)
      setTimeout(() => void this.connect(), 5000)
    }
  }
}
