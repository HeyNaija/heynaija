import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, beforeEach, describe, test } from 'node:test'
import { blocks, members, mutes } from '@heynaija/db'
import { eq } from 'drizzle-orm'
import { Redis } from 'ioredis'
import { testRedisUrl } from '../../jobs/testing.js'
import { PostsService } from '../../posts/posts.service.js'
import { db, giveBirthDates, migrate, pool, reset } from '../../test-db.js'
import { ensureArena } from '../chess/arena-setup.js'
import { BEAT_MAX_MS, BEAT_MIN_MS, beatEvery, LOBBY_SHOWN, LOBBY_TTL_MS, type LobbyStore, MemoryLobbyStore, RedisLobbyStore, TriviaLobby } from './lobby.js'
import { RoundEvents } from './round-events.js'
import { TriviaController } from './trivia.controller.js'
import { type RoundInput, type RoundView, TriviaService } from './trivia.service.js'

// A round's waiting room (lobby.ts): who is on the round's page before its first question.

test('updates come at most every 3 s, and less often with many waiting', () => {
  assert.equal(beatEvery(1), BEAT_MIN_MS)
  assert.equal(beatEvery(600), 3_000)
  assert.equal(beatEvery(1_000), 5_000)
  assert.equal(beatEvery(2_000), BEAT_MAX_MS)
  assert.equal(beatEvery(50_000), BEAT_MAX_MS)
})

// --- The store: the same rules in memory and in Redis ------------------------------------

const redisUrl = testRedisUrl()
const stores: [string, () => LobbyStore, string | false][] = [
  ['memory', () => new MemoryLobbyStore(), false],
  ['Redis', () => new RedisLobbyStore(redisUrl!), redisUrl ? false : 'needs REDIS_URL'],
]

for (const [name, make, skip] of stores) {
  describe(`the waiting room kept in ${name}`, { skip }, () => {
    let store: LobbyStore
    const opened: RedisLobbyStore[] = []
    beforeEach(async () => {
      store = make()
      if (store instanceof RedisLobbyStore) {
        opened.push(store)
        await store.ready()
      }
    })
    after(async () => {
      for (const s of opened) s.onModuleDestroy()
      if (redisUrl && name === 'Redis') {
        const redis = new Redis(redisUrl)
        const keys = await redis.keys('trivia:lobby:*')
        if (keys.length) await redis.del(...keys)
        redis.disconnect()
      }
    })

    test('a member arrives once, however often their page asks; newest arrivals first', async () => {
      const round = randomUUID()
      const t = Date.now()
      assert.deepEqual(await store.here(round, 'ada', t), { arrived: true, swept: 0, stamp: 0, total: 1 })
      assert.equal((await store.here(round, 'ada', t + 1_000)).arrived, false)
      assert.equal((await store.here(round, 'bayo', t + 2_000)).arrived, true)
      assert.equal((await store.here(round, 'chidi', t + 3_000)).total, 3)
      // Ada asking again does not move her up: her arrival is her first ask.
      await store.here(round, 'ada', t + 4_000)
      assert.deepEqual((await store.read(round, t + 4_000, 10)).ids, ['chidi', 'bayo', 'ada'])
      assert.deepEqual((await store.read(round, t + 4_000, 2)).ids, ['chidi', 'bayo'])
    })

    test('a member whose page has not asked for LOBBY_TTL_MS is swept out, by whoever looks next', async () => {
      const round = randomUUID()
      const t = Date.now()
      await store.here(round, 'ada', t)
      await store.here(round, 'bayo', t)
      await store.here(round, 'ada', t + 20_000)
      assert.deepEqual(await store.peek(round, t + LOBBY_TTL_MS), { swept: 0, stamp: 0, total: 2 })
      assert.deepEqual(await store.peek(round, t + LOBBY_TTL_MS + 1), { swept: 1, stamp: 0, total: 1 })
      const read = await store.read(round, t + LOBBY_TTL_MS + 1, 10)
      assert.deepEqual([read.swept, read.ids], [0, ['ada']])
      // Back after being swept out: a new arrival.
      assert.equal((await store.here(round, 'bayo', t + 50_000)).arrived, true)
    })

    test('leaving takes the member out at once', async () => {
      const round = randomUUID()
      await store.here(round, 'ada', Date.now())
      assert.equal(await store.leave(round, 'ada'), true)
      assert.equal(await store.leave(round, 'ada'), false)
      assert.equal(await store.leave(randomUUID(), 'ada'), false)
      assert.equal((await store.peek(round, Date.now())).total, 0)
    })

    test('one update at a time: a change inside the wait is due once, and the next update moves the stamp on', async () => {
      const round = randomUUID()
      assert.deepEqual(await store.beat(round, 300), { stamp: 1 })
      const second = await store.beat(round, 300)
      assert.ok('waitMs' in second && second.waitMs > 0 && second.waitMs <= 300, JSON.stringify(second))
      assert.equal(await store.takeDue(round), true)
      assert.equal(await store.takeDue(round), false)
      await new Promise((done) => setTimeout(done, 320))
      assert.deepEqual(await store.beat(round, 300), { stamp: 2 })
      assert.equal(await store.takeDue(round), false, 'an update clears what was due')
      assert.equal((await store.peek(round, Date.now())).stamp, 2)
    })
  })
}

