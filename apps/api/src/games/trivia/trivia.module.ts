import type { Db } from '@heynaija/db'
import { Module } from '@nestjs/common'
import type { Env } from '../../env.js'
import { DB, ENV } from '../../tokens.js'
import { LOBBY_STORE, type LobbyStore, RedisLobbyStore, TRIVIA_LOBBY, TriviaLobby } from './lobby.js'
import { ROUND_CHANGES, RoundEvents } from './round-events.js'
import { TriviaController } from './trivia.controller.js'
import { TriviaJob } from './trivia-job.js'
import { TriviaService } from './trivia.service.js'

/** Trivia (docs/games/GAMES.md, docs/adr/0028 phase 7): live rounds, answers kept apart until each question closes, points and results. */
@Module({
  controllers: [TriviaController],
  providers: [
    TriviaService,
    RoundEvents,
    { provide: ROUND_CHANGES, useExisting: RoundEvents },
    TriviaJob,
    { provide: LOBBY_STORE, useFactory: (env: Env) => new RedisLobbyStore(env.REDIS_URL), inject: [ENV] },
    { provide: TRIVIA_LOBBY, useFactory: (db: Db, store: LobbyStore) => new TriviaLobby(db, store), inject: [DB, LOBBY_STORE] },
  ],
})
export class TriviaModule {}
