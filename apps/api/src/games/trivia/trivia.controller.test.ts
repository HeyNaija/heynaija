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

test('a question judged elsewhere while the request reads the round wakes it at once, not when the next question opens', async () => {
  const id = await trivia.create(sam, input())
  await trivia.publish(sam, id)
  await trivia.open(sam, id)
  const [q1] = await questionsOf(id)
  await openNow(q1!.id)
  const page = await controller.view(asAda, id, {})
  assert.equal(page.current?.id, q1!.id)
  assert.equal(listener().waiters.size, 0, 'a request that answers at once leaves nothing listening')

  // The page asks what comes after question 1. The request's own judging finds nothing
  // due. Then, between its read of the round and its read of the questions, time runs
  // out and another request judges question 1, which schedules question 2 for 11 s on.
  // Its NOTIFY reaches this process before the request has started to wait.
  let armed = true
  const dbNow = trivia.dbNow.bind(trivia)
  trivia.dbNow = async (q) => {
    if (armed && !q) {
      armed = false
      const told = heard(id)
      await closeNow(q1!.id)
      assert.equal(await elsewhere.judgeDue(id), 1)
      await told
    }
    return dbNow(q)
  }
  const started = Date.now()
  const got = await controller.view(asAda, id, { after: String(page.version), has: q1!.id })
  const took = Date.now() - started
  assert.equal(armed, false, 'the judge ran inside the read')
  assert.equal(got.last?.id, q1!.id, 'the answer to question 1')
  assert.ok(got.version > page.version)
  assert.ok(took < 2_000, `answered after ${took} ms; question 2 opens 11 s after question 1 closes`)
  assert.equal(listener().waiters.size, 0)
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