// --- The waiting room on the round's long-poll -------------------------------------------

const env = { WEB_PUBLIC_URL: 'https://heynaija.test' }
const flags = { onForAnyone: async () => true }
const sam = randomUUID() // hosts
const ada = randomUUID()
const bayo = randomUUID()
const chidi = randomUUID()
const dele = randomUUID()
const as = (id: string) => ({ member: { id } }) as never

let events: RoundEvents
let store: MemoryLobbyStore
/** Moves this test's clock on, for the store and both processes' waiting rooms. */
let shift = 0
const clock = () => Date.now() + shift
let trivia: TriviaService
let elsewhere: TriviaService // another API process, sharing the store as they share Redis
let controller: TriviaController

before(async () => {
  await migrate()
  events = new RoundEvents(db)
  await events.onApplicationBootstrap()
})
beforeEach(async () => {
  await reset()
  await db.insert(members).values([
    { id: sam, handle: 'sam', role: 'moderator' },
    { id: ada, handle: 'ada', displayName: 'Ada' },
    { id: bayo, handle: 'bayo', displayName: 'Bayo' },
    { id: chidi, handle: 'chidi', displayName: 'Chidi' },
    { id: dele, handle: 'dele' },
  ])
  await giveBirthDates([sam])
  await ensureArena(db)
  shift = 0
  store = new MemoryLobbyStore(clock)
  const posts = new PostsService(db)
  trivia = new TriviaService(db, env, flags, posts, new TriviaLobby(db, store, clock))
  elsewhere = new TriviaService(db, env, flags, posts, new TriviaLobby(db, store, clock))
  controller = new TriviaController(trivia, { isEnabled: async () => true }, { hit: async () => {} } as never, events)
})
after(async () => {
  await events.onModuleDestroy()
  await pool.end()
})

const input = (over: Partial<RoundInput> = {}): RoundInput => ({
  title: 'Waiting round',
  startsAt: new Date('2030-11-24T19:00:00Z'),
  secondsPerQuestion: 10,
  autoAdvance: false,
  questions: [{ kind: 'choice', prompt: 'Which river meets the Niger at Lokoja?', choices: ['Benue', 'Ogun'], correctChoice: 0 }],
  ...over,
})

const scheduled = async () => {
  const id = await trivia.create(sam, input())
  await trivia.publish(sam, id)
  return id
}

/** The page's next ask, as it sends it: the version and the waiting room it shows. */
const next = (viewer: string, id: string, page: RoundView) => controller.view(as(viewer), id, { after: String(page.version), lobby: String(page.lobby?.stamp ?? 0) })

/** The ask's answer, or 'waiting' if none came within `ms`. */
const within = <T>(ask: Promise<T>, ms: number) => Promise.race([ask, new Promise<'waiting'>((done) => setTimeout(() => done('waiting'), ms))])

/** The answer to an ask that had to come. */
const answered = (got: RoundView | 'waiting'): RoundView => {
  assert.notEqual(got, 'waiting', 'no answer came')
  return got as RoundView
}

/** Lets this process hear the updates already sent (NOTIFY arrives a moment after its commit), so they wake nothing later. */
const settle = () => new Promise((done) => setTimeout(done, 150))

