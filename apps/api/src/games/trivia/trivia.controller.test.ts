import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, beforeEach, test } from 'node:test'
import { members, triviaQuestions } from '@heynaija/db'
import { asc, eq, sql } from 'drizzle-orm'
import { PostsService } from '../../posts/posts.service.js'
import { db, giveBirthDates, migrate, pool, reset } from '../../test-db.js'
import { ensureArena } from '../chess/arena-setup.js'
import { RoundEvents } from './round-events.js'
import { TriviaController } from './trivia.controller.js'
import { type RoundInput, TriviaService } from './trivia.service.js'

// The long-poll (GET /v1/games/trivia/rounds/:id) against a real Postgres and a real
// LISTEN connection: a change made while a request reads the round must still wake it.

const env = { WEB_PUBLIC_URL: 'https://heynaija.test' }
const flags = { onForAnyone: async () => true }
const sam = randomUUID() // hosts
const ada = randomUUID() // plays
const asAda = { member: { id: ada } } as never

let events: RoundEvents
let trivia: TriviaService // behind the player's request
let elsewhere: TriviaService // another request, or another API process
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
    { id: ada, handle: 'ada' },
  ])
  await giveBirthDates([sam])
  await ensureArena(db)
  const posts = new PostsService(db)
  trivia = new TriviaService(db, env, flags, posts)
  elsewhere = new TriviaService(db, env, flags, posts)
  controller = new TriviaController(trivia, { isEnabled: async () => true }, { hit: async () => {} } as never, events)
})
after(async () => {
  await events.onModuleDestroy()
  await pool.end()
})

const input = (over: Partial<RoundInput> = {}): RoundInput => ({
  title: 'Quick round',
  startsAt: new Date('2030-11-24T19:00:00Z'),
  secondsPerQuestion: 10,
  autoAdvance: true,
  questions: [
    { kind: 'choice', prompt: 'Which river meets the Niger at Lokoja?', choices: ['Benue', 'Ogun'], correctChoice: 0 },
    { kind: 'choice', prompt: 'Which city is on Lagos Lagoon?', choices: ['Kano', 'Lagos'], correctChoice: 1 },
  ],
  ...over,
})

const questionsOf = (roundId: string) => db.select().from(triviaQuestions).where(eq(triviaQuestions.roundId, roundId)).orderBy(asc(triviaQuestions.position))
const openNow = (id: string) => db.execute(sql`update games.trivia_questions set opens_at = clock_timestamp() - interval '1 second', closes_at = clock_timestamp() + interval '10 seconds' where id = ${id}`)
const closeNow = (id: string) => db.execute(sql`update games.trivia_questions set opens_at = clock_timestamp() - interval '5 seconds', closes_at = clock_timestamp() - interval '1 millisecond' where id = ${id}`)

/** This process's listener, as the test sees it: who is waiting, and the hook its NOTIFYs go through. */
const listener = () => events as unknown as { wake(roundId: string): void; waiters: Map<string, unknown> }

/** Resolves once this process has heard the round's NOTIFY: every request waiting on the round by then has been woken. */
const heard = (roundId: string) =>
  new Promise<void>((resolve) => {
    const l = listener()
    const wake = l.wake.bind(events)
    l.wake = (id) => {
      wake(id)
      if (id !== roundId) return
      delete (l as unknown as Record<string, unknown>).wake
      resolve()
    }
  })

/** Runs `after` once a private method of the service has returned, the first time only. */
const once = <T>(service: TriviaService, method: string, after: (got: T) => Promise<void>) => {
  const inside = service as unknown as Record<string, (...args: unknown[]) => Promise<T>>
  const original = inside[method]!.bind(service)
  const state = { calls: 0 }
  inside[method] = async (...args) => {
    const got = await original(...args)
    if (++state.calls === 1) await after(got)
    return got
  }
  return state
}

/** Time runs out for a question, as the clock alone would do it: no new version of the round. */
const runOut = (id: string) => db.execute(sql`update games.trivia_questions set closes_at = clock_timestamp() - interval '1 millisecond' where id = ${id}`)

test('a question judged elsewhere while the request reads the round wakes it at once, not when the next question opens', async () => {
  const id = await trivia.create(sam, input())
  await trivia.publish(sam, id)
  await trivia.open(sam, id)
  const [q1] = await questionsOf(id)
  await openNow(q1!.id)
  const page = await controller.view(asAda, id, {})
  assert.equal(page.current?.id, q1!.id)
  assert.equal(listener().waiters.size, 0, 'a request that answers at once leaves nothing listening')

  // The page asks what comes after question 1. The request reads Ada's own part of the round
  // at the page's version, and this process holds the round's shared part at that version.
  // Then, before the request starts to wait, time runs out and another request judges
  // question 1, which schedules question 2 for 11 s on. Its NOTIFY reaches this process first.
  const own = once(trivia, 'viewerPart', async () => {
    const told = heard(id)
    await runOut(q1!.id)
    assert.equal(await elsewhere.judgeDue(id), 1)
    await told
  })
  const started = Date.now()
  const got = await controller.view(asAda, id, { after: String(page.version), has: q1!.id })
  const took = Date.now() - started
  assert.ok(own.calls >= 2, 'the judge ran inside the read, and the round was read again after it')
  assert.equal(got.last?.id, q1!.id, 'the answer to question 1')
  assert.ok(got.version > page.version)
  assert.ok(took < 2_000, `answered after ${took} ms; question 2 opens 11 s after question 1 closes`)
  assert.equal(listener().waiters.size, 0)
})

