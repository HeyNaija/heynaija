import type { Db } from '@heynaija/db'
import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common'
import { sql } from 'drizzle-orm'
import type { DrainsRequests } from '../../shutdown.js'
import { DB } from '../../tokens.js'

const CHANNEL = 'chess_game'

/** The little of a pg pool client this needs. */
type PoolClient = {
  on(event: 'notification', listener: (msg: { payload?: string }) => void): void
  on(event: 'error', listener: (err: Error) => void): void
  query(text: string): Promise<unknown>
  release(err?: Error): void
}

/** drizzle keeps the pg pool it was made with as `$client`. */
const poolOf = (db: Db) => (db as unknown as { $client: { connect(): Promise<PoolClient> } }).$client

/** Tells every API process a game changed. Runs inside the caller's transaction, if any: Postgres sends it on commit. */
export async function publishGameChange(db: Pick<Db, 'execute'>, gameId: string): Promise<void> {
  await db.execute(sql`select pg_notify(${CHANNEL}, ${gameId})`)
}

/** Waits for a game to change, for the long-poll. */
export interface GameChanges {
  /**
   * Starts listening for changes to `gameId` now. Call it before reading the game:
   * a change that commits after this call wakes the wait even if its NOTIFY arrives
   * before `wait` is called, and one that committed before it is in what the read sees.
   */
  watch(gameId: string): GameWatch
}

/** One request's listening for a game's changes, from `GameChanges.watch`. */
export interface GameWatch {
  /** Resolves at once if the game changed since `watch`, else when it changes or after `ms`, whichever is first. Then stops. */
  wait(ms: number): Promise<void>
  /** Stops listening; for a request that answers without waiting. Safe to call again. */
  stop(): void
}

export const GAME_CHANGES = Symbol('GAME_CHANGES')

/**
 * One `LISTEN chess_game` connection per API process (docs/adr/0028): whichever
 * process watches a game on Lichess, every process's long-polls hear about it.
 * If the connection drops, waiters time out as usual and it reconnects.
 */
@Injectable()
export class GameEvents implements GameChanges, DrainsRequests, OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('ChessEvents')
  private readonly waiters = new Map<string, Set<() => void>>()
  /** Every watch not yet stopped, to end them all when the process stops. */
  private readonly watches = new Set<() => void>()
  private draining = false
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

  watch(gameId: string): GameWatch {
    const set = this.waiters.get(gameId) ?? new Set()
    this.waiters.set(gameId, set)
    let changed = false
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let release: (() => void) | undefined
    const stop = () => {
      if (stopped) return
      stopped = true
      clearTimeout(timer)
      set.delete(onChange)
      this.watches.delete(stop)
      if (!set.size && this.waiters.get(gameId) === set) this.waiters.delete(gameId)
      release?.()
    }
    const onChange = () => {
      changed = true
      if (release) stop()
    }
    set.add(onChange)
    this.watches.add(stop)
    if (this.draining) stop()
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

  private wake(gameId: string) {
    for (const onChange of [...(this.waiters.get(gameId) ?? [])]) onChange()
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