/** Past the wait between updates that the last one began. */
const pastTheWait = () => {
  shift += BEAT_MIN_MS + 1
}

const handles = (view: RoundView | 'waiting') => (view === 'waiting' ? view : view.lobby?.people.map((p) => (p.you ? `${p.handle} (you)` : p.handle)))

test('a player sees themselves at once, and the players already waiting, newest first', async () => {
  const id = await scheduled()
  await controller.view(as(chidi), id, {})
  shift += 1_000
  await controller.view(as(bayo), id, {})
  shift += 1_000
  const page = await controller.view(as(ada), id, {})
  assert.deepEqual(handles(page), ['ada (you)', 'bayo', 'chidi'])
  assert.equal(page.lobby?.waiting, 3)
  assert.deepEqual(page.lobby?.people[0], { handle: 'ada', displayName: 'Ada', avatar: null, you: true })
})

test('someone arriving wakes the pages waiting, with them in it', async () => {
  const id = await scheduled()
  const page = await controller.view(as(ada), id, {})
  assert.deepEqual(handles(page), ['ada (you)'])
  await settle()
  const asked = next(ada, id, page)
  pastTheWait()
  const started = Date.now()
  // Bayo opens the round's page, served by another process.
  await elsewhere.view(bayo, id, true)
  const got = answered(await within(asked, 3_000))
  assert.deepEqual(handles(got), ['ada (you)', 'bayo'])
  assert.ok(Date.now() - started < 1_000, `answered after ${Date.now() - started} ms`)
  assert.equal(got.lobby?.waiting, 2)
  assert.ok(got.lobby!.stamp > page.lobby!.stamp)
  assert.equal(got.version, page.version, 'the round itself has not changed')
})

test('arrivals close together go out as one update, when the wait since the last one is up', async () => {
  const id = await scheduled()
  const page = await controller.view(as(ada), id, {})
  await settle()
  // Ada's own arrival began an update a moment ago; 150 ms of its wait are left.
  shift += BEAT_MIN_MS - 150 - 150
  const asked = next(ada, id, page)
  await elsewhere.view(bayo, id, true)
  shift += 1 // two arrivals in the same millisecond have no order
  await elsewhere.view(chidi, id, true)
  assert.equal(await within(asked, 60), 'waiting', 'not before the wait is up')
  const got = answered(await within(asked, 2_000))
  assert.deepEqual(handles(got), ['ada (you)', 'chidi', 'bayo'])
  assert.equal(got.lobby!.stamp, page.lobby!.stamp + 1, 'one update for both')
})

test('a page that already shows the newest waiting room waits; one showing an older one is answered at once', async () => {
  const id = await scheduled()
  const page = await controller.view(as(ada), id, {})
  await settle()
  assert.equal(await within(next(ada, id, page), 300), 'waiting')
  const older = await within(controller.view(as(ada), id, { after: String(page.version), lobby: String(page.lobby!.stamp - 1) }), 300)
  assert.deepEqual(handles(older), ['ada (you)'])
})

test('leaving wakes the pages waiting, without the one who left', async () => {
  const id = await scheduled()
  await controller.view(as(bayo), id, {})
  const page = await controller.view(as(ada), id, {})
  assert.deepEqual(handles(page), ['ada (you)', 'bayo'])
  await settle()
  pastTheWait()
  const asked = next(ada, id, page)
  await controller.leave(as(bayo), id)
  const got = answered(await within(asked, 2_000))
  assert.deepEqual(handles(got), ['ada (you)'])
  assert.equal(got.lobby?.waiting, 1)
})

test('a player whose page stops asking is gone after LOBBY_TTL_MS', async () => {
  const id = await scheduled()
  await controller.view(as(bayo), id, {})
  shift += LOBBY_TTL_MS / 2
  const page = await controller.view(as(ada), id, {})
  assert.deepEqual(handles(page), ['ada (you)', 'bayo'])
  shift += LOBBY_TTL_MS / 2 + 1
  // Ada's page asks again, as it does every 25 seconds at most: Bayo has not asked since.
  const got = await controller.view(as(ada), id, { after: String(page.version), lobby: String(page.lobby!.stamp) })
  assert.deepEqual(handles(got), ['ada (you)'])
})

