import type { Db } from '@heynaija/db'
import { Logger, type OnModuleDestroy } from '@nestjs/common'
import { sql } from 'drizzle-orm'
import { Redis } from 'ioredis'
import { avatarPath } from '../../media/media.service.js'
import type { Person } from './trivia.service.js'

// A round's waiting room (docs/adr/0028, 11 December 2026): who is on the round's page,
// able to play, before its first question. Every open page asks the API about the round
// at least every 25 seconds (the long-poll), and each ask says the member is here. Kept
// in Redis for under a minute, never in the database. Pages hear of a change through the
// round's long-poll, bundled: at most one update a round every few seconds.

/** A member leaves the waiting room this long after their page last asked about the round. */
export const LOBBY_TTL_MS = 40_000
/** The most faces a waiting room shows, the viewer's own included. */
export const LOBBY_SHOWN = 12
/** The newest arrivals each process reads: enough for the faces after anyone a viewer leaves out, and an exact count up to here. */
export const LOBBY_READ = 1000
/** Pages hear of the waiting room's changes at most this often a round… */
export const BEAT_MIN_MS = 3_000
/** …and in a round with many waiting, less often, up to this: every update wakes every page. */
export const BEAT_MAX_MS = 10_000
/** How much each member waiting adds to the time between updates: 600 waiting give 3 s, 2,000 give 10 s. */
export const BEAT_PER_WAITING_MS = 5
/** The longest a process reuses its copy of a waiting room at one stamp. */
const KEPT_MAX_MS = 30_000
/** …and for someone arriving, who sees who is here now, not as of the last update. */
const ARRIVAL_MAX_MS = 1_000
/** How long a round's stamp is kept after it last moved: longer than any page stays open before a round. */
const STAMP_KEEP_MS = 12 * 60 * 60_000

/** The time between a round's updates, for this many waiting. */
export const beatEvery = (waiting: number) => Math.min(BEAT_MAX_MS, Math.max(BEAT_MIN_MS, waiting * BEAT_PER_WAITING_MS))

/** The waiting room as a page shows it. */
export type Lobby = {
  /** Moves on with each update; the page sends it back (`lobby`) so a newer one answers at once. */
  stamp: number
  /** Everyone waiting whom the viewer may see, the viewer included when they play. */
  waiting: number
  /** The first LOBBY_SHOWN of them: the viewer first, then the newest arrivals. */
  people: (Person & { you: boolean })[]
}

/** What the store says each time a round's waiting room is looked at. Members not seen for LOBBY_TTL_MS are swept out first. */
export type LobbyPeek = { stamp: number; total: number; swept: number }

/** Where a round's waiting room is kept: Redis, shared by every API process; in memory for tests. */
export interface LobbyStore {
  /** The member is here now. `arrived`: they were not before (their arrival time is their first ask). */
  here(roundId: string, memberId: string, now: number): Promise<LobbyPeek & { arrived: boolean }>
  /** Sweeps, and reads the stamp and how many are waiting. */
  peek(roundId: string, now: number): Promise<LobbyPeek>
  /** Takes the member out. Whether they were in. */
  leave(roundId: string, memberId: string): Promise<boolean>
  /** The newest `max` arrivals, newest first, how many there are in all, and the stamp they belong to. */
  read(roundId: string, now: number, max: number): Promise<LobbyPeek & { ids: string[] }>
  /**
   * Claims the round's next update: if none was made in the last `everyMs`, moves the stamp on and
   * says so. Otherwise marks a change as due and says how long until the next update may be made.
   */
  beat(roundId: string, everyMs: number): Promise<{ stamp: number } | { waitMs: number }>
  /** Takes a change marked due, once: whether there was one. */
  takeDue(roundId: string): Promise<boolean>
}

const key = (roundId: string, part: string) => `trivia:lobby:{${roundId}}:${part}`

// One script for here, peek and read: sweep out whoever has not asked since the cutoff, then do the rest.
// KEYS: joined (member → first ask), seen (member → last ask), stamp. ARGV: mode, member, now, cutoff, keepMs, max.
const LOOK = `
local arrived = 0
if ARGV[1] == 'here' then
  arrived = redis.call('ZADD', KEYS[1], 'NX', ARGV[3], ARGV[2])
  redis.call('ZADD', KEYS[2], ARGV[3], ARGV[2])
end
local gone = redis.call('ZRANGEBYSCORE', KEYS[2], '-inf', '(' .. ARGV[4])
for _, id in ipairs(gone) do
  redis.call('ZREM', KEYS[2], id)
  redis.call('ZREM', KEYS[1], id)
end
if ARGV[1] == 'here' then
  redis.call('PEXPIRE', KEYS[1], ARGV[5])
  redis.call('PEXPIRE', KEYS[2], ARGV[5])
end
local result = { arrived, #gone, tonumber(redis.call('GET', KEYS[3]) or '0'), redis.call('ZCARD', KEYS[1]) }
if ARGV[1] == 'read' then
  for _, id in ipairs(redis.call('ZREVRANGE', KEYS[1], 0, tonumber(ARGV[6]) - 1)) do table.insert(result, id) end
end
return result
`

