import assert from 'node:assert/strict'
import { type ChildProcess, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer, type Server } from 'node:http'
import { type AddressInfo, createServer as createNetServer } from 'node:net'
import { fileURLToPath } from 'node:url'
import { after, before, beforeEach, test } from 'node:test'
import { chessGames, featureFlagMembers, featureFlags, members, triviaQuestions } from '@heynaija/db'
import { asc, eq, inArray, sql } from 'drizzle-orm'
import { ensureArena } from './games/chess/arena-setup.js'
import { ChessGamesService } from './games/chess/chess-games.service.js'
import { FakeLichess } from './games/chess/testing.js'
import { TriviaService } from './games/trivia/trivia.service.js'
import { TokenBox } from './games/core/token-box.js'
import { jobLockKey } from './jobs/job-lock.js'
import { sleep, testRedisUrl, until } from './jobs/testing.js'
import { PostsService } from './posts/posts.service.js'
import { db, giveBirthDates, migrate, pool, reset } from './test-db.js'

// The API as Docker runs it (dist/workers.js), in processes of its own, against the
// tests' Postgres and Redis: several processes share the job lock, take it over when
// one dies, stop cleanly together, and wake each other's long-polls (docs/adr/0039).

const workersJs = fileURLToPath(new URL('./workers.js', import.meta.url))
const redisUrl = testRedisUrl()
const skip = redisUrl ? false : 'needs REDIS_URL'

/** A port nothing listens on now. */
async function freePort(): Promise<number> {
  const server = createNetServer().listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address() as AddressInfo
  server.close()
  await once(server, 'close')
  return port
}

/** A stand-in for Kratos's whoami: each session cookie is a member. */
const sessions = new Map<string, { id: string; handle: string }>()
let kratos: Server
let kratosUrl: string
/** Where Lichess, storage and Kratos's admin API would be: nothing answers, so nothing leaves this machine. */
let nowhere: string

before(async () => {
  await migrate()
  kratos = createServer((req, res) => {
    const token = /(?:^|;\s*)hn_session=([^;]+)/.exec(req.headers.cookie ?? '')?.[1]
    const member = token ? sessions.get(token) : undefined
    if (req.url !== '/sessions/whoami' || !member) {
      res.writeHead(401).end()
      return
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ active: true, identity: { id: member.id, state: 'active', traits: { handle: member.handle } } }))
  }).listen(0, '127.0.0.1')
  await once(kratos, 'listening')
  kratosUrl = `http://127.0.0.1:${(kratos.address() as AddressInfo).port}`
  nowhere = `http://127.0.0.1:${await freePort()}`
})
after(async () => {
  kratos.close()
  await pool.end()
})

/** Strips Nest's colours, should NO_COLOR be ignored. */
const plain = (line: string) => line.replace(/\u001b\[[0-9;]*m/g, '')

type Api = {
  child: ChildProcess
  port: number
  url: string
  lines: string[]
  /** Waits until `count` lines match `pattern`, and returns them. */
  logged(pattern: RegExp, count?: number, ms?: number): Promise<string[]>
  exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>
}

const running: Api[] = []

/** Resolves after `ms` with `value`, without keeping the test process alive meanwhile (for races). */
const timeAfter = <T>(ms: number, value: T) => new Promise<T>((done) => setTimeout(done, ms, value).unref())

/** Starts dist/workers.js with `workers` processes on a port of its own (or `port`), as compose.yml runs it. */
async function startApi(workers: number, { port, env = {} }: { port?: number; env?: Record<string, string> } = {}): Promise<Api> {
  port ??= await freePort()
  const child = spawn(process.execPath, [workersJs], {
    // Only what is given here: the tests' own environment holds the dev stack's .env.
    env: {
      PATH: process.env.PATH ?? '',
      NO_COLOR: '1',
      APP_ENV: 'development',
      API_WORKERS: String(workers),
      API_HOST: '127.0.0.1',
      API_PORT: String(port),
      DATABASE_URL: process.env.TEST_DATABASE_URL!,
      REDIS_URL: redisUrl!,
      KRATOS_PUBLIC_URL: kratosUrl,
      KRATOS_ADMIN_URL: nowhere,
      KRATOS_WEBHOOK_SECRET: 'w'.repeat(32),
      WEB_PUBLIC_URL: 'http://127.0.0.1:3999',
      LICHESS_URL: nowhere,
      S3_ENDPOINT: nowhere,
      S3_REGION: 'auto',
      S3_ACCESS_KEY_ID: 'test',
      S3_SECRET_ACCESS_KEY: 'test',
      S3_UPLOADS_BUCKET: 'uploads',
      S3_MEDIA_BUCKET: 'media',
      EMAIL_SWEEP_EVERY_S: '3600',
      PUSH_SWEEP_EVERY_S: '600',
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const lines: string[] = []
  const waiting = new Set<() => void>()
  const read = (chunk: Buffer) => {
    lines.push(...chunk.toString().split('\n').filter(Boolean).map(plain))
    for (const check of [...waiting]) check()
  }
  child.stdout!.on('data', read)
  child.stderr!.on('data', read)
  const exited = once(child, 'exit').then(([code, signal]) => ({ code: code as number | null, signal: signal as NodeJS.Signals | null }))
  const api: Api = {
    child,
    port,
    url: `http://127.0.0.1:${port}`,
    lines,
    exited,
    logged: (pattern, count = 1, ms = 20_000) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          waiting.delete(check)
          reject(new Error(`timed out waiting for ${count} × ${pattern}; the API said:\n${lines.slice(-30).join('\n')}`))
        }, ms)
        const check = () => {
          const found = lines.filter((line) => pattern.test(line))
          if (found.length < count) return
          clearTimeout(timer)
          waiting.delete(check)
          resolve(found)
        }
        waiting.add(check)
        check()
      }),
  }
  running.push(api)
  return api
}