test('members the viewer blocked, who blocked them, or whom they muted are left out, and not counted', async () => {
  await db.insert(blocks).values({ blockerId: ada, blockedId: chidi })
  await db.insert(mutes).values({ muterId: ada, mutedId: dele })
  const id = await scheduled()
  for (const who of [bayo, chidi, dele]) {
    await controller.view(as(who), id, {})
    pastTheWait()
  }
  const adas = await controller.view(as(ada), id, {})
  assert.deepEqual(handles(adas), ['ada (you)', 'bayo'])
  assert.equal(adas.lobby?.waiting, 2)
  // Chidi, blocked by Ada, does not see her either; Dele, muted by her, does.
  pastTheWait()
  const chidis = await controller.view(as(chidi), id, {})
  assert.deepEqual(handles(chidis), ['chidi (you)', 'dele', 'bayo'])
  const deles = await controller.view(as(dele), id, {})
  assert.deepEqual(handles(deles), ['dele (you)', 'ada', 'chidi', 'bayo'])
})

test('suspended and deleted accounts are left out', async () => {
  const id = await scheduled()
  await controller.view(as(bayo), id, {})
  await controller.view(as(chidi), id, {})
  await db.update(members).set({ active: false }).where(eq(members.id, bayo))
  await db.update(members).set({ deletedAt: new Date() }).where(eq(members.id, chidi))
  pastTheWait()
  const page = await controller.view(as(ada), id, {})
  assert.deepEqual(handles(page), ['ada (you)'])
  assert.equal(page.lobby?.waiting, 1)
})

test('hosts never wait to play: the host sees who is waiting, and is not in it', async () => {
  const id = await scheduled()
  await controller.view(as(bayo), id, {})
  const host = await controller.view(as(sam), id, {})
  assert.equal(host.you.canAnswer, false)
  assert.deepEqual(handles(host), ['bayo'])
  assert.equal(host.lobby?.waiting, 1)
  pastTheWait()
  const bayos = await controller.view(as(bayo), id, {})
  assert.deepEqual(handles(bayos), ['bayo (you)'])
})

test(`at most ${LOBBY_SHOWN} faces, the viewer's own first; the count has everyone`, async () => {
  const players = Array.from({ length: 15 }, (_, i) => ({ id: randomUUID(), handle: `p${String(i).padStart(2, '0')}` }))
  await db.insert(members).values(players)
  const id = await scheduled()
  for (const p of players) {
    shift += 10
    await controller.view(as(p.id), id, {})
  }
  pastTheWait()
  const page = await controller.view(as(ada), id, {})
  assert.equal(page.lobby?.waiting, 16)
  assert.equal(page.lobby?.people.length, LOBBY_SHOWN)
  assert.deepEqual(handles(page), ['ada (you)', ...players.slice(-(LOBBY_SHOWN - 1)).reverse().map((p) => p.handle)])
})

test('once the first question opens there is no waiting room, and leaving it wakes nobody', async () => {
  const id = await scheduled()
  await controller.view(as(bayo), id, {})
  await trivia.open(sam, id)
  const page = await controller.view(as(ada), id, {})
  assert.equal(page.status, 'live')
  assert.equal(page.lobby, null)
  await settle()
  // A page counting down to the first question waits for it to open, not for anyone leaving.
  pastTheWait()
  const asked = controller.view(as(ada), id, { after: String(page.version), has: '', lobby: '0' })
  await controller.leave(as(bayo), id)
  const got = answered(await within(asked, 5_000))
  assert.ok(got.current?.prompt, 'answered when the question opened, 3 s after the host opened it')
})

test('with Redis away, the round shows no waiting room and still works', async () => {
  const broken: LobbyStore = new Proxy(new MemoryLobbyStore(), {
    get: () => async () => {
      throw new Error('connection refused')
    },
  })
  const alone = new TriviaService(db, env, flags, new PostsService(db), new TriviaLobby(db, broken))
  const id = await scheduled()
  const page = await alone.view(ada, id, true)
  assert.equal(page?.status, 'scheduled')
  assert.equal(page?.lobby, null)
  await alone.leave(ada, id)
})
