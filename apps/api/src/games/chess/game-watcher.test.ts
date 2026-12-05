import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Queue } from 'bullmq'
import { testLock, testRedisUrl, until } from '../../jobs/testing.js'
import { pool } from '../../test-db.js'
import { GameWatcher } from './game-watcher.js'

// Two API processes following chess games across a deploy (docs/adr/0036), on a
// real Redis and Postgres lock, with Lichess and the games' rows stood in for.

const redisUrl = testRedisUrl()
const state = (moves: string, status = 'started') => ({ moves, status, wtime: 600_000, btime: 600_000 })

/** The games' rows: what ChessGamesService keeps of each game. */
class Games {
  readonly moves = new Map<string, string>()
  readonly finished = new Set<string>()
  constructor(private readonly playing: string[]) {}
  async start() {}
  async streamToken() {
    return 'tok-Ada'
  }
  async applyState(gameId: string, s: { moves: string; status: string }) {
    this.moves.set(gameId, s.moves)
    if (s.status === 'started') return false
    this.finished.add(gameId)
    return true
  }
  async unfinished() {
    return this.playing.filter((id) => !this.finished.has(id))
  }
  async finish(gameId: string) {
    this.finished.add(gameId)
  }
}

/** Lichess, for one game being played: each process's stream hears every move made. */
class Board {
  readonly opened: string[] = []
  private readonly listening = new Set<(event: unknown) => void>()

  move(event: unknown) {
    for (const hear of [...this.listening]) hear(event)
  }

  lichessFor(who: string) {
    return { streamGame: (_token: string, _gameId: string, signal: AbortSignal) => this.stream(who, signal) }
  }

  private async *stream(who: string, signal: AbortSignal) {
    this.opened.push(who)
    yield { type: 'gameFull', state: state('e2e4') }
    for (;;) {
      yield await new Promise((resolve, reject) => {
        const done = () => {
          this.listening.delete(hear)
          signal.removeEventListener('abort', stop)
        }
        const hear = (event: unknown) => {
          done()
          resolve(event)
        }
        const stop = () => {
          done()
          reject(new Error('aborted'))
        }
        if (signal.aborted) return stop()
        this.listening.add(hear)
        signal.addEventListener('abort', stop)
      })
    }
  }
}

test('a game is still followed when the process following it stops and another takes over', { skip: !redisUrl }, async () => {
  const env = { REDIS_URL: redisUrl! }
  const queue = new Queue('chess-games', { connection: { url: redisUrl!, maxRetriesPerRequest: null } })
  await queue.obliterate({ force: true })
  const games = new Games(['gm000001'])
  const board = new Board()
  const first = new GameWatcher(env, games as never, board.lichessFor('first') as never)
  const second = new GameWatcher(env, games as never, board.lichessFor('second') as never)
  first.onModuleInit()
  second.onModuleInit()
  const lockFirst = testLock(pool, [first])
  const lockSecond = testLock(pool, [second])
  try {
    // The game was being played when jobs started: the first process follows it.
    lockFirst.start()
    await until(() => board.opened.includes('first'), 'the first process follows the game')
    lockSecond.start()
    board.move({ type: 'gameState', ...state('e2e4 c7c5') })
    await until(() => games.moves.get('gm000001') === 'e2e4 c7c5', 'the move is kept')

    // A deploy stops the first process.
    await lockFirst.stop()
    await until(() => board.opened.includes('second'), 'the second process carries on following it')
    board.move({ type: 'gameState', ...state('e2e4 c7c5 g1f3', 'resign') })
    await until(() => games.finished.has('gm000001'), 'and sees it end')
    assert.deepEqual(board.opened, ['first', 'second'], 'followed by one process at a time')
    await until(async () => !(await queue.getJob('gm000001')), 'the job is done')
  } finally {
    await lockFirst.stop()
    await lockSecond.stop()
    await first.onModuleDestroy()
    await second.onModuleDestroy()
    await queue.obliterate({ force: true })
    await queue.close()
  }
})