/** Stops every API a test started, whatever happened in it. */
async function stopAll() {
  for (const api of running.splice(0)) {
    if (api.child.exitCode === null && api.child.signalCode === null) {
      api.child.kill('SIGTERM')
      const stopped = await Promise.race([api.exited.then(() => true), timeAfter(20_000, false)])
      if (!stopped) api.child.kill('SIGKILL')
    }
  }
}

async function healthy(api: Api, ms = 30_000) {
  await until(async () => (await fetch(`${api.url}/healthz`).catch(() => null))?.ok === true, `the API on ${api.port} answers`, ms)
}

/** Processes that hold the job lock now: the tests' Redis database's key, in the tests' database. */
async function lockHolders(): Promise<number> {
  const { rows } = await pool.query(
    `select count(*)::int as n from pg_locks
     where locktype = 'advisory' and granted and objid = $1 and classid = 0
       and database = (select oid from pg_database where datname = current_database())`,
    [jobLockKey(redisUrl!)],
  )
  return Number(rows[0]!.n)
}

const pidOf = (line: string) => Number(/\[Nest\] (\d+)/.exec(line)?.[1])
const RUNS_JOBS = /\[Jobs\] this API process runs the background jobs/
const WAITS = /\[Jobs\] another API process runs the background jobs/

// --- Members, a round and a game, made by this process as another API process would ---

const sam = randomUUID() // hosts
const ada = randomUUID() // plays
const samCookie = `sam-${randomUUID()}`
const adaCookie = `ada-${randomUUID()}`
const as = (cookie: string, init: RequestInit = {}): RequestInit => ({ ...init, headers: { cookie: `hn_session=${cookie}` } })

const posts = new PostsService(db)
const trivia = new TriviaService(db, { WEB_PUBLIC_URL: 'https://heynaija.test' }, { onForAnyone: async () => true }, posts)

beforeEach(async () => {
  await stopAll()
  await reset()
  // Games and Trivia as development has them, whatever another test left behind.
  await db.delete(featureFlagMembers).where(inArray(featureFlagMembers.flagKey, ['games', 'trivia']))
  await db.delete(featureFlags).where(inArray(featureFlags.key, ['games', 'trivia']))
  await db.insert(members).values([
    { id: sam, handle: 'sam', role: 'moderator' },
    { id: ada, handle: 'ada' },
  ])
  await giveBirthDates([sam, ada])
  await ensureArena(db)
  sessions.set(samCookie, { id: sam, handle: 'sam' })
  sessions.set(adaCookie, { id: ada, handle: 'ada' })
})
after(stopAll)

/** A round with its first question open for a minute, so no background job moves it on meanwhile. */
async function openRound(): Promise<{ id: string; q1: string; q2: string }> {
  const id = await trivia.create(sam, {
    title: 'Two processes',
    startsAt: new Date('2030-11-24T19:00:00Z'),
    secondsPerQuestion: 60,
    autoAdvance: false,
    questions: [
      { kind: 'choice', prompt: 'Which river meets the Niger at Lokoja?', choices: ['Benue', 'Ogun'], correctChoice: 0 },
      { kind: 'choice', prompt: 'Which city is on Lagos Lagoon?', choices: ['Kano', 'Lagos'], correctChoice: 1 },
    ],
  })
  await trivia.publish(sam, id)
  await trivia.open(sam, id)
  const [q1, q2] = await db.select().from(triviaQuestions).where(eq(triviaQuestions.roundId, id)).orderBy(asc(triviaQuestions.position))
  await db.execute(sql`update games.trivia_questions set opens_at = clock_timestamp() - interval '1 second', closes_at = clock_timestamp() + interval '60 seconds' where id = ${q1!.id}`)
  return { id, q1: q1!.id, q2: q2!.id }
}