// KEYS: beat, stamp, due. ARGV: everyMs, stampKeepMs.
const BEAT = `
if redis.call('SET', KEYS[1], '1', 'PX', ARGV[1], 'NX') then
  redis.call('DEL', KEYS[3])
  local stamp = redis.call('INCR', KEYS[2])
  redis.call('PEXPIRE', KEYS[2], ARGV[2])
  return stamp
end
redis.call('SET', KEYS[3], '1', 'PX', tonumber(ARGV[1]) * 4)
return -math.max(redis.call('PTTL', KEYS[1]), 0)
`

// KEYS: due.
const TAKE_DUE = `
local due = redis.call('GET', KEYS[1])
redis.call('DEL', KEYS[1])
return due and 1 or 0
`

/** The waiting rooms in Redis, which every API process shares (docs/adr/0039). */
export class RedisLobbyStore implements LobbyStore, OnModuleDestroy {
  private readonly logger = new Logger('TriviaLobby')
  private readonly redis: Redis

  constructor(redisUrl: string) {
    this.redis = new Redis(redisUrl, { enableOfflineQueue: false, maxRetriesPerRequest: 1 })
    this.redis.on('error', (err: Error) => this.logger.warn(`waiting rooms unavailable: ${err.message}`))
  }

  onModuleDestroy() {
    this.redis.disconnect()
  }

  /** Connected: commands are refused until then (no queue, so a page never waits on Redis). For tests. */
  ready(): Promise<void> {
    return this.redis.status === 'ready' ? Promise.resolve() : new Promise((done) => this.redis.once('ready', () => done()))
  }

  private async look(mode: 'here' | 'peek' | 'read', roundId: string, memberId: string, now: number, max = 0) {
    const keys = [key(roundId, 'joined'), key(roundId, 'seen'), key(roundId, 'stamp')]
    const got = (await this.redis.eval(LOOK, keys.length, ...keys, mode, memberId, now, now - LOBBY_TTL_MS, LOBBY_TTL_MS, max)) as (number | string)[]
    const [arrived, swept, stamp, total, ...ids] = got
    return { arrived: Number(arrived) === 1, swept: Number(swept), stamp: Number(stamp), total: Number(total), ids: ids.map(String) }
  }

  async here(roundId: string, memberId: string, now: number) {
    const { arrived, swept, stamp, total } = await this.look('here', roundId, memberId, now)
    return { arrived, swept, stamp, total }
  }

  async peek(roundId: string, now: number) {
    const { swept, stamp, total } = await this.look('peek', roundId, '', now)
    return { swept, stamp, total }
  }

  async read(roundId: string, now: number, max: number) {
    const { swept, stamp, total, ids } = await this.look('read', roundId, '', now, max)
    return { swept, stamp, total, ids }
  }

  async leave(roundId: string, memberId: string) {
    const [joined] = (await this.redis.multi().zrem(key(roundId, 'joined'), memberId).zrem(key(roundId, 'seen'), memberId).exec()) ?? []
    return Number(joined?.[1] ?? 0) > 0
  }

  async beat(roundId: string, everyMs: number) {
    const keys = [key(roundId, 'beat'), key(roundId, 'stamp'), key(roundId, 'due')]
    const got = Number(await this.redis.eval(BEAT, keys.length, ...keys, everyMs, STAMP_KEEP_MS))
    return got > 0 ? { stamp: got } : { waitMs: -got }
  }

  async takeDue(roundId: string) {
    return Number(await this.redis.eval(TAKE_DUE, 1, key(roundId, 'due'))) === 1
  }
}

/** The same in this process's memory: for tests, and the rules the Redis scripts follow. */
export class MemoryLobbyStore implements LobbyStore {
  private readonly rooms = new Map<string, { joined: Map<string, number>; seen: Map<string, number>; stamp: number; beatUntil: number; due: boolean }>()

  constructor(private readonly clock: () => number = Date.now) {}

