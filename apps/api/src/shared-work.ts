import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { Logger, type OnModuleDestroy } from '@nestjs/common'
import { Redis } from 'ioredis'

export const SHARED_WORK = Symbol('SHARED_WORK')

/**
 * Work whose result is the same in every API process, such as Discover's ranking
 * for one minute (docs/adr/0039). With several processes, each would otherwise do
 * it itself: on the load-test server, 4 processes working out the same minute at
 * the same moment took Postgres 8 times as long as one.
 */
export interface SharedWork {
  /**
   * The result kept under `key`, or `work`'s. One process does the work and keeps
   * the result for `keepMs`; any other asking meanwhile waits for it and reads it.
   */
  once(key: string, keepMs: number, work: () => Promise<Buffer>): Promise<Buffer>
}

/** Each process does its own work: for tests, and what Redis being away comes to. */
export const ALONE: SharedWork = { once: (_key, _keepMs, work) => work() }

export type SharedWorkTiming = {
  /** How long a process may hold the work before another may take it over. */
  claimMs: number
  /** How long a waiting process waits for another's result before doing the work itself. */
  waitMs: number
  /** How often a waiting process looks for the result. */
  pollMs: number
}

const TIMING: SharedWorkTiming = { claimMs: 60_000, waitMs: 30_000, pollMs: 100 }

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))

/**
 * Shared through Redis. The first process to find no result claims the work
 * (`<key>:working`, set only if absent, expiring after `claimMs`), does it and
 * keeps the result. The others look for the result every `pollMs`. If the claim
 * goes without a result (that process failed or stopped), the next to look
 * claims it. Redis is an optimisation, never a dependency: when it fails, or no
 * result comes within `waitMs`, a process does the work itself, as one process
 * alone always did.
 */
export class RedisSharedWork implements SharedWork, OnModuleDestroy {
  private readonly logger = new Logger(RedisSharedWork.name)
  private readonly redis: Redis

  constructor(
    redisUrl: string,
    private readonly timing: SharedWorkTiming = TIMING,
  ) {
    this.redis = new Redis(redisUrl, { enableOfflineQueue: false, maxRetriesPerRequest: 1 })
    this.redis.on('error', (err: Error) => this.logger.warn(`shared work unavailable: ${err.message}`))
  }

  async once(key: string, keepMs: number, work: () => Promise<Buffer>): Promise<Buffer> {
    const claim = `${key}:working`
    const me = randomUUID()
    const giveUpAt = Date.now() + this.timing.waitMs
    let claimed = false
    try {
      for (;;) {
        const kept = await this.redis.getBuffer(key)
        if (kept) return kept
        if ((await this.redis.set(claim, me, 'PX', this.timing.claimMs, 'NX')) === 'OK') {
          claimed = true
          break
        }
        if (Date.now() >= giveUpAt) break
        await sleep(this.timing.pollMs)
      }
    } catch {
      // Redis is away: as one process alone.
    }
    if (!claimed) return work()
    // This process claimed it. A failure lets go of the claim, so the next to look takes it on.
    let result: Buffer
    try {
      result = await work()
    } catch (err) {
      await this.letGo(claim, me)
      throw err
    }
    try {
      await this.redis.set(key, result, 'PX', keepMs)
    } catch {
      // Not kept: the others do the work themselves once their wait is up.
    }
    await this.letGo(claim, me)
    return result
  }

  /** Deletes the claim only if it is still this process's: one that took too long may have been taken over. */
  private async letGo(claim: string, me: string): Promise<void> {
    try {
      await this.redis.eval(`if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) end return 0`, 1, claim, me)
    } catch {
      // It expires after claimMs.
    }
  }

  /**
   * Resolves once connected. Until then each call works alone, rather than wait:
   * a process serving pages has been connected since it started. For tests.
   */
  async ready(): Promise<void> {
    if (this.redis.status !== 'ready') await once(this.redis, 'ready')
  }

  async onModuleDestroy(): Promise<void> {
    this.redis.disconnect()
  }
}