type RoundPage = { version: number; current: { id: string } | null; last: { id: string } | null }

/** Ada's page of the round from one API, and a long-poll for what comes after it, started but not awaited. */
async function waitOnRound(api: Api, roundId: string) {
  const res = await fetch(`${api.url}/v1/games/trivia/rounds/${roundId}`, as(adaCookie))
  assert.equal(res.status, 200, await res.clone().text())
  const page = (await res.json()) as RoundPage
  assert.ok(page.current, 'the first question is open')
  const started = Date.now()
  let answeredAt = 0
  const poll = fetch(`${api.url}/v1/games/trivia/rounds/${roundId}?after=${page.version}&has=${page.current.id}`, as(adaCookie)).then(async (r) => {
    answeredAt = Date.now()
    assert.equal(r.status, 200)
    return (await r.json()) as RoundPage
  })
  return { page, poll, started, answered: () => answeredAt }
}

test('API_WORKERS must be a positive whole number', { skip }, async () => {
  for (const bad of ['0', '-1', '1.5', 'two']) {
    const api = await startApi(1, { env: { API_WORKERS: bad } })
    const { code } = await api.exited
    assert.equal(code, 1, `API_WORKERS=${bad}`)
    assert.ok(api.lines.some((l) => l.includes(`API_WORKERS must be a positive whole number, got ${bad}`)), api.lines.join('\n'))
  }
})

test('several processes on one port: one runs the jobs; when it dies another takes over and a new process starts; a stop is clean', { skip }, async () => {
  const api = await startApi(2)
  const [said] = await api.logged(/API: 2 processes on one port, up to 12 database connections each \(24 in all\)/)
  assert.ok(said)
  await healthy(api)
  const [holder] = await api.logged(RUNS_JOBS)
  await api.logged(WAITS)
  assert.equal(await lockHolders(), 1, 'one process holds the job lock')
  assert.equal(api.lines.filter((l) => RUNS_JOBS.test(l)).length, 1, 'and only one runs the jobs')

  // Each process has its own pool of 12, of which it holds 3 all the time: the
  // job lock's and the chess and Trivia listeners'.
  const { rows } = await pool.query(`select count(*)::int as n from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid() and backend_type = 'client backend'`)
  assert.ok(Number(rows[0]!.n) >= 6, `${rows[0]!.n} connections`)

  // The process running the jobs dies, as in a crash: no clean stop, no letting go.
  const dead = pidOf(holder!)
  const killedAt = Date.now()
  process.kill(dead, 'SIGKILL')
  const takers = await api.logged(RUNS_JOBS, 2)
  const tookMs = Date.now() - killedAt
  // Either process may take them: the one that waited, or the one started in place
  // of the dead one, whichever asks first.
  assert.notEqual(pidOf(takers[1]!), dead)
  assert.ok(tookMs < 5_000, `another process took the jobs over ${tookMs} ms later`)
  await api.logged(new RegExp(`API process ${dead} exited \\(SIGKILL\\); starting another`))
  await healthy(api)
  await sleep(1_500) // more than a poll: a second taker would have shown by now
  assert.equal(await lockHolders(), 1, 'still one holder')
  assert.equal(api.lines.filter((l) => RUNS_JOBS.test(l)).length, 2, 'and only it runs the jobs')

  // A deploy: Docker sends SIGTERM to the container's first process. A player's
  // long-poll answers at once rather than holding the stop for 25 seconds.
  const { id } = await openRound()
  const wait = await waitOnRound(api, id)
  await sleep(300)
  assert.equal(wait.answered(), 0, 'the long-poll waits')
  const stoppedAt = Date.now()
  api.child.kill('SIGTERM')
  await wait.poll
  const { code } = await api.exited
  assert.equal(code, 0, api.lines.slice(-20).join('\n'))
  assert.ok(wait.answered() - stoppedAt < 3_000, `the long-poll answered ${wait.answered() - stoppedAt} ms after SIGTERM`)
  assert.ok(Date.now() - stoppedAt < 3_000, `stopped in ${Date.now() - stoppedAt} ms:\n${api.lines.filter((l) => /Stop/.test(l)).join('\n')}`)
  await api.logged(/\[Stop\] stopped in \d+ ms/, 2)
  assert.equal(await lockHolders(), 0, 'the job lock was let go')
})