  private room(roundId: string) {
    let room = this.rooms.get(roundId)
    if (!room) {
      room = { joined: new Map(), seen: new Map(), stamp: 0, beatUntil: 0, due: false }
      this.rooms.set(roundId, room)
    }
    return room
  }

  private sweep(roundId: string, now: number): number {
    const room = this.room(roundId)
    let swept = 0
    for (const [id, at] of room.seen) {
      if (at >= now - LOBBY_TTL_MS) continue
      room.seen.delete(id)
      room.joined.delete(id)
      swept++
    }
    return swept
  }

  async here(roundId: string, memberId: string, now: number) {
    const room = this.room(roundId)
    const arrived = !room.joined.has(memberId)
    if (arrived) room.joined.set(memberId, now)
    room.seen.set(memberId, now)
    const swept = this.sweep(roundId, now)
    return { arrived, swept, stamp: room.stamp, total: room.joined.size }
  }

  async peek(roundId: string, now: number) {
    const swept = this.sweep(roundId, now)
    const room = this.room(roundId)
    return { swept, stamp: room.stamp, total: room.joined.size }
  }

  async read(roundId: string, now: number, max: number) {
    const peek = await this.peek(roundId, now)
    // Newest first; arrivals at the same moment by id, newest first too, as Redis orders them.
    const ids = [...this.room(roundId).joined]
      .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? 1 : -1))
      .slice(0, max)
      .map(([id]) => id)
    return { ...peek, ids }
  }

  async leave(roundId: string, memberId: string) {
    const room = this.room(roundId)
    room.seen.delete(memberId)
    return room.joined.delete(memberId)
  }

  async beat(roundId: string, everyMs: number) {
    const room = this.room(roundId)
    const now = this.clock()
    if (now >= room.beatUntil) {
      room.beatUntil = now + everyMs
      room.due = false
      return { stamp: ++room.stamp }
    }
    room.due = true
    return { waitMs: room.beatUntil - now }
  }

  async takeDue(roundId: string) {
    const room = this.room(roundId)
    const due = room.due
    room.due = false
    return due
  }
}

/** What a viewer's own part of the round says about them, for their waiting room. */
export type LobbyViewer = {
  id: string
  /** Whether they play: then they are in the waiting room, and shown first. */
  plays: boolean
  /** Their own name and picture, shown first. */
  self: Person | null
  /** Members they blocked, or who blocked them. */
  blocks: Set<string>
  /** Members they muted. */
  mutes: Set<string>
}

/** One process's copy of a round's waiting room, at one stamp. */
type Kept = { stamp: number; total: number; ids: string[]; people: Map<string, Person>; at: number }

/**
 * A round's waiting room for each viewer: who is here (LobbyStore), their names and
 * pictures (read once per update and kept), and the updates sent to every page.
 * Redis being away is never a failure: the page shows no waiting room.
 */
export class TriviaLobby implements OnModuleDestroy {
  private readonly logger = new Logger('TriviaLobby')
  private readonly kept = new Map<string, Kept>()
  private readonly loading = new Map<string, Promise<Kept>>()
  /** Per round, this process's timer for a change due after the current update's wait. */
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private warnedAt = 0

  constructor(
    private readonly db: Db,
    private readonly store: LobbyStore,
    private readonly clock: () => number = Date.now,
  ) {}

  onModuleDestroy() {
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.timers.clear()
  }

  private warn(what: string, err: unknown) {
    // Once a minute at most: Redis being away would otherwise log on every page's ask.
    if (this.clock() - this.warnedAt < 60_000) return
    this.warnedAt = this.clock()
    this.logger.warn(`${what}: ${(err as Error).message}`)
  }

  /**
   * The waiting room as `viewer` sees it, for a round before its first question. With `here`,
   * this ask also says the viewer is here (once per long-poll, when they play). Null if Redis is away.
   */
  async of(roundId: string, viewer: LobbyViewer, here: boolean): Promise<Lobby | null> {
    try {
      const now = this.clock()
      const peek = here && viewer.plays ? await this.store.here(roundId, viewer.id, now) : await this.store.peek(roundId, now)
      const arrived = 'arrived' in peek && peek.arrived
      let stamp = peek.stamp
      if (arrived || peek.swept > 0) {
        // Waited for, so an arriving player's first reply already has the update their arrival makes.
        stamp = Math.max(stamp, (await this.changed(roundId, peek.total)) ?? 0)
      }
      // Someone arriving sees who is here now, not as of the last update; at most one read a second for all of them.
      const kept = await this.keptAt(roundId, stamp, arrived ? ARRIVAL_MAX_MS : KEPT_MAX_MS)
      return this.shown(kept, viewer)
    } catch (err) {
      this.warn('reading a waiting room', err)
      return null
    }
  }