test('a question judged between a player’s own read and the round’s shared read: their own answer is read again, and shows as judged', async () => {
  const id = await trivia.create(sam, input())
  await trivia.publish(sam, id)
  await trivia.open(sam, id)
  const [q1] = await questionsOf(id)
  await openNow(q1!.id)
  await trivia.answer(ada, id, q1!.id, { choice: 0 })
  const page = await controller.view(asAda, id, {})
  assert.equal(page.current?.yourAnswer?.choice, 0)

  // As above, but this process keeps no copy of the round (it is new to it, or its copy is too
  // old), so the shared part is read after the judging: one version newer than Ada's own part.
  const own = once(trivia, 'viewerPart', async () => {
    await runOut(q1!.id)
    assert.equal(await elsewhere.judgeDue(id), 1)
    trivia.forget()
  })
  const got = await controller.view(asAda, id, { after: String(page.version), has: q1!.id })
  assert.equal(own.calls, 2, 'Ada’s own part was read again at the new version')
  assert.equal(got.last?.id, q1!.id)
  assert.deepEqual(
    { correct: got.last?.you?.correct, points: got.last?.you?.points, place: got.last?.you?.place },
    { correct: true, points: 15, place: 1 },
    'first and right, not shown as wrong',
  )
  assert.equal(got.yourStanding?.points, 15)
  assert.equal(got.you.points, 15)
})

test('a question closing on many waiting pages is judged once, and each page gets its own answer and place at once', async () => {
  const players = Array.from({ length: 12 }, (_, i) => ({ id: randomUUID(), handle: `p${String(i).padStart(2, '0')}` }))
  await db.insert(members).values(players)
  const id = await trivia.create(sam, input())
  await trivia.publish(sam, id)
  await trivia.open(sam, id)
  const [q1] = await questionsOf(id)
  await db.execute(sql`update games.trivia_questions set opens_at = clock_timestamp() - interval '1 second', closes_at = clock_timestamp() + interval '2 seconds' where id = ${q1!.id}`)
  const as = (memberId: string) => ({ member: { id: memberId } }) as never
  const pages = await Promise.all(players.map((p) => controller.view(as(p.id), id, {})))
  assert.ok(pages.every((p) => p.current?.prompt))
  // p00 to p07 right, in that order; p08 to p10 wrong; p11 does not answer.
  const ms = new Map<string, number>()
  for (const [i, p] of players.slice(0, 11).entries()) ms.set(p.handle, (await trivia.answer(p.id, id, q1!.id, { choice: i < 8 ? 0 : 1 })).ms)

  let passes = 0
  const inside = trivia as unknown as { judgeAll(roundId?: string): Promise<string[]> }
  const judgeAll = inside.judgeAll.bind(trivia)
  inside.judgeAll = (roundId) => {
    passes++
    return judgeAll(roundId)
  }
  // Every page waits for question 1 to close, and all wake together.
  const got = await Promise.all(players.map((p, i) => controller.view(as(p.id), id, { after: String(pages[i]!.version), has: q1!.id })))
  const [judged] = await questionsOf(id)
  const late = Math.max(...got.map((g) => g.serverTime.getTime())) - judged!.closesAt!.getTime()
  assert.equal(passes, 1, 'one judging for twelve pages')
  assert.ok(late < 1_000, `the last page had the answer ${late} ms after the close`)

  const points = [15, 13, 12, 10, 10, 10, 10, 10, 0, 0, 0]
  const ranks = [1, 2, 3, 4, 4, 4, 4, 4, 9, 9, 9]
  got.forEach((g, i) => {
    const p = players[i]!
    assert.equal(g.last?.id, q1!.id, `${p.handle} sees the answer`)
    if (i === 11) {
      assert.equal(g.last?.you, null)
      assert.equal(g.yourStanding, null)
      return
    }
    assert.deepEqual(g.last?.you, { choice: i < 8 ? 0 : 1, text: null, correct: i < 8, points: points[i], place: i < 8 ? i + 1 : null, ms: ms.get(p.handle) }, p.handle)
    assert.deepEqual({ rank: g.yourStanding?.rank, points: g.yourStanding?.points, you: g.yourStanding?.you }, { rank: ranks[i], points: points[i], you: true }, p.handle)
    assert.deepEqual(
      g.standings.map((s) => [s.handle, s.rank, s.you]),
      players.slice(0, 10).map((x, j) => [x.handle, ranks[j], x.id === p.id]),
    )
  })
  // The Arbiter's update follows on its own; let it land before the next test empties the tables.
  for (let i = 0; i < 50 && !(await questionsOf(id))[0]!.revealPostId; i++) await new Promise((done) => setTimeout(done, 100))
})

test('a question the host opens just after the request read the round wakes it at once, not after the whole long-poll', async () => {
  const id = await trivia.create(sam, input({ autoAdvance: false }))
  await trivia.publish(sam, id)
  await trivia.open(sam, id)
  const [q1, q2] = await questionsOf(id)
  await closeNow(q1!.id)
  const page = await controller.view(asAda, id, {})
  assert.equal(page.last?.id, q1!.id)
  assert.equal(page.current, null, 'nothing on the clock, so the request would wait the full LONG_POLL_MS')

  // The request reads the round as the page has it. Before it starts to wait, the host
  // opens question 2 and this process hears of it. (A read in one snapshot would not
  // help here: what it read was true when it read it.)
  let armed = true
  const view = trivia.view.bind(trivia)
  trivia.view = async (viewer, roundId) => {
    const seen = await view(viewer, roundId)
    if (armed) {
      armed = false
      const told = heard(id)
      await elsewhere.open(sam, id)
      await told
    }
    return seen
  }
  const started = Date.now()
  const got = await controller.view(asAda, id, { after: String(page.version), has: '' })
  const took = Date.now() - started
  assert.equal(got.current?.id, q2!.id, 'question 2, counting down')
  assert.ok(took < 2_000, `answered after ${took} ms`)
  assert.equal(listener().waiters.size, 0)
})