test('one process: a stop with a long-poll waiting is as quick as one without', { skip }, async () => {
  const api = await startApi(1)
  await healthy(api)
  const { id } = await openRound()
  const wait = await waitOnRound(api, id)
  await sleep(300)
  assert.equal(wait.answered(), 0, 'the long-poll waits')
  const stoppedAt = Date.now()
  api.child.kill('SIGTERM')
  await wait.poll
  const { code } = await api.exited
  const took = Date.now() - stoppedAt
  assert.equal(code, 0, api.lines.slice(-20).join('\n'))
  assert.ok(wait.answered() - stoppedAt < 3_000, `the long-poll answered ${wait.answered() - stoppedAt} ms after SIGTERM`)
  assert.ok(took < 3_000, `stopped in ${took} ms:\n${api.lines.filter((l) => /Stop/.test(l)).join('\n')}`)
})

test('a release whose processes cannot start ends the container, for Docker to restart', { skip }, async () => {
  // Something else holds the port, so every process fails as it starts listening.
  const taken = createNetServer().listen(0, '127.0.0.1')
  await once(taken, 'listening')
  try {
    const api = await startApi(2, { port: (taken.address() as AddressInfo).port })
    const { code } = await Promise.race([api.exited, timeAfter(60_000, { code: -1 })])
    assert.equal(code, 1, api.lines.slice(-20).join('\n'))
    assert.ok(api.lines.some((l) => /10 restarts in a minute, giving up/.test(l)))
  } finally {
    taken.close()
  }
})

test('a Trivia long-poll waiting on one API process wakes when the host changes the round through another', { skip }, async () => {
  // Two API processes, each on a port of its own, so the test knows which one each request reaches.
  const [a, b] = await Promise.all([startApi(1), startApi(1)])
  await Promise.all([healthy(a), healthy(b)])
  const { id, q1 } = await openRound()

  const wait = await waitOnRound(a, id)
  await sleep(500)
  assert.equal(wait.answered(), 0, 'the long-poll waits on A')

  const changedAt = Date.now()
  const voided = await fetch(`${b.url}/v1/games/trivia/rounds/${id}/questions/${q1}/void`, as(samCookie, { method: 'POST' }))
  assert.equal(voided.status, 204, await voided.text())
  const got = await wait.poll
  const late = wait.answered() - changedAt
  assert.ok(got.version > wait.page.version, 'a newer round')
  assert.ok(late < 2_000, `A's long-poll answered ${late} ms after B's change; without the wake-up it waits 25 s`)
})

test('a chess long-poll waiting on one API process wakes when another process records the game’s move', { skip }, async () => {
  const a = await startApi(1)
  await healthy(a)
  const gameId = `gm${randomUUID().slice(0, 6)}`
  await db.insert(chessGames).values({ id: gameId, whiteId: ada, blackId: sam, rated: false, clockLimit: 600, clockIncrement: 5, status: 'started' })

  const first = await fetch(`${a.url}/v1/games/chess/games/${gameId}`, as(adaCookie))
  assert.equal(first.status, 200, await first.clone().text())
  const { version } = (await first.json()) as { version: number }
  let answeredAt = 0
  const poll = fetch(`${a.url}/v1/games/chess/games/${gameId}?after=${version}`, as(adaCookie)).then(async (r) => {
    answeredAt = Date.now()
    return (await r.json()) as { version: number; moves: string[] }
  })
  await sleep(500)
  assert.equal(answeredAt, 0, 'the long-poll waits on A')

  // What the game watcher does with a move from Lichess's stream, in the process
  // that runs the jobs: here this test's own, against the same database.
  const games = new ChessGamesService(db, { WEB_PUBLIC_URL: 'https://heynaija.test', LICHESS_URL: nowhere }, new FakeLichess(), new TokenBox('d'.repeat(64)), posts)
  const changedAt = Date.now()
  await games.applyState(gameId, { moves: 'e2e4', status: 'started', wtime: 600_000, btime: 600_000 })
  const got = await poll
  assert.deepEqual(got.moves, ['e2e4'])
  assert.ok(got.version > version)
  assert.ok(answeredAt - changedAt < 2_000, `A's long-poll answered ${answeredAt - changedAt} ms after the move; without the wake-up it waits 25 s`)
})
