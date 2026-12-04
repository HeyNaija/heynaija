import type { Db } from '@heynaija/db'
import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common'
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
  /** Resolves at once if the round changed since `watch`, else when it changes or after `ms`, whichever is first. Then stops. */
  wait(ms: number): Promise<void>
  /** Stops listening; for a request that answers without waiting. Safe to call again. */
  stop(): void
}

export const ROUND_CHANGES = Symbol('ROUND_CHANGES')

/**
 * One `LISTEN trivia_round` connection per API process, as chess's GameEvents: a
 * question opened, judged or voided in any process wakes every process's
 * long-polls (notifyRound in trivia.service.ts). If it drops, waiters time out as
 * usual and it reconnects.
 */
@Injectable()
export class RoundEvents implements RoundChanges, OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('TriviaEvents')
  private readonly waiters = new Map<string, Set<() => void>>()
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

  watch(roundId: string): RoundWatch {
    const set = this.waiters.get(roundId) ?? new Set()
    this.waiters.set(roundId, set)
    let changed = false
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let release: (() => void) | undefined
    const stop = () => {
      if (stopped) return
      stopped = true
      clearTimeout(timer)
      set.delete(onChange)
      if (!set.size && this.waiters.get(roundId) === set) this.waiters.delete(roundId)
      release?.()
    }
    const onChange = () => {
      changed = true
      if (release) stop()
    }
    set.add(onChange)
    return {
      wait: (ms) =>
        new Promise<void>((resolve) => {
          if (changed || stopped) {
            stop()
            return resolve()
          }
          release = resolve
          timer = setTimeout(stop, Math.max(0, ms))
        }),
      stop,
    }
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
