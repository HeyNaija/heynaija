import { createHash } from 'node:crypto'
import type pg from 'pg'

// Postgres plans a statement each time it is sent without a name. The API's
// biggest queries took longer to plan than to run: loading a feed's posts took
// about 21 ms to plan and 3 ms to run, on every call (docs/adr/0040). A statement
// sent with a name is prepared once on its connection, and Postgres can keep its
// plan for the next call. So the pool names each query that keeps coming back,
// by a hash of its text, and pg prepares it once per connection.

/** A query is named from its third run in a process: one that runs once or twice is not worth a kept plan. */
export const NAME_AFTER_RUNS = 3

/**
 * At most this many names in a process, so each connection keeps at most this many
 * plans. The load test used about 60; each kept plan costs Postgres memory on every
 * connection that ran it (docs/adr/0040).
 */
export const MAX_NAMES = 300

/** How many not-yet-named queries' runs are counted before the count starts over. */
const MAX_COUNTED = 10_000

const PREFIX = 'hn_'

/** Which queries are sent under a name, for one process. */
export class StatementNames {
  private readonly runs = new Map<string, number>()
  private readonly named = new Set<string>()
  private readonly refused = new Set<string>()
  private warned = false

  constructor(
    private readonly after = NAME_AFTER_RUNS,
    private readonly max = MAX_NAMES,
    private readonly warn: (message: string) => void = (message) => console.warn(message),
  ) {}

  /** The name to send `text` under, or undefined to send it without one this time. */
  nameFor(text: string): string | undefined {
    const hash = createHash('sha1').update(text).digest('hex').slice(0, 24)
    if (this.named.has(hash)) return PREFIX + hash
    if (this.refused.has(hash)) return undefined
    const runs = (this.runs.get(hash) ?? 0) + 1
    if (runs < this.after) {
      if (this.runs.size >= MAX_COUNTED) this.runs.clear()
      this.runs.set(hash, runs)
      return undefined
    }
    this.runs.delete(hash)
    if (this.named.size >= this.max) {
      if (!this.warned) {
        this.warned = true
        this.warn(`packages/db: ${this.max} queries already have a name; new ones are planned on every run. A query whose text keeps changing (a list of values written into it) should send the list as one array.`)
      }
      return undefined
    }
    this.named.add(hash)
    return PREFIX + hash
  }

  /**
   * Postgres refused the kept plan of `name`: a migration changed the columns it
   * returns. From now on it goes without a name in this process.
   */
  refuse(name: string): void {
    const hash = name.slice(PREFIX.length)
    this.named.delete(hash)
    this.refused.add(hash)
  }

  /** How many queries have a name. */
  get size(): number {
    return this.named.size
  }
}

/**
 * True for Postgres's refusal to run a kept plan whose result columns have
 * changed, as after a migration adds a column to a table a `select *` reads.
 */
export const planRefused = (err: unknown): boolean =>
  typeof err === 'object' && err !== null && (err as { code?: unknown }).code === '0A000'
  && /cached plan must not change result type/.test(String((err as { message?: unknown }).message))

type QueryConfig = { text: string; name?: string; submit?: unknown }
type Query = (...args: unknown[]) => unknown

const unnamedConfig = (config: unknown): config is QueryConfig =>
  typeof config === 'object' && config !== null
  && typeof (config as QueryConfig).text === 'string'
  && !(config as QueryConfig).name
  // A cursor or a stream manages its own statement.
  && typeof (config as QueryConfig).submit !== 'function'

/**
 * Names the queries the pool's connections run (see the top of this file). A
 * query refused by Postgres because a migration changed what it returns fails
 * once, then goes without a name in this process; a deploy replaces the process
 * seconds after its migrations anyway.
 */
export function nameStatements(pool: pg.Pool, names = new StatementNames()): StatementNames {
  pool.on('connect', (client) => {
    const query = client.query.bind(client) as Query
    const named: Query = (config, ...rest) => {
      if (!unnamedConfig(config)) return query(config, ...rest)
      const name = names.nameFor(config.text)
      if (!name) return query(config, ...rest)
      const last = rest.length - 1
      const callback = rest[last]
      if (typeof callback === 'function') {
        rest[last] = (err: unknown, result: unknown) => {
          if (planRefused(err)) names.refuse(name)
          return (callback as (e: unknown, r: unknown) => unknown)(err, result)
        }
        return query({ ...config, name }, ...rest)
      }
      const result = query({ ...config, name }, ...rest)
      if (result instanceof Promise) {
        return result.catch((err: unknown) => {
          if (planRefused(err)) names.refuse(name)
          throw err
        })
      }
      return result
    }
    ;(client as unknown as { query: Query }).query = named
  })
  return names
}
