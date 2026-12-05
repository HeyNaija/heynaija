import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common'
import { Queue, Worker } from 'bullmq'
import type { Env } from '../../env.js'
import type { JobRunner } from '../../jobs/job-lock.js'
import { processorFor, stopWorker } from '../../jobs/worker.js'
import { ENV } from '../../tokens.js'
import { ChessGamesService } from './chess-games.service.js'
import { type AcceptedChallenge, type GameStarter, LICHESS } from './chess-tokens.js'
import { LichessError, type LichessApi } from './lichess.js'

const QUEUE = 'chess-games'
/** At most this many games watched at once, by the API process that runs jobs. */
const WATCHERS_MAX = 200
/** Longest wait between tries to reach a game's stream again. */
const RETRY_MAX_MS = 30_000
/** After this many failed tries in a row the watcher gives up; the next time jobs start, it tries again. */
const TRIES_MAX = 40

const connection = (env: Pick<Env, 'REDIS_URL'>) => ({ url: env.REDIS_URL, maxRetriesPerRequest: null })

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((done) => {
    const timer = setTimeout(done, ms)
    signal.addEventListener('abort', () => {
      clearTimeout(timer)
      done()
    })
  })

/**
 * Follows each game being played (docs/adr/0028): one BullMQ job per game, with
 * the game's id as the job's id, so one job follows a game however often it is
 * asked for. Any API process can ask; the one that runs jobs (docs/adr/0036)
 * follows. The job holds the game's Board API stream open, keeps the game's row up
 * to date (which tells every page), and ends when Lichess says the game is over. A
 * dropped stream is opened again, backing off. When that process stops its jobs
 * (a deploy), the job goes back in line as it was, and the next process to run
 * jobs carries on following the game.
 */
@Injectable()
export class GameWatcher implements GameStarter, JobRunner, OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('ChessWatcher')
  private queue?: Queue
  private worker?: Worker

  constructor(
    @Inject(ENV) private readonly env: Pick<Env, 'REDIS_URL'>,
    @Inject(ChessGamesService) private readonly games: Pick<ChessGamesService, 'start' | 'streamToken' | 'applyState' | 'unfinished' | 'finish'>,
    @Inject(LICHESS) private readonly lichess: Pick<LichessApi, 'streamGame'>,
  ) {}

  /** Every process can ask for a game to be followed. */
  onModuleInit() {
    this.queue = new Queue(QUEUE, { connection: connection(this.env), defaultJobOptions: { removeOnComplete: true, removeOnFail: { age: 24 * 3600 } } })
  }

  async onModuleDestroy() {
    await this.queue?.close()
  }

  async startJobs() {
    this.worker = new Worker(
      QUEUE,
      processorFor(this.logger, { follow: (data: { gameId: string }, stopping) => this.follow(data.gameId, stopping) }),
      { connection: connection(this.env), concurrency: WATCHERS_MAX },
    )
    this.worker.on('failed', (job, err) => this.logger.warn(`stopped following game ${job?.data?.gameId}: ${err.message}`))
    // Games still being played that no job follows: no process ran jobs for a while, or a job gave up.
    for (const gameId of await this.games.unfinished()) {
      const gaveUp = await this.queue?.getJob(gameId)
      if (gaveUp && (await gaveUp.isFailed())) await gaveUp.remove()
      await this.watch(gameId)
    }
  }

  async stopJobs() {
    await stopWorker(this.worker, this.logger)
    this.worker = undefined
  }

  /** GameStarter: the game kept, the challenger told, the thread opened; then followed. */
  async begin(challenge: AcceptedChallenge, gameId: string, challengerColor: 'white' | 'black'): Promise<void> {
    await this.games.start(challenge, gameId, challengerColor)
    await this.watch(gameId)
  }

  /** Follows a game, unless a job already does. */
  async watch(gameId: string): Promise<void> {
    await this.queue?.add('follow', { gameId }, { jobId: gameId })
  }

  /**
   * The job: read the game's stream until it is over, opening it again when it
   * drops. If `stopping` fires, it throws, and the job goes back in line as it was.
   */
  async follow(gameId: string, stopping: AbortSignal): Promise<void> {
    let tries = 0
    for (;;) {
      stopping.throwIfAborted()
      const token = await this.games.streamToken(gameId)
      // Neither player has Lichess linked any more: nothing can follow it.
      if (!token) return
      try {
        for await (const event of this.lichess.streamGame(token, gameId, stopping)) {
          tries = 0
          if (await this.games.applyState(gameId, event.type === 'gameFull' ? event.state : event)) return
        }
      } catch (err) {
        stopping.throwIfAborted()
        if (!(err instanceof LichessError)) throw err
        // A game Lichess no longer has (deleted, or never really made) is over.
        if (err.kind === 'rejected') {
          await this.games.finish(gameId)
          return
        }
        this.logger.warn(`game ${gameId}: ${err.message}`)
      }
      tries += 1
      if (tries >= TRIES_MAX) throw new Error(`could not reach the game's stream after ${tries} tries`)
      await sleep(Math.min(1000 * 2 ** Math.min(tries, 5), RETRY_MAX_MS), stopping)
    }
  }
}