  /** The member closed the round's page or screen. */
  async leave(roundId: string, memberId: string): Promise<void> {
    try {
      if (!(await this.store.leave(roundId, memberId))) return
      const { total } = await this.store.peek(roundId, this.clock())
      await this.changed(roundId, total)
    } catch (err) {
      this.warn('leaving a waiting room', err)
    }
  }

  /**
   * The waiting room changed: wake every page waiting on the round, unless an update went out
   * less than `beatEvery` ago. Then the change goes out when that time is up, from whichever
   * process takes it first. The new stamp, if this was the update.
   */
  private async changed(roundId: string, waiting: number): Promise<number | null> {
    const got = await this.store.beat(roundId, beatEvery(waiting))
    if ('stamp' in got) {
      // Only before the first question: after it, the long-polls wait for questions, not faces.
      await this.db.execute(sql`select pg_notify('trivia_round', r.id::text) from games.trivia_rounds r where r.id = ${roundId} and r.status = 'scheduled'`)
      return got.stamp
    }
    if (this.timers.has(roundId)) return null
    const timer = setTimeout(() => {
      this.timers.delete(roundId)
      void (async () => {
        try {
          if (!(await this.store.takeDue(roundId))) return
          const { total } = await this.store.peek(roundId, this.clock())
          await this.changed(roundId, total)
        } catch (err) {
          this.warn('updating a waiting room', err)
        }
      })()
    }, got.waitMs + 20)
    timer.unref?.()
    this.timers.set(roundId, timer)
    return null
  }

  /**
   * This process's copy of the round's waiting room at `stamp` or newer, read under `maxAgeMs` ago:
   * one read per update, shared by every ask meanwhile.
   */
  private async keptAt(roundId: string, stamp: number, maxAgeMs: number): Promise<Kept> {
    const kept = this.kept.get(roundId)
    // Every change moves the stamp on; the age bounds an update lost on the way (Redis or a process failing).
    if (kept && kept.stamp >= stamp && this.clock() - kept.at < maxAgeMs) return kept
    const under = this.loading.get(roundId)
    if (under) {
      const fresh = await under
      if (fresh.stamp >= stamp) return fresh
      // That read began before this stamp was given out: one more, begun after it.
    }
    let loading = this.loading.get(roundId)
    if (!loading) {
      loading = this.load(roundId)
        .then((fresh) => {
          this.kept.set(roundId, fresh)
          // Rounds nobody has looked at for a minute are let go.
          for (const [id, old] of this.kept) if (fresh.at - old.at > 60_000) this.kept.delete(id)
          return fresh
        })
        .finally(() => this.loading.delete(roundId))
      this.loading.set(roundId, loading)
    }
    return loading
  }

  private async load(roundId: string): Promise<Kept> {
    const at = this.clock()
    const { stamp, total, ids } = await this.store.read(roundId, at, LOBBY_READ)
    const people = new Map<string, Person>()
    if (ids.length) {
      // Suspended, deactivated and deleted accounts are left out, as on the leaderboards.
      const { rows } = await this.db.execute<{ id: string; handle: string; display_name: string | null; avatar_media_id: string | null }>(sql`
        select id, handle, display_name, avatar_media_id from members
        where id = any(${sql.param(ids)}::uuid[]) and active and deleted_at is null`)
      for (const r of rows) people.set(r.id, { handle: r.handle, displayName: r.display_name, avatar: avatarPath(r.avatar_media_id) })
    }
    return { stamp, total, ids, people, at }
  }

  /** The waiting room for one viewer: without members blocked either way or muted, as on the leaderboards; the viewer first. */
  private shown(kept: Kept, viewer: LobbyViewer): Lobby {
    const others = kept.ids.filter((id) => id !== viewer.id && kept.people.has(id) && !viewer.blocks.has(id) && !viewer.mutes.has(id))
    // Beyond the newest LOBBY_READ, members are counted as they are, unread.
    const beyond = Math.max(0, kept.total - kept.ids.length)
    const you = viewer.plays && viewer.self ? [{ ...viewer.self, you: true }] : []
    const people = [...you, ...others.slice(0, LOBBY_SHOWN - you.length).map((id) => ({ ...kept.people.get(id)!, you: false }))]
    return { stamp: kept.stamp, waiting: you.length + others.length + beyond, people }
  }
}

export const TRIVIA_LOBBY = Symbol('TRIVIA_LOBBY')
export const LOBBY_STORE = Symbol('LOBBY_STORE')
