import { communities, type Db, media, members, triviaQuestions, triviaRounds } from '@heynaija/db'
import { Inject, Injectable, Logger, Optional } from '@nestjs/common'
import { and, asc, eq, inArray, isNull, type SQL, sql } from 'drizzle-orm'
import type { Env } from '../../env.js'
import { FeatureFlags } from '../../flags/feature-flags.js'
import { ageStatusOf } from '../../governance/governance.service.js'
import { communityOpenTo } from '../../governance/adult-content.js'
import { isAdultFor } from '../../governance/age.js'
import { isMinor } from '../../governance/minors.js'
import { ALT_MAX, avatarPath, postImagePath } from '../../media/media.service.js'
import { blockedEitherWay, PostsService, StoryNotFoundError } from '../../posts/posts.service.js'
import { DB, ENV } from '../../tokens.js'
import { ARBITER_ID, GAME_NIGHT_SLUG } from '../chess/arena-ids.js'
import { recordEvents } from '../core/scoring.js'
import { ensureSeason } from '../core/seasons.js'
import { choiceOrder, matches, normalise, placesOf, pointsFor, roundPlaces } from './judging.js'
import { type Lobby, MemoryLobbyStore, TRIVIA_LOBBY, TriviaLobby } from './lobby.js'

// Trivia (docs/games/GAMES.md, docs/adr/0028 phase 7): a host's round of questions,
// one open at a time. Answers stay on the server until their question closes, and
// who answered first is the database's own clock. Free to play: points buy nothing.

/** A question's text appears this long after the host opens it, so every screen counts down together. */
export const COUNTDOWN_MS = 3_000
/** With the next question opening by itself, the answer shows this long first. */
export const REVEAL_MS = 8_000
/** After the last question, the host has this long to accept spellings before the results publish themselves. */
export const REVIEW_MS = 15 * 60_000
/** A live round whose host has done nothing for this long ends by itself. */
export const IDLE_MS = 10 * 60_000
export const MAX_QUESTIONS = 30
/** A round may be set to start this long ago, so a host can run one now; never earlier. */
export const START_GRACE_MS = 5 * 60_000
export const PROMPT_MAX = 300
export const CHOICE_MAX = 80
export const ANSWER_MAX = 80
export const ACCEPTED_MAX = 10
export const TITLE_MAX = 80
const STANDINGS_SIZE = 10
const RESULT_TOP = 10
/**
 * The longest a round's shared part is reused at one version. Every change this service makes
 * moves the version on; this bounds the few made elsewhere (an erased account, a new name).
 */
export const SHARED_MAX_AGE_MS = 5_000

export type TriviaErrorCode = 'not_found' | 'not_host' | 'invalid' | 'closed' | 'answered' | 'not_editable' | 'none_left' | 'busy'

export class TriviaError extends Error {
  constructor(
    readonly code: TriviaErrorCode,
    message: string,
  ) {
    super(message)
  }
}

export type QuestionInput = {
  kind: 'choice' | 'typed'
  prompt: string
  choices?: string[]
  correctChoice?: number
  accepted?: string[]
  explanation?: string | null
  /** An uploaded post image (ready, not on a post) and its description for screen readers. */
  image?: { id: string; alt: string } | null
}

/** A question's picture as pages show it, like a post's: its files are `src` plus `/640.webp` or `/1600.webp`. */
export type QuestionPicture = { src: string; alt: string; width: number | null; height: number | null; animated: boolean }

export type RoundInput = {
  title: string
  /** A community's slug: The Arbiter posts there. Null for Game Night. */
  community?: string | null
  /**
   * An uploaded post image (ready, not on a post) and its description for screen readers:
   * the picture on The Arbiter's thread. Fixed once the round is on the schedule.
   */
  poster?: { id: string; alt: string } | null
  startsAt: Date
  secondsPerQuestion: number
  autoAdvance: boolean
  questions: QuestionInput[]
}

/**
 * Where a member may host and run rounds. `anywhere`: an adult site moderator. `gameNight`:
 * a moderator of the Game Night community, for rounds with no community. `communities`: the
 * other active communities they moderate.
 */
export type HostRights = { anywhere: boolean; gameNight: boolean; communities: { id: string; slug: string; name: string }[] }

const NO_RIGHTS: HostRights = { anywhere: false, gameNight: false, communities: [] }

const hostsAnywhere = (r: HostRights) => r.anywhere || r.gameNight || r.communities.length > 0

/** Whether these rights cover a round in this community; null is Game Night. */
const mayHostIn = (r: HostRights, communityId: string | null) =>
  r.anywhere || (communityId === null ? r.gameNight : r.communities.some((c) => c.id === communityId))

/**
 * Where the list says the viewer may post a round: null for anywhere (a site moderator);
 * otherwise Game Night or not, and the communities they moderate.
 */
export type HostsIn = { gameNight: boolean; communities: { slug: string; name: string }[] } | null

const hostsInOf = (r: HostRights): HostsIn => (r.anywhere ? null : { gameNight: r.gameNight, communities: r.communities.map((c) => ({ slug: c.slug, name: c.name })) })

export type Person = { handle: string; displayName: string | null; avatar: string | null }

export type RoundCard = {
  id: string
  title: string
  status: string
  startsAt: Date
  questions: number
  secondsPerQuestion: number
  host: Person
  community: { slug: string; name: string } | null
  /** Players so far (answered at least once). */
  players: number
  /** The viewer's place, once published. */
  yourPlace: number | null
}

export type Standing = Person & { rank: number; points: number; you: boolean }

export type CurrentQuestion = {
  id: string
  position: number
  opensAt: Date
  closesAt: Date
  kind: 'choice' | 'typed'
  /** Only once it has opened. */
  prompt: string | null
  /** In the viewer's own order, each with its id; only once it has opened. */
  choices: { id: number; text: string }[] | null
  /** Only once it has opened, like the question itself. */
  image: QuestionPicture | null
  yourAnswer: { choice: number | null; text: string | null; ms: number } | null
}

export type Reveal = {
  id: string
  position: number
  prompt: string
  kind: 'choice' | 'typed'
  voided: boolean
  /** The right choice's text, or the first accepted answer. */
  answer: string
  alsoAccepted: string[]
  explanation: string | null
  choices: { id: number; text: string; count: number; right: boolean }[] | null
  image: QuestionPicture | null
  answered: number
  rightCount: number
  firsts: (Person & { ms: number })[]
  you: { choice: number | null; text: string | null; correct: boolean; points: number; place: number | null; ms: number } | null
}

export type RoundView = {
  id: string
  title: string
  status: string
  startsAt: Date
  secondsPerQuestion: number
  questions: number
  host: Person
  community: { slug: string; name: string } | null
  threadPostId: string | null
  resultPostId: string | null
  version: number
  /** The database's clock now, so a screen counts down from the server's time, not the phone's. */
  serverTime: Date
  /**
   * `host`: the viewer wrote it. `runs`: they may run it from the console now (a host who has lost
   * the role may not). `canAnswer`: false for anyone who may see the answers (the host, and other hosts).
   */
  you: { host: boolean; runs: boolean; canAnswer: boolean; points: number }
  current: CurrentQuestion | null
  last: Reveal | null
  standings: Standing[]
  yourStanding: Standing | null
  /** The standings are final: the results are published. */
  final: boolean
  /** Before the first question: who is waiting to play (lobby.ts). Null once it has started, or if it cannot be read. */
  lobby: Lobby | null
}

export type HostQuestion = {
  id: string
  position: number
  kind: 'choice' | 'typed'
  prompt: string
  choices: string[] | null
  correctChoice: number | null
  accepted: string[] | null
  explanation: string | null
  /** With the uploaded image's id, so the form can send it back. */
  image: (QuestionPicture & { id: string }) | null
  opensAt: Date | null
  closesAt: Date | null
  judged: boolean
  voided: boolean
  answered: number
  rightCount: number
  /** For a judged typed question: the wrong answers, grouped as the matcher reads them, most common first. */
  wrong: { normalised: string; sample: string; count: number; fast: number }[]
}

export type HostView = {
  id: string
  title: string
  status: string
  startsAt: Date
  secondsPerQuestion: number
  autoAdvance: boolean
  community: { slug: string; name: string } | null
  /** With the uploaded image's id, so the form can send it back. Null when it has none, or it can no longer be shown. */
  poster: (QuestionPicture & { id: string }) | null
  threadPostId: string | null
  version: number
  serverTime: Date
  endedAt: Date | null
  /** When the results publish themselves, if the host does not. */
  publishesAt: Date | null
  /** Where the member opening it may post a round: the edit form's choices. */
  hostsIn: HostsIn
  /** Who wrote the round; `you` is false for a moderator who runs someone else's. */
  host: { handle: string; you: boolean }
  questions: HostQuestion[]
}

type RoundRow = typeof triviaRounds.$inferSelect
type QuestionRow = typeof triviaQuestions.$inferSelect
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]
type Queries = Db | Tx
type PersonRow = { handle: string; display_name: string | null; avatar_media_id: string | null }

/** A player's own answer, as their view shows it. */
type MyAnswer = { question_id: string; choice: number | null; text: string | null; correct: boolean | null; points: number; place: number | null; ms: number }

/** One line of a round's standings, before any player's blocks are applied. */
type BoardLine = { memberId: string; person: Person; points: number; rank: number }

/**
 * What every player of a round sees alike at one version: the round, its questions, the last
 * answer shown and everyone's standing. Read once, in one snapshot, and kept in memory, so a
 * change seen by 2,000 waiting pages is read once, not 2,000 times.
 */
type SharedRound = {
  version: number
  /** `performance.now()` as the read began. */
  at: number
  round: RoundRow
  host: Person
  community: { slug: string; name: string } | null
  questionCount: number
  /** The question asked now: opened (or counting down), not judged or voided. */
  live: QuestionRow | null
  pictures: Map<string, QuestionPicture & { id: string }>
  /** The last answer shown, but for each player's own order of choices and their own answer. */
  last: { question: QuestionRow; reveal: Omit<Reveal, 'choices' | 'you'>; counts: Map<number, number> } | null
  board: BoardLine[]
  /** Each member's line on the board. */
  lineOf: Map<string, number>
  final: boolean
}

/** What only one player sees, read on each of their requests in one statement. */
type ViewerPart = {
  version: number
  status: string
  hostId: string
  /** The database's clock as it read this. */
  now: Date
  role: string | null
  /** The player's role in the round's community (Game Night's for a round with none), if it is active. */
  communityRole: string | null
  active: boolean | null
  /** Whether the round's community is open to the player: false in an adult-only one, unless they count as an adult. */
  open: boolean
  /** Members this player blocked, or who blocked them. */
  blocks: Set<string>
  /** Members this player muted. */
  mutes: Set<string>
  /** The player's own name and picture, for the waiting room. */
  self: Person | null
  mine: Map<string, MyAnswer>
}

/** Places on a live board, in its order: equal points share a place (1, 1, 3). */
const livePlaces = (lines: { points: number }[]): number[] => {
  const places: number[] = []
  lines.forEach((line, i) => places.push(i > 0 && lines[i - 1]!.points === line.points ? places[i - 1]! : i + 1))
  return places
}

const pictureOf = (pictures: SharedRound['pictures'], q: QuestionRow): QuestionPicture | null => {
  const p = pictures.get(q.id)
  return p ? { src: p.src, alt: p.alt, width: p.width, height: p.height, animated: p.animated } : null
}

/**
 * Whether a round in `community` (an id or a column; null is Game Night) may reach the viewer:
 * a round in an adult-only community is for adults only, like the community itself.
 */
const roundOpenTo = (viewerId: string, community: SQL | string | null): SQL<boolean> =>
  community === null
    ? sql<boolean>`true`
    : sql<boolean>`coalesce((select ${communityOpenTo(viewerId, sql`oc.adult_only`)} from communities oc where oc.id = ${community}), true)`

/** Tells every API process's long-polls that a round changed; sent when the transaction commits. */
export const notifyRound = (q: Pick<Db, 'execute'>, roundId: string) => q.execute(sql`select pg_notify('trivia_round', ${roundId})`)

/** A name for public posts: a member under 18 is "a member" (ADR 0020), as is a deleted account. */
const publicName = (r: { display_name: string | null; handle: string; minor: boolean; active: boolean }) =>
  r.minor || !r.active ? 'a member' : (r.display_name?.trim() || r.handle).slice(0, 40)

/** "2.41 s" */
export const seconds = (ms: number) => `${(ms / 1000).toFixed(2)} s`

const lagosTime = (at: Date) =>
  // "at 00:26", not "at 0:26", after midnight.
  new Intl.DateTimeFormat('en-NG', { timeZone: 'Africa/Lagos', weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at)

@Injectable()
export class TriviaService {
  private readonly logger = new Logger('Trivia')
  /** Each round's shared part, at the newest version this process has read. */
  private readonly kept = new Map<string, SharedRound>()
  /** A read of a round's shared part under way, which every request needing it waits for. */
  private readonly loading = new Map<string, Promise<SharedRound | null>>()
  /** A long-poll's judging under way in a round, which every request finding it due shares. */
  private readonly judging = new Map<string, Promise<void>>()

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(ENV) private readonly env: Pick<Env, 'WEB_PUBLIC_URL'>,
    @Inject(FeatureFlags) private readonly flags: Pick<FeatureFlags, 'onForAnyone'>,
    @Inject(PostsService) private readonly posts: Pick<PostsService, 'create'>,
    // Tests that do not look at waiting rooms leave it out, and get one in memory.
    @Optional() @Inject(TRIVIA_LOBBY) lobby?: TriviaLobby,
  ) {
    this.lobby = lobby ?? new TriviaLobby(db, new MemoryLobbyStore())
  }

  private readonly lobby: TriviaLobby

  private link(roundId: string) {
    return `${this.env.WEB_PUBLIC_URL}/games/trivia/rounds/${roundId}`
  }

  // --- Who hosts ----------------------------------------------------------------

  /**
   * Where the member may host and run rounds (owner, 15 November and 12 December 2026). Only
   * active adults, by their stated age, host: a site moderator anywhere; a community moderator
   * in the communities they moderate, Game Night's included. Read again on every action, so
   * someone who stops being a moderator stops at once, on their own rounds too.
   */
  async hostRights(memberId: string): Promise<HostRights> {
    const { rows } = await this.db.execute<{ site: string; active: boolean; communities: { id: string; slug: string; name: string }[] }>(sql`
      select m.role as site, m.active,
        coalesce((
          select json_agg(json_build_object('id', c.id, 'slug', c.slug, 'name', c.name) order by c.name)
          from community_memberships cm join communities c on c.id = cm.community_id and c.active
          where cm.member_id = m.id and cm.role = 'moderator'), '[]') as communities
      from members m where m.id = ${memberId}`)
    const m = rows[0]
    const anywhere = m?.site === 'moderator'
    if (!m?.active || (!anywhere && !m.communities.length)) return NO_RIGHTS
    if (!isAdultFor(await ageStatusOf(this.db, memberId), 'trivia_host')) return NO_RIGHTS
    return {
      anywhere,
      gameNight: m.communities.some((c) => c.slug === GAME_NIGHT_SLUG),
      communities: m.communities.filter((c) => c.slug !== GAME_NIGHT_SLUG),
    }
  }

  /** Whether the member may host anywhere at all. The apps read this as `mayHost`. */
  async mayHost(memberId: string): Promise<boolean> {
    return hostsAnywhere(await this.hostRights(memberId))
  }

  private async requireHost(memberId: string): Promise<HostRights> {
    const rights = await this.hostRights(memberId)
    if (!hostsAnywhere(rights)) throw new TriviaError('not_host', 'Only moderators who are 18 or over host trivia rounds.')
    return rights
  }

  /** Refuses a community (null: Game Night) these rights may not host in. */
  private requireHostIn(rights: HostRights, communityId: string | null): void {
    if (!mayHostIn(rights, communityId)) throw new TriviaError('not_host', 'You can host rounds only in the communities you moderate.')
  }

  /**
   * The round, which the member may manage: as a site moderator, any; as a community
   * moderator, any in a community they moderate. Its host is no exception.
   */
  private async ownRound(q: Queries, memberId: string, roundId: string, lock = false, rights?: HostRights): Promise<RoundRow> {
    const query = q.select().from(triviaRounds).where(eq(triviaRounds.id, roundId))
    const [round] = lock ? await query.for('update') : await query
    if (!round) throw new TriviaError('not_found', 'There is no such round.')
    if (!mayHostIn(rights ?? (await this.hostRights(memberId)), round.communityId)) {
      throw new TriviaError('not_host', round.hostId === memberId ? 'You can no longer run this round: you do not moderate its community now.' : 'This is not your round.')
    }
    return round
  }

  // --- Making a round ---------------------------------------------------------------

  private checked(input: RoundInput): RoundInput {
    const title = input.title.trim()
    if (title.length < 3 || title.length > TITLE_MAX) throw new TriviaError('invalid', `Give the round a title of 3 to ${TITLE_MAX} characters.`)
    if (!Number.isInteger(input.secondsPerQuestion) || input.secondsPerQuestion < 10 || input.secondsPerQuestion > 60) {
      throw new TriviaError('invalid', 'Each question can be open for 10 to 60 seconds.')
    }
    if (!input.questions.length || input.questions.length > MAX_QUESTIONS) throw new TriviaError('invalid', `A round has 1 to ${MAX_QUESTIONS} questions.`)
    const questions = input.questions.map((q, i): QuestionInput => {
      const n = i + 1
      const prompt = q.prompt.trim()
      if (!prompt || prompt.length > PROMPT_MAX) throw new TriviaError('invalid', `Question ${n} needs its question, up to ${PROMPT_MAX} characters.`)
      const explanation = q.explanation?.trim() || null
      if (explanation && explanation.length > PROMPT_MAX) throw new TriviaError('invalid', `Question ${n}'s note is longer than ${PROMPT_MAX} characters.`)
      const image = q.image ? { id: q.image.id, alt: q.image.alt.trim() } : null
      if (image && (!image.alt || image.alt.length > ALT_MAX)) {
        throw new TriviaError('invalid', `Describe question ${n}'s picture for people who cannot see it, in up to ${ALT_MAX} characters.`)
      }
      if (q.kind === 'choice') {
        const choices = (q.choices ?? []).map((c) => c.trim())
        if (choices.length < 2 || choices.length > 4 || choices.some((c) => !c || c.length > CHOICE_MAX)) {
          throw new TriviaError('invalid', `Question ${n} needs 2 to 4 choices, each up to ${CHOICE_MAX} characters.`)
        }
        if (new Set(choices.map((c) => c.toLowerCase())).size !== choices.length) throw new TriviaError('invalid', `Question ${n} has the same choice twice.`)
        if (!Number.isInteger(q.correctChoice) || q.correctChoice! < 0 || q.correctChoice! >= choices.length) {
          throw new TriviaError('invalid', `Question ${n} needs one right choice.`)
        }
        return { kind: 'choice', prompt, choices, correctChoice: q.correctChoice, explanation, image }
      }
      const accepted = [...new Set((q.accepted ?? []).map((a) => a.trim()).filter(Boolean))]
      if (!accepted.length || accepted.length > ACCEPTED_MAX || accepted.some((a) => a.length > ANSWER_MAX || !normalise(a))) {
        throw new TriviaError('invalid', `Question ${n} needs 1 to ${ACCEPTED_MAX} accepted answers, each up to ${ANSWER_MAX} characters.`)
      }
      return { kind: 'typed', prompt, accepted, explanation, image }
    })
    const pictures = questions.flatMap((q) => (q.image ? [q.image.id] : []))
    if (new Set(pictures).size !== pictures.length) throw new TriviaError('invalid', 'Each picture can be on one question only.')
    const poster = input.poster ? { id: input.poster.id, alt: input.poster.alt.trim() } : null
    if (poster && (!poster.alt || poster.alt.length > ALT_MAX)) {
      throw new TriviaError('invalid', `Describe the poster for people who cannot see it, in up to ${ALT_MAX} characters.`)
    }
    if (poster && pictures.includes(poster.id)) throw new TriviaError('invalid', 'The poster cannot also be a question’s picture.')
    return { ...input, title, poster, questions }
  }

  /** The community a round posts in; null for Game Night, named or left out. */
  private async communityId(slug: string | null | undefined): Promise<string | null> {
    if (!slug || slug === GAME_NIGHT_SLUG) return null
    const [c] = await this.db.select({ id: communities.id }).from(communities).where(and(eq(communities.slug, slug), eq(communities.active, true)))
    if (!c) throw new TriviaError('invalid', 'There is no such community.')
    return c.id
  }

  private questionRows(roundId: string, questions: QuestionInput[]) {
    return questions.map((q, i) => ({
      roundId,
      position: i + 1,
      kind: q.kind,
      prompt: q.prompt,
      choices: q.kind === 'choice' ? q.choices! : null,
      correctChoice: q.kind === 'choice' ? q.correctChoice! : null,
      accepted: q.kind === 'typed' ? q.accepted! : null,
      explanation: q.explanation ?? null,
      imageId: q.image?.id ?? null,
      imageAlt: q.image?.alt ?? '',
    }))
  }

  /**
   * Every picture, the poster's and each question's, is a ready image that is on no
   * post: one the editor uploaded and no round uses yet, or one already on this round
   * (another host may be editing it). The pictures' files are public once processed,
   * but nobody is given a question's address until the question opens. `poster` is
   * left out once the round is on the schedule: it is on The Arbiter's thread by then.
   */
  private async checkPictures(q: Tx, memberId: string, roundId: string | null, questions: QuestionInput[], poster: RoundInput['poster']): Promise<void> {
    const ids = [...questions.flatMap((x) => (x.image ? [x.image.id] : [])), ...(poster ? [poster.id] : [])]
    if (!ids.length) return
    const onThisRound = roundId
      ? sql`(exists(select 1 from games.trivia_questions t where t.image_id = m.id and t.round_id = ${roundId})
          or exists(select 1 from games.trivia_rounds r where r.poster_image_id = m.id and r.id = ${roundId}))`
      : sql`false`
    const { rows } = await q.execute<{ id: string }>(sql`
      select m.id from media m
      where m.id in (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})
        and m.kind = 'post_image' and m.status = 'ready' and m.post_id is null and not m.served_privately
        and (${onThisRound}
          or (m.owner_id = ${memberId}
            and not exists(select 1 from games.trivia_questions t where t.image_id = m.id)
            and not exists(select 1 from games.trivia_rounds r where r.poster_image_id = m.id)))`)
    const usable = new Set(rows.map((r) => r.id))
    if (poster && !usable.has(poster.id)) {
      throw new TriviaError('invalid', 'The poster is not ready to use yet, or is used elsewhere. Wait a moment, or add it again.')
    }
    questions.forEach((x, i) => {
      if (x.image && !usable.has(x.image.id)) {
        throw new TriviaError('invalid', `Question ${i + 1}'s picture is not ready to use yet, or is used elsewhere. Wait a moment, or add it again.`)
      }
    })
  }

  /** The round's poster, if it can be shown: like a question's picture, with its id. */
  private async poster(round: Pick<RoundRow, 'posterImageId' | 'posterAlt'>, q: Queries = this.db): Promise<(QuestionPicture & { id: string }) | null> {
    if (!round.posterImageId) return null
    const [m] = await q
      .select({ id: media.id, width: media.width, height: media.height, animated: media.animated })
      .from(media)
      .where(and(eq(media.id, round.posterImageId), eq(media.kind, 'post_image'), eq(media.status, 'ready'), eq(media.servedPrivately, false)))
    return m ? { id: m.id, src: postImagePath(m.id), alt: round.posterAlt, width: m.width, height: m.height, animated: m.animated } : null
  }

  /** The pictures of these questions that can be shown, by question id. */
  private async pictures(questions: QuestionRow[], q: Queries = this.db): Promise<Map<string, QuestionPicture & { id: string }>> {
    const ids = questions.flatMap((x) => (x.imageId ? [x.imageId] : []))
    if (!ids.length) return new Map()
    const rows = await q
      .select({ id: media.id, width: media.width, height: media.height, animated: media.animated })
      .from(media)
      .where(and(inArray(media.id, ids), eq(media.status, 'ready'), eq(media.servedPrivately, false)))
    const files = new Map(rows.map((r) => [r.id, r]))
    return new Map(
      questions.flatMap((q) => {
        const m = q.imageId ? files.get(q.imageId) : undefined
        return m ? [[q.id, { id: m.id, src: postImagePath(m.id), alt: q.imageAlt, width: m.width, height: m.height, animated: m.animated }] as const] : []
      }),
    )
  }

  /** A new round, as a draft nobody else sees. Returns its id. */
  async create(hostId: string, raw: RoundInput): Promise<string> {
    const rights = await this.requireHost(hostId)
    const input = this.checked(raw)
    await this.startNotPast(input.startsAt)
    const communityId = await this.communityId(input.community)
    this.requireHostIn(rights, communityId)
    return this.db.transaction(async (tx) => {
      await this.checkPictures(tx, hostId, null, input.questions, input.poster)
      const [round] = await tx
        .insert(triviaRounds)
        .values({
          hostId,
          communityId,
          title: input.title,
          startsAt: input.startsAt,
          secondsPerQuestion: input.secondsPerQuestion,
          autoAdvance: input.autoAdvance,
          posterImageId: input.poster?.id ?? null,
          posterAlt: input.poster?.alt ?? '',
        })
        .returning({ id: triviaRounds.id })
      await tx.insert(triviaQuestions).values(this.questionRows(round!.id, input.questions))
      return round!.id
    })
  }

  /**
   * Changes a round until its first question opens. Once it is on the schedule its
   * thread stays in its community (its posts are never edited or moved), open pages
   * see the change at once, and The Arbiter says what changed: a new start time as
   * an update to its thread's story (docs/adr/0024), which brings the round back
   * into feeds and tells the story's followers; anything else as a reply.
   */
  async update(memberId: string, roundId: string, raw: RoundInput): Promise<void> {
    const input = this.checked(raw)
    const communityId = await this.communityId(input.community)
    const rights = await this.hostRights(memberId)
    const told = await this.db.transaction(async (tx) => {
      const round = await this.ownRound(tx, memberId, roundId, true, rights)
      // A community moderator may move a draft only among the communities they moderate.
      this.requireHostIn(rights, communityId)
      const [count] = await tx
        .execute<{ n: number; opened: number }>(sql`select count(*)::int as n, count(opens_at)::int as opened from games.trivia_questions where round_id = ${roundId}`)
        .then((r) => r.rows)
      if (!['draft', 'scheduled'].includes(round.status) || (count?.opened ?? 0) > 0) throw new TriviaError('not_editable', 'A round cannot be changed once a question has opened.')
      const scheduled = round.status === 'scheduled'
      if (scheduled && communityId !== round.communityId) {
        throw new TriviaError('not_editable', 'The Arbiter has already posted this round in its community, so it stays there. To move it, call it off and make it again.')
      }
      // The poster is on The Arbiter's thread once it is on the schedule, and its posts are
      // never edited. A form that sends none (or one no longer shown) changes nothing.
      if (scheduled && input.poster && (input.poster.id !== round.posterImageId || input.poster.alt !== round.posterAlt)) {
        throw new TriviaError('not_editable', 'The Arbiter has already posted this round with its poster, so the poster stays as it is.')
      }
      const moved = input.startsAt.getTime() !== round.startsAt.getTime()
      if (moved) await this.startNotPast(input.startsAt, tx)
      await this.checkPictures(tx, memberId, roundId, input.questions, scheduled ? null : input.poster)
      await tx
        .update(triviaRounds)
        .set({
          title: input.title,
          communityId,
          ...(scheduled ? {} : { posterImageId: input.poster?.id ?? null, posterAlt: input.poster?.alt ?? '' }),
          startsAt: input.startsAt,
          secondsPerQuestion: input.secondsPerQuestion,
          autoAdvance: input.autoAdvance,
          activeAt: new Date(),
          version: sql`${triviaRounds.version} + 1`,
        })
        .where(eq(triviaRounds.id, roundId))
      await tx.delete(triviaQuestions).where(eq(triviaQuestions.roundId, roundId))
      await tx.insert(triviaQuestions).values(this.questionRows(roundId, input.questions))
      await notifyRound(tx, roundId)
      const changed = moved || round.title !== input.title || round.secondsPerQuestion !== input.secondsPerQuestion || count?.n !== input.questions.length
      return scheduled && changed && round.threadPostId ? { thread: round.threadPostId, moved } : null
    })
    if (!told) return
    // The announcement cannot change, so its thread hears what is true now. People
    // planning to play need a new time, so that is an update; a new title or
    // question count is only a reply.
    const n = input.questions.length
    const text = `Update: ${input.title} is now on ${lagosTime(input.startsAt)} Lagos time. ${n} ${n === 1 ? 'question' : 'questions'}, ${input.secondsPerQuestion} seconds each.`
    await this.posts
      .create(ARBITER_ID, text, told.moved ? { storyOf: told.thread } : { replyTo: told.thread })
      .catch((err) => this.logger.warn(`telling round ${roundId}'s thread of a change: ${(err as Error).message}`))
  }

  /** Refuses a start time that has already passed (by more than a few minutes). */
  private async startNotPast(at: Date, q: Pick<Db, 'execute'> = this.db): Promise<void> {
    if (at.getTime() < (await this.dbNow(q)).getTime() - START_GRACE_MS) {
      throw new TriviaError('invalid', 'That start time has already passed. Pick a later one.')
    }
  }

  /** Puts a draft on the schedule: The Arbiter posts its thread, where members will talk about it. */
  async publish(memberId: string, roundId: string): Promise<void> {
    const round = await this.ownRound(this.db, memberId, roundId)
    if (round.status !== 'draft') throw new TriviaError('not_editable', 'This round is already on the schedule.')
    // The Arbiter would announce a time that has gone.
    if (round.startsAt.getTime() < (await this.dbNow()).getTime() - START_GRACE_MS) {
      throw new TriviaError('invalid', 'Its start time has already passed. Edit the round and pick a later one first.')
    }
    const [{ n }] = (await this.db.execute<{ n: number }>(sql`select count(*)::int as n from games.trivia_questions where round_id = ${roundId}`)).rows as [{ n: number }]
    const slug = await this.postingSlug(round)
    const text = [
      // Members abroad read it too, so the time says whose clock it is.
      `${round.title}: ${lagosTime(round.startsAt)} Lagos time.`,
      `${n} ${n === 1 ? 'question' : 'questions'}, ${round.secondsPerQuestion} seconds each. Play here: ${this.link(round.id)}`,
      'Answers stay hidden until each question closes. The first right answer scores most.',
      'As each question closes, its answer is added to this post. Talk about a question in the replies to its answer.',
    ].join('\n\n')
    await this.posts.create(ARBITER_ID, text, {
      communitySlug: slug,
      anyMember: true,
      alongside: async (tx, postId) => {
        await tx.update(triviaRounds).set({ status: 'scheduled', threadPostId: postId, version: sql`${triviaRounds.version} + 1` }).where(eq(triviaRounds.id, roundId))
        // The poster is the thread's picture. From here on it is that post's: reported,
        // removed or erased with it, like any post's. One taken down meanwhile is left off.
        if (round.posterImageId) {
          await tx
            .update(media)
            .set({ postId, position: 0, alt: round.posterAlt })
            .where(
              and(
                eq(media.id, round.posterImageId),
                eq(media.kind, 'post_image'),
                eq(media.status, 'ready'),
                eq(media.servedPrivately, false),
                isNull(media.postId),
              ),
            )
        }
      },
    })
  }

  private async postingSlug(round: Pick<RoundRow, 'communityId'>): Promise<string> {
    if (!round.communityId) return GAME_NIGHT_SLUG
    const [c] = await this.db.select({ slug: communities.slug }).from(communities).where(and(eq(communities.id, round.communityId), eq(communities.active, true)))
    return c?.slug ?? GAME_NIGHT_SLUG
  }

  /** Calls a round off: nobody scores anything from it. */
  async cancel(memberId: string, roundId: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      const round = await this.ownRound(tx, memberId, roundId, true)
      if (round.status === 'published' || round.status === 'cancelled') throw new TriviaError('not_editable', 'This round is over.')
      await tx.update(triviaRounds).set({ status: 'cancelled', endedAt: new Date(), version: sql`${triviaRounds.version} + 1` }).where(eq(triviaRounds.id, roundId))
      await notifyRound(tx, roundId)
    })
  }

  // --- Running a round --------------------------------------------------------------

  /** The database's clock now: the one clock every API process agrees on. */
  async dbNow(q: Pick<Db, 'execute'> = this.db): Promise<Date> {
    const { rows } = await q.execute<{ now: Date | string }>(sql`select clock_timestamp() as now`)
    return new Date(rows[0]!.now)
  }

  /**
   * Opens the next question: its text appears to everyone three seconds from now,
   * by the database's clock, and it closes after the round's seconds.
   */
  async open(memberId: string, roundId: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      const round = await this.ownRound(tx, memberId, roundId, true)
      if (round.status !== 'scheduled' && round.status !== 'live') throw new TriviaError('not_editable', 'This round is not running.')
      const [pending] = await tx.execute<{ id: string }>(sql`
        select id from games.trivia_questions where round_id = ${roundId} and opens_at is not null and judged_at is null and voided_at is null limit 1`).then((r) => r.rows)
      if (pending) throw new TriviaError('busy', 'A question is still open.')
      const [next] = await tx
        .select()
        .from(triviaQuestions)
        .where(and(eq(triviaQuestions.roundId, roundId), sql`opens_at is null and voided_at is null`))
        .orderBy(asc(triviaQuestions.position))
        .limit(1)
      if (!next) throw new TriviaError('none_left', 'Every question has been asked.')
      await this.schedule(tx, next.id, COUNTDOWN_MS, round.secondsPerQuestion)
      await tx.update(triviaRounds).set({ status: 'live', activeAt: new Date(), version: sql`${triviaRounds.version} + 1` }).where(eq(triviaRounds.id, roundId))
      await notifyRound(tx, roundId)
    })
  }

  /** Sets a question to open `inMs` from now, by the database's clock, for `seconds`. */
  private async schedule(q: Pick<Db, 'execute'>, questionId: string, inMs: number, seconds: number) {
    await q.execute(sql`
      update games.trivia_questions
      set opens_at = clock_timestamp() + make_interval(secs => ${inMs / 1000}),
          closes_at = clock_timestamp() + make_interval(secs => ${inMs / 1000 + seconds})
      where id = ${questionId}`)
  }

  /**
   * An answer: one per member per question, and final. It counts only if the
   * database's clock, as it writes the answer, is between the question's opening
   * and closing; that time, to the microsecond, is what decides who was first.
   */
  async answer(memberId: string, roundId: string, questionId: string, given: { choice?: number; text?: string }): Promise<{ ms: number }> {
    const [round] = await this.db.select().from(triviaRounds).where(eq(triviaRounds.id, roundId))
    if (!round || !(await this.visible(memberId, round))) throw new TriviaError('not_found', 'There is no such round.')
    // Whoever can open the host's view sees the answers: the host, site moderators who may host,
    // and the moderators of the round's community. Anyone else plays.
    if (round.hostId === memberId) throw new TriviaError('invalid', 'You are hosting this round, so you cannot answer.')
    if (mayHostIn(await this.hostRights(memberId), round.communityId)) {
      throw new TriviaError('invalid', 'As a Trivia host you can see this round’s answers, so you watch without answering.')
    }
    const [question] = await this.db.select().from(triviaQuestions).where(and(eq(triviaQuestions.id, questionId), eq(triviaQuestions.roundId, roundId)))
    if (!question) throw new TriviaError('not_found', 'There is no such question.')
    let choice: number | null = null
    let text: string | null = null
    let normalised: string | null = null
    if (question.kind === 'choice') {
      if (!Number.isInteger(given.choice) || given.choice! < 0 || given.choice! >= (question.choices?.length ?? 0)) throw new TriviaError('invalid', 'Choose one of the answers.')
      choice = given.choice!
    } else {
      text = (given.text ?? '').trim().slice(0, ANSWER_MAX)
      normalised = normalise(text)
      if (!normalised) throw new TriviaError('invalid', 'Type an answer.')
    }
    // A choice can be changed while the question is open, and the change is the answer's time:
    // a new `answered_at` and a new `seq`, so a late switch to the right choice is not first.
    // A typed answer is final. The question row is held (`for share`) while the answer is
    // written, so judging (`for update skip locked`) waits for it rather than reading the
    // choice it replaces.
    const { rows } = await this.db.execute<{ ms: number }>(sql`
      insert into games.trivia_answers (question_id, member_id, round_id, choice, text, normalised)
      select q.id, ${memberId}, ${roundId}, ${choice}::smallint, ${text}, ${normalised}
      from games.trivia_questions q
      where q.id = ${questionId} and q.voided_at is null and q.judged_at is null
        and q.opens_at <= clock_timestamp() and q.closes_at > clock_timestamp()
      for share
      on conflict (question_id, member_id) do update
        set choice = excluded.choice, answered_at = clock_timestamp(), seq = default
        where games.trivia_answers.choice is not null and excluded.choice is not null
          and games.trivia_answers.choice <> excluded.choice
      returning (extract(epoch from (answered_at - (select opens_at from games.trivia_questions where id = ${questionId}))) * 1000)::int as ms`)
    if (rows[0]) return { ms: Number(rows[0].ms) }
    const [mine] = (
      await this.db.execute<{ choice: number | null; ms: number; open: boolean }>(sql`
        select a.choice, (extract(epoch from (a.answered_at - q.opens_at)) * 1000)::int as ms,
          (q.voided_at is null and q.judged_at is null and q.opens_at <= clock_timestamp() and q.closes_at > clock_timestamp()) as open
        from games.trivia_answers a join games.trivia_questions q on q.id = a.question_id
        where a.question_id = ${questionId} and a.member_id = ${memberId}`)
    ).rows
    // The same choice again while it is open changes nothing, and keeps its time.
    if (mine && mine.open && question.kind === 'choice' && mine.choice !== null && Number(mine.choice) === choice) return { ms: Number(mine.ms) }
    if (mine && question.kind !== 'choice') throw new TriviaError('answered', 'You have answered this one already.')
    throw new TriviaError('closed', 'Time is up for this question.')
  }

  /** Judges every question whose time is up and that nobody has judged yet, then posts their answers. Safe in any number of processes at once. */
  async judgeDue(roundId?: string): Promise<number> {
    const judged = await this.judgeAll(roundId)
    await this.postReveals(judged)
    return judged.length
  }

  /**
   * Judges what is due in a round for the long-poll. Every request that finds a question due
   * while a pass is under way shares that pass, so a question closing on 2,000 waiting pages is
   * judged once, not tried 2,000 times. The pass ends when the judging commits: The Arbiter's
   * update follows without holding the pages back.
   */
  judgeRound(roundId: string): Promise<void> {
    let running = this.judging.get(roundId)
    if (!running) {
      running = this.judgeAll(roundId)
        .then((judged) => void this.postReveals(judged))
        .finally(() => this.judging.delete(roundId))
      this.judging.set(roundId, running)
    }
    return running
  }

  /** Judges the questions that are due, one transaction each, and returns their ids. */
  private async judgeAll(roundId?: string): Promise<string[]> {
    const judged: string[] = []
    for (;;) {
      const done = await this.db.transaction(async (tx) => {
        const { rows } = await tx.execute<{ id: string }>(sql`
          select id from games.trivia_questions
          where judged_at is null and voided_at is null and closes_at <= clock_timestamp()
            ${roundId ? sql`and round_id = ${roundId}` : sql``}
          order by closes_at limit 1 for update skip locked`)
        if (!rows[0]) return null
        return this.judge(tx, rows[0].id)
      })
      if (!done) return judged
      judged.push(done)
    }
  }

  private async postReveals(questionIds: string[]): Promise<void> {
    for (const id of questionIds) {
      await this.postReveal(id).catch((err) => this.logger.warn(`posting the answer to question ${id}: ${(err as Error).message}`))
    }
  }

  /** Marks every answer right or wrong, works out the first three and the points, and moves the round on. */
  private async judge(tx: Tx, questionId: string): Promise<string> {
    const [q] = await tx.select().from(triviaQuestions).where(eq(triviaQuestions.id, questionId))
    await this.score(tx, q!)
    await tx.update(triviaQuestions).set({ judgedAt: await this.dbNow(tx) }).where(eq(triviaQuestions.id, questionId))
    const [round] = await tx.select().from(triviaRounds).where(eq(triviaRounds.id, q!.roundId)).for('update')
    const [next] = await tx
      .select({ id: triviaQuestions.id })
      .from(triviaQuestions)
      .where(and(eq(triviaQuestions.roundId, q!.roundId), sql`opens_at is null and voided_at is null`))
      .orderBy(asc(triviaQuestions.position))
      .limit(1)
    if (!next) {
      await tx.update(triviaRounds).set({ status: 'reviewing', endedAt: await this.dbNow(tx), version: sql`${triviaRounds.version} + 1` }).where(eq(triviaRounds.id, q!.roundId))
    } else {
      if (round!.autoAdvance && round!.status === 'live') await this.schedule(tx, next.id, REVEAL_MS + COUNTDOWN_MS, round!.secondsPerQuestion)
      await tx.update(triviaRounds).set({ version: sql`${triviaRounds.version} + 1`, ...(round!.autoAdvance ? { activeAt: new Date() } : {}) }).where(eq(triviaRounds.id, q!.roundId))
    }
    await notifyRound(tx, q!.roundId)
    return questionId
  }

  /** (Re)works out a judged or closing question's right answers, places, points and firsts from what is accepted now. */
  private async score(tx: Tx, q: QuestionRow): Promise<void> {
    const { rows } = await tx.execute<{ member_id: string; choice: number | null; normalised: string | null; accepted_by: string | null; answered_at: Date | string; seq: number }>(sql`
      select member_id, choice, normalised, accepted_by, answered_at, seq from games.trivia_answers where question_id = ${q.id}`)
    const judged = rows.map((a) => ({
      memberId: a.member_id,
      correct: q.voidedAt ? false : q.kind === 'choice' ? a.choice === q.correctChoice : Boolean(a.accepted_by) || matches(a.normalised ?? '', q.accepted ?? []),
      answeredAt: new Date(a.answered_at),
      seq: Number(a.seq),
    }))
    const places = placesOf(judged)
    // One statement for every answer: pages wait for this commit, and 2,000 updates one by one took seconds.
    if (judged.length) {
      const place = judged.map((a) => places.get(a.memberId) ?? null)
      await tx.execute(sql`
        update games.trivia_answers a set correct = v.correct, place = v.place, points = v.points
        from unnest(${sql.param(judged.map((x) => x.memberId))}::uuid[], ${sql.param(judged.map((x) => x.correct))}::boolean[],
                    ${sql.param(place)}::int[], ${sql.param(judged.map((x, i) => pointsFor(x.correct, place[i] ?? null)))}::int[]) as v(member_id, correct, place, points)
        where a.question_id = ${q.id} and a.member_id = v.member_id`)
    }
    const firsts = [...places]
      .sort((x, y) => x[1] - y[1])
      .slice(0, 3)
      .map(([memberId]) => ({ memberId, ms: judged.find((a) => a.memberId === memberId)!.answeredAt.getTime() - (q.opensAt?.getTime() ?? 0) }))
    await tx
      .update(triviaQuestions)
      .set({ firsts, answered: judged.length, rightCount: places.size })
      .where(eq(triviaQuestions.id, q.id))
  }

  /**
   * The Arbiter's update to the thread's story once a question closes: the question, the
   * answer, and how many got it. Question by question, the story shows how the round went,
   * each question's talk goes under its own answer, and the story's followers are told of each.
   */
  private async postReveal(questionId: string): Promise<void> {
    const [q] = await this.db.select().from(triviaQuestions).where(eq(triviaQuestions.id, questionId))
    if (!q || q.revealPostId || q.voidedAt) return
    const [round] = await this.db.select().from(triviaRounds).where(eq(triviaRounds.id, q.roundId))
    if (!round?.threadPostId) return
    const [{ n }] = (await this.db.execute<{ n: number }>(sql`select count(*)::int as n from games.trivia_questions where round_id = ${round.id}`)).rows as [{ n: number }]
    const answer = q.kind === 'choice' ? q.choices![q.correctChoice!]! : q.accepted![0]!
    const also = q.kind === 'typed' ? q.accepted!.slice(1, 4) : []
    const text = [
      `Question ${q.position} of ${n}: ${q.prompt}`,
      `Answer: ${answer}${also.length ? ` (also accepted: ${also.join(', ')})` : ''}`,
      ...(q.explanation ? [q.explanation] : []),
      `${q.rightCount} of ${q.answered} got it right.`,
    ].join('\n\n')
    await this.posts.create(ARBITER_ID, text, {
      storyOf: round.threadPostId,
      alongside: async (tx, postId) => {
        await tx.update(triviaQuestions).set({ revealPostId: postId }).where(eq(triviaQuestions.id, q.id))
        // The picture goes on the update, so the talk under it shows what was asked. From
        // here on it is that post's: reported, removed or erased with it, like any post's.
        if (q.imageId) {
          await tx
            .update(media)
            .set({ postId, position: 0, alt: q.imageAlt })
            .where(and(eq(media.id, q.imageId), eq(media.kind, 'post_image'), eq(media.status, 'ready'), isNull(media.postId)))
        }
      },
    })
  }

  /** The host accepts a spelling the matcher did not: every answer that reads the same becomes right, and the points are worked out again. */
  async accept(memberId: string, roundId: string, questionId: string, normalisedGroup: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      const round = await this.ownRound(tx, memberId, roundId, true)
      if (round.status === 'published' || round.status === 'cancelled') throw new TriviaError('not_editable', 'The results are already out.')
      const [q] = await tx.select().from(triviaQuestions).where(and(eq(triviaQuestions.id, questionId), eq(triviaQuestions.roundId, roundId))).for('update')
      if (!q || q.kind !== 'typed' || !q.judgedAt || q.voidedAt) throw new TriviaError('invalid', 'Only a judged typed question takes more answers.')
      const { rows } = await tx.execute<{ text: string }>(sql`
        update games.trivia_answers set accepted_by = ${memberId}
        where question_id = ${questionId} and normalised = ${normalisedGroup}
        returning text`)
      if (!rows.length) throw new TriviaError('not_found', 'Nobody gave that answer.')
      const spelling = rows[0]!.text
      const accepted = q.accepted!.some((a) => normalise(a) === normalisedGroup) ? q.accepted! : [...q.accepted!, spelling].slice(0, ACCEPTED_MAX + 5)
      await tx.update(triviaQuestions).set({ accepted }).where(eq(triviaQuestions.id, questionId))
      await this.score(tx, { ...q, accepted })
      await tx.update(triviaRounds).set({ activeAt: new Date(), version: sql`${triviaRounds.version} + 1` }).where(eq(triviaRounds.id, roundId))
      await notifyRound(tx, roundId)
    })
  }

  /** A bad question: nobody scores from it. One still open closes now. */
  async void(memberId: string, roundId: string, questionId: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      const round = await this.ownRound(tx, memberId, roundId, true)
      if (round.status === 'published' || round.status === 'cancelled') throw new TriviaError('not_editable', 'The results are already out.')
      const [q] = await tx.select().from(triviaQuestions).where(and(eq(triviaQuestions.id, questionId), eq(triviaQuestions.roundId, roundId))).for('update')
      if (!q) throw new TriviaError('not_found', 'There is no such question.')
      if (q.voidedAt) return
      const now = await this.dbNow(tx)
      await tx.update(triviaQuestions).set({ voidedAt: now, judgedAt: q.judgedAt ?? now, firsts: [] }).where(eq(triviaQuestions.id, questionId))
      await tx.execute(sql`update games.trivia_answers set correct = false, place = null, points = 0 where question_id = ${questionId}`)
      const [left] = (await tx.execute<{ n: number }>(sql`
        select count(*)::int as n from games.trivia_questions where round_id = ${roundId} and voided_at is null and judged_at is null`)).rows
      const ended = round.status === 'live' && (left?.n ?? 0) === 0
      await tx
        .update(triviaRounds)
        .set({ activeAt: new Date(), version: sql`${triviaRounds.version} + 1`, ...(ended ? { status: 'reviewing', endedAt: now } : {}) })
        .where(eq(triviaRounds.id, roundId))
      await notifyRound(tx, roundId)
    })
  }

  /** Ends a round early: questions not yet asked are dropped, one still open closes now. */
  async end(memberId: string, roundId: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      const round = await this.ownRound(tx, memberId, roundId, true)
      if (round.status !== 'live' && round.status !== 'scheduled') throw new TriviaError('not_editable', 'This round is not running.')
      await this.close(tx, round)
      await notifyRound(tx, roundId)
    })
    await this.judgeDue(roundId)
  }

  private async close(tx: Tx, round: RoundRow): Promise<void> {
    // Not yet open (counting down, or never asked): dropped. Open now: closes now and is judged as usual.
    await tx.execute(sql`
      update games.trivia_questions set voided_at = clock_timestamp(), judged_at = clock_timestamp(), opens_at = null, closes_at = null
      where round_id = ${round.id} and judged_at is null and voided_at is null and (opens_at is null or opens_at > clock_timestamp())`)
    await tx.execute(sql`
      update games.trivia_questions set closes_at = greatest(clock_timestamp(), opens_at + interval '1 millisecond')
      where round_id = ${round.id} and judged_at is null and voided_at is null and opens_at <= clock_timestamp() and closes_at > clock_timestamp()`)
    const [open] = (await tx.execute(sql`
      select 1 from games.trivia_questions where round_id = ${round.id} and judged_at is null and voided_at is null`)).rows
    await tx
      .update(triviaRounds)
      .set({ ...(open ? {} : { status: 'reviewing' }), endedAt: await this.dbNow(tx), activeAt: new Date(), version: sql`${triviaRounds.version} + 1` })
      .where(eq(triviaRounds.id, round.id))
  }

  /**
   * The results: places, points into the season, Game Score XP, and The Arbiter's
   * update to the thread with the top ten and who was first on each question. Once only.
   */
  async publishResults(memberId: string | null, roundId: string): Promise<void> {
    if (memberId) await this.ownRound(this.db, memberId, roundId)
    await this.judgeDue(roundId)
    const published = await this.db.transaction(async (tx) => {
      const { rows } = await tx.execute<RoundRow & { id: string }>(sql`
        select * from games.trivia_rounds where id = ${roundId} and status = 'reviewing' for update skip locked`)
      if (!rows[0]) return false
      const [left] = (await tx.execute(sql`select 1 from games.trivia_questions where round_id = ${roundId} and judged_at is null and voided_at is null`)).rows
      if (left) throw new TriviaError('busy', 'A question is still being judged. Try again in a moment.')
      const now = await this.dbNow(tx)
      const { rows: totals } = await tx.execute<{ member_id: string; points: number; right: number; firsts: number; time_ms: number }>(sql`
        select a.member_id, sum(a.points)::int as points, count(*) filter (where a.correct)::int as right,
               count(*) filter (where a.place = 1)::int as firsts,
               coalesce(sum(extract(epoch from (a.answered_at - q.opens_at)) * 1000) filter (where a.correct), 0)::int as time_ms
        from games.trivia_answers a join games.trivia_questions q on q.id = a.question_id
        where a.round_id = ${roundId} and q.voided_at is null
        group by a.member_id`)
      const places = roundPlaces(totals.map((t) => ({ memberId: t.member_id, points: Number(t.points), timeMs: Number(t.time_ms) })))
      const season = await ensureSeason(tx, now)
      for (const t of totals) {
        await tx.execute(sql`
          insert into games.trivia_results (round_id, member_id, points, right_count, firsts, time_ms, place)
          values (${roundId}, ${t.member_id}, ${t.points}::int, ${t.right}::int, ${t.firsts}::int, ${t.time_ms}::int, ${places.get(t.member_id)!}::int)
          on conflict do nothing`)
        await tx.execute(sql`
          insert into games.game_profiles (member_id, game, stats, created_at, updated_at)
          values (${t.member_id}, 'trivia', jsonb_build_object('rounds', 1, 'right', ${t.right}::int, 'firsts', ${t.firsts}::int, 'points', ${t.points}::int), ${now}, ${now})
          on conflict (member_id, game) do update set
            stats = games.game_profiles.stats || jsonb_build_object(
              'rounds', coalesce((games.game_profiles.stats->>'rounds')::int, 0) + 1,
              'right', coalesce((games.game_profiles.stats->>'right')::int, 0) + ${t.right}::int,
              'firsts', coalesce((games.game_profiles.stats->>'firsts')::int, 0) + ${t.firsts}::int,
              'points', coalesce((games.game_profiles.stats->>'points')::int, 0) + ${t.points}::int),
            updated_at = ${now}`)
        await tx.execute(sql`
          insert into games.season_scores (season_id, member_id, game, points, updated_at)
          values (${season.id}, ${t.member_id}, 'trivia', ${t.points}::int, ${now})
          on conflict (season_id, member_id, game) do update set
            points = games.season_scores.points + excluded.points,
            updated_at = case when excluded.points > 0 then excluded.updated_at else games.season_scores.updated_at end`)
      }
      await recordEvents(
        tx,
        totals.map((t) => ({
          game: 'trivia',
          kind: 'trivia_round_played',
          memberId: t.member_id,
          data: { round: roundId, points: Number(t.points), right: Number(t.right), firsts: Number(t.firsts), place: places.get(t.member_id) },
          createdAt: now,
        })),
      )
      await tx.update(triviaRounds).set({ status: 'published', publishedAt: now, version: sql`${triviaRounds.version} + 1` }).where(eq(triviaRounds.id, roundId))
      await notifyRound(tx, roundId)
      return true
    })
    if (published) await this.postResults(roundId).catch((err) => this.logger.warn(`posting round ${roundId}'s results: ${(err as Error).message}`))
  }

  /** The Arbiter's results, an update to the round's thread: the top ten, then a reply under it with the first right answer on each question and its time. Names, not @handles. */
  private async postResults(roundId: string): Promise<void> {
    const [round] = await this.db.select().from(triviaRounds).where(eq(triviaRounds.id, roundId))
    if (!round) return
    const { rows: top } = await this.db.execute<{ place: number; points: number; handle: string; display_name: string | null; active: boolean; minor: boolean }>(sql`
      select r.place, r.points, m.handle, m.display_name, (m.active and m.deleted_at is null) as active, ${isMinor(sql`m.id`)} as minor
      from games.trivia_results r join members m on m.id = r.member_id
      where r.round_id = ${roundId} and r.place <= ${RESULT_TOP}
      order by r.place, m.handle`)
    const [{ n }] = (await this.db.execute<{ n: number }>(sql`select count(*)::int as n from games.trivia_results where round_id = ${roundId}`)).rows as [{ n: number }]
    const results = top.length
      ? [
          `${round.title}: the results.`,
          top.map((r) => `${r.place}. ${publicName(r)} · ${r.points} ${r.points === 1 ? 'point' : 'points'}`).join('\n'),
          `${n} ${n === 1 ? 'member' : 'members'} played. Every question and answer: ${this.link(roundId)}`,
        ].join('\n\n')
      : `${round.title} is over. Nobody answered this time.`
    const { rows: firsts } = await this.db.execute<{ position: number; ms: number; handle: string; display_name: string | null; active: boolean; minor: boolean }>(sql`
      select q.position, (extract(epoch from (a.answered_at - q.opens_at)) * 1000)::int as ms,
             m.handle, m.display_name, (m.active and m.deleted_at is null) as active, ${isMinor(sql`m.id`)} as minor
      from games.trivia_questions q
      join games.trivia_answers a on a.question_id = q.id and a.place = 1
      join members m on m.id = a.member_id
      where q.round_id = ${roundId} and q.voided_at is null
      order by q.position`)
    // An update to the thread's story (docs/adr/0024): a reply would reach nobody's
    // feed, while an update brings the round back to the top of them, under its
    // announcement, and tells the story's followers. A thread taken down or never
    // posted leaves the results a post of their own.
    const alone = async () => this.posts.create(ARBITER_ID, results, { communitySlug: await this.postingSlug(round), anyMember: true })
    const posted = round.threadPostId
      ? await this.posts.create(ARBITER_ID, results, { storyOf: round.threadPostId }).catch((err) => {
          if (err instanceof StoryNotFoundError) return alone()
          throw err
        })
      : await alone()
    // The round already reads as published; pages still open look once more for this post.
    await this.db.update(triviaRounds).set({ resultPostId: posted.id, version: sql`${triviaRounds.version} + 1` }).where(eq(triviaRounds.id, roundId))
    await notifyRound(this.db, roundId)
    if (firsts.length) {
      const lines = firsts.map((f) => `Q${f.position}: ${publicName(f)}, ${seconds(Number(f.ms))}`)
      // A post holds 1,000 characters: the list stops short of that.
      let text = 'First right answer on each question:\n'
      for (const line of lines) {
        if (text.length + line.length + 1 > 950) break
        text += `\n${line}`
      }
      // Under the results, where talk about them goes.
      await this.posts.create(ARBITER_ID, text, { replyTo: posted.id })
    }
  }

  /**
   * The background work, once a minute (and on start): judges what is due, ends
   * rounds whose host has gone quiet, and publishes results nobody published.
   * Does nothing while Trivia is off for everyone.
   */
  async tick(): Promise<void> {
    if (!(await this.flags.onForAnyone('trivia'))) return
    await this.judgeDue()
    const now = await this.dbNow()
    const { rows: idle } = await this.db.execute<{ id: string }>(sql`
      select r.id from games.trivia_rounds r
      where r.status = 'live' and r.active_at < ${new Date(now.getTime() - IDLE_MS)}
        and not exists(select 1 from games.trivia_questions q where q.round_id = r.id and q.opens_at is not null and q.judged_at is null and q.voided_at is null)`)
    for (const { id } of idle) {
      await this.db.transaction(async (tx) => {
        const [round] = await tx.select().from(triviaRounds).where(eq(triviaRounds.id, id)).for('update', { skipLocked: true })
        if (round?.status === 'live') {
          await this.close(tx, round)
          await notifyRound(tx, id)
        }
      })
    }
    await this.judgeDue()
    const { rows: due } = await this.db.execute<{ id: string }>(sql`
      select id from games.trivia_rounds where status = 'reviewing' and ended_at < ${new Date(now.getTime() - REVIEW_MS)}`)
    for (const { id } of due) await this.publishResults(null, id).catch((err) => this.logger.warn(`publishing round ${id}: ${(err as Error).message}`))
  }

  // --- What members see ------------------------------------------------------------

  /**
   * Whether the viewer may see a round: not a draft, no block either way with its host, and
   * not in an adult-only community unless the viewer counts as an adult (ADR 0020, question 8).
   */
  async visible(viewerId: string, round: Pick<RoundRow, 'hostId' | 'status' | 'communityId'>): Promise<boolean> {
    if (round.hostId === viewerId) return true
    if (round.status === 'draft') return false
    const { rows } = await this.db.execute<{ seen: boolean }>(sql`
      select not ${blockedEitherWay(viewerId, round.hostId)} and ${roundOpenTo(viewerId, round.communityId)} as seen`)
    return Boolean(rows[0]?.seen)
  }

  private person(r: { handle: string; display_name: string | null; avatar_media_id: string | null }): Person {
    return { handle: r.handle, displayName: r.display_name, avatar: avatarPath(r.avatar_media_id) }
  }

  /**
   * Rounds live now, coming up and recently over; the ones the viewer runs as a host (their own,
   * and as a community moderator every round in their communities); whether they may host, and where.
   */
  async list(viewerId: string): Promise<{ live: RoundCard[]; upcoming: RoundCard[]; recent: RoundCard[]; hosting: RoundCard[]; mayHost: boolean; hostsIn: HostsIn }> {
    const rights = await this.hostRights(viewerId)
    const cards = async (where: ReturnType<typeof sql>, order: ReturnType<typeof sql>, limit: number) => {
      const { rows } = await this.db.execute<{
        id: string
        title: string
        status: string
        starts_at: Date | string
        seconds_per_question: number
        questions: number
        players: number
        your_place: number | null
        handle: string
        display_name: string | null
        avatar_media_id: string | null
        community_slug: string | null
        community_name: string | null
      }>(sql`
        select r.id, r.title, r.status, r.starts_at, r.seconds_per_question,
          (select count(*)::int from games.trivia_questions q where q.round_id = r.id and q.voided_at is null) as questions,
          (select count(distinct a.member_id)::int from games.trivia_answers a where a.round_id = r.id) as players,
          (select place from games.trivia_results x where x.round_id = r.id and x.member_id = ${viewerId}) as your_place,
          m.handle, m.display_name, m.avatar_media_id, c.slug as community_slug, c.name as community_name
        from games.trivia_rounds r join members m on m.id = r.host_id left join communities c on c.id = r.community_id
        where ${where} and not ${blockedEitherWay(viewerId, sql`r.host_id`)} and ${communityOpenTo(viewerId, sql`coalesce(c.adult_only, false)`)}
        order by ${order} limit ${limit}`)
      return rows.map(
        (r): RoundCard => ({
          id: r.id,
          title: r.title,
          status: r.status,
          startsAt: new Date(r.starts_at),
          questions: Number(r.questions),
          secondsPerQuestion: r.seconds_per_question,
          host: this.person(r),
          community: r.community_slug ? { slug: r.community_slug, name: r.community_name! } : null,
          players: Number(r.players),
          yourPlace: r.your_place,
        }),
      )
    }
    // A site moderator may run every round, but lists their own; a community moderator lists every
    // round in the communities they moderate. Someone who may no longer host lists none.
    const theirs = [
      ...(rights.anywhere ? [sql`r.host_id = ${viewerId}`] : []),
      ...(rights.communities.length ? [sql`r.community_id in (${sql.join(rights.communities.map((c) => sql`${c.id}`), sql`, `)})`] : []),
      ...(rights.gameNight ? [sql`r.community_id is null`] : []),
    ]
    const [live, upcoming, recent, hosting] = await Promise.all([
      cards(sql`r.status in ('live', 'reviewing')`, sql`r.starts_at`, 20),
      cards(sql`r.status = 'scheduled'`, sql`r.starts_at`, 20),
      cards(sql`r.status = 'published'`, sql`r.published_at desc`, 10),
      theirs.length
        ? cards(sql`(${sql.join(theirs, sql` or `)}) and r.status in ('draft', 'scheduled', 'live', 'reviewing')`, sql`r.starts_at`, 30)
        : Promise.resolve([]),
    ])
    return { live, upcoming, recent, hosting, mayHost: hostsAnywhere(rights), hostsIn: hostsInOf(rights) }
  }

  /**
   * A round as a player sees it now: never a question before it opens, never an answer before it
   * closes. The part every player sees alike is read once per version of the round and kept
   * (`sharedAt`); each request reads only the player's own part, in one statement: their answers,
   * their blocks and the database's clock. Before the first question, the waiting room too; with
   * `here`, this request says the player is in it (once per long-poll).
   */
  async view(viewerId: string, roundId: string, here = false): Promise<RoundView | null> {
    for (let tries = 1; ; tries++) {
      const me = await this.viewerPart(viewerId, roundId)
      // Not a draft, but to its host; no block either way with the host; and adults only in an adult-only community.
      if (!me || (me.hostId !== viewerId && (me.status === 'draft' || me.blocks.has(me.hostId) || !me.open))) return null
      const shared = await this.sharedAt(roundId, me.version)
      if (!shared) return null
      // Both parts must be of one version. If the round changed between the two reads (a question
      // judged, say), this player's answers are read again, or a right answer could show as wrong.
      if (shared.version !== me.version && tries < 3) continue
      // Whoever may run the round sees its answers, so watches: a site moderator, or a moderator of
      // the round's community, who is an adult: the rule hostRights reads, from this one statement.
      const moderates = Boolean(me.active) && (me.role === 'moderator' || me.communityRole === 'moderator')
      const runs = moderates && isAdultFor(await ageStatusOf(this.db, viewerId), 'trivia_host')
      const canAnswer = me.hostId !== viewerId && !runs
      const view = this.compose(shared, me, viewerId, canAnswer, runs)
      if (view.status === 'scheduled') {
        // Hosts never play, so they are never in it; they see who is.
        view.lobby = await this.lobby.of(roundId, { id: viewerId, plays: canAnswer, self: me.self, blocks: me.blocks, mutes: me.mutes }, here)
      }
      return view
    }
  }

  /** The member closed the round's page or screen: they leave its waiting room. */
  async leave(memberId: string, roundId: string): Promise<void> {
    await this.lobby.leave(roundId, memberId)
  }

  /**
   * Drops this process's copy of a round's shared part (every round's, with no id). Each change
   * this service makes moves the round's version on, which is all the copy needs; this is for
   * changes made around the service, as tests do when they move a question's times by hand.
   */
  forget(roundId?: string): void {
    if (roundId) this.kept.delete(roundId)
    else this.kept.clear()
  }

  /** The player's own part of the view, in one statement. Null if there is no such round. */
  private async viewerPart(viewerId: string, roundId: string): Promise<ViewerPart | null> {
    const { rows } = await this.db.execute<{
      version: number
      status: string
      host_id: string
      now: Date | string
      role: string | null
      community_role: string | null
      open: boolean
      active: boolean | null
      handle: string | null
      display_name: string | null
      avatar_media_id: string | null
      blocks: string[]
      mutes: string[]
      mine: MyAnswer[]
    }>(sql`
      select r.version, r.status, r.host_id, clock_timestamp() as now, m.role, m.active, m.handle, m.display_name, m.avatar_media_id,
        (select cm.role from community_memberships cm join communities hc on hc.id = cm.community_id and hc.active
          where cm.member_id = ${viewerId}
            and cm.community_id = coalesce(r.community_id, (select gn.id from communities gn where gn.slug = ${GAME_NIGHT_SLUG}))) as community_role,
        ${roundOpenTo(viewerId, sql`r.community_id`)} as open,
        array(select (case when bl.blocker_id = ${viewerId} then bl.blocked_id else bl.blocker_id end)::text
              from blocks bl where bl.blocker_id = ${viewerId} or bl.blocked_id = ${viewerId}) as blocks,
        array(select mu.muted_id::text from mutes mu where mu.muter_id = ${viewerId}) as mutes,
        coalesce((
          select json_agg(json_build_object('question_id', a.question_id, 'choice', a.choice, 'text', a.text, 'correct', a.correct,
            'points', a.points, 'place', a.place, 'ms', (extract(epoch from (a.answered_at - q.opens_at)) * 1000)::int))
          from games.trivia_answers a join games.trivia_questions q on q.id = a.question_id
          where a.round_id = r.id and a.member_id = ${viewerId}), '[]') as mine
      from games.trivia_rounds r left join members m on m.id = ${viewerId}
      where r.id = ${roundId}`)
    const row = rows[0]
    if (!row) return null
    return {
      version: Number(row.version),
      status: row.status,
      hostId: row.host_id,
      now: new Date(row.now),
      role: row.role,
      communityRole: row.community_role,
      active: row.active,
      open: row.open,
      blocks: new Set(row.blocks),
      mutes: new Set(row.mutes),
      self: row.handle ? this.person({ handle: row.handle, display_name: row.display_name, avatar_media_id: row.avatar_media_id }) : null,
      mine: new Map(row.mine.map((a) => [a.question_id, a])),
    }
  }

  /**
   * The round's shared part at `version` or newer. A copy kept from an earlier request is used
   * while it is that new and under SHARED_MAX_AGE_MS old; otherwise one read is made, and every
   * request arriving meanwhile waits for that read instead of making its own.
   */
  private async sharedAt(roundId: string, version: number): Promise<SharedRound | null> {
    for (;;) {
      const kept = this.kept.get(roundId)
      if (kept && kept.version >= version && performance.now() - kept.at <= SHARED_MAX_AGE_MS) return kept
      let loading = this.loading.get(roundId)
      if (!loading) {
        loading = this.loadShared(roundId)
          .then((shared) => {
            if (shared) this.keep(roundId, shared)
            else this.kept.delete(roundId)
            return shared
          })
          .finally(() => this.loading.delete(roundId))
        this.loading.set(roundId, loading)
      }
      const shared = await loading
      // A read that began before this version committed is too old: the next one begins after it did.
      if (!shared || shared.version >= version) return shared
    }
  }

  private keep(roundId: string, shared: SharedRound) {
    this.kept.set(roundId, shared)
    // Rounds nobody has looked at for a minute are let go.
    for (const [id, old] of this.kept) if (shared.at - old.at > 60_000) this.kept.delete(id)
  }

  /** Reads what every player of the round sees alike, in one snapshot, so its version describes all of it. */
  private async loadShared(roundId: string): Promise<SharedRound | null> {
    const at = performance.now()
    return this.db.transaction(
      async (tx) => {
        const [round] = await tx.select().from(triviaRounds).where(eq(triviaRounds.id, roundId))
        if (!round) return null
        const [host] = (await tx.execute<PersonRow>(sql`select handle, display_name, avatar_media_id from members where id = ${round.hostId}`)).rows
        const community = round.communityId
          ? (await tx.select({ slug: communities.slug, name: communities.name }).from(communities).where(eq(communities.id, round.communityId)))[0] ?? null
          : null
        const questions = await tx.select().from(triviaQuestions).where(eq(triviaQuestions.roundId, roundId)).orderBy(asc(triviaQuestions.position))
        const pictures = await this.pictures(questions, tx)
        const lastQ = questions.filter((q) => q.judgedAt && (!q.voidedAt || q.opensAt)).sort((a, b) => b.position - a.position)[0]
        const final = round.status === 'published'
        // Everyone's standing; each player's blocks are taken out per request (`standings`).
        const { rows } = await tx.execute<PersonRow & { member_id: string; points: number; place: number | null }>(
          final
            ? sql`
              select r.member_id, r.points, r.place, m.handle, m.display_name, m.avatar_media_id
              from games.trivia_results r join members m on m.id = r.member_id
              where r.round_id = ${roundId} and m.active and m.deleted_at is null
              order by r.place, r.time_ms, m.handle`
            : sql`
              select a.member_id, sum(a.points)::int as points, null::int as place, m.handle, m.display_name, m.avatar_media_id
              from games.trivia_answers a join members m on m.id = a.member_id
              where a.round_id = ${roundId} and a.correct is not null and m.active and m.deleted_at is null
              group by a.member_id, m.handle, m.display_name, m.avatar_media_id
              order by points desc, m.handle`,
        )
        // Published places come from the results (ties on points broken by time).
        const places = final ? rows.map((r) => Number(r.place)) : livePlaces(rows.map((r) => ({ points: Number(r.points) })))
        const board = rows.map((r, i): BoardLine => ({ memberId: r.member_id, person: this.person(r), points: Number(r.points), rank: places[i]! }))
        return {
          version: round.version,
          at,
          round,
          host: this.person(host!),
          community,
          questionCount: questions.filter((q) => !q.voidedAt || q.opensAt).length,
          live: questions.find((q) => q.opensAt && !q.judgedAt && !q.voidedAt) ?? null,
          pictures,
          last: lastQ ? await this.revealed(tx, lastQ, lastQ.voidedAt ? null : pictureOf(pictures, lastQ)) : null,
          board,
          lineOf: new Map(board.map((line, i) => [line.memberId, i])),
          final,
        }
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    )
  }

  /** A judged question's answer as everyone sees it: who was first, and how many chose each choice. */
  private async revealed(q: Queries, question: QuestionRow, image: QuestionPicture | null): Promise<NonNullable<SharedRound['last']>> {
    const firstIds = (question.firsts as { memberId: string; ms: number }[]) ?? []
    const people = firstIds.length
      ? (await q.execute<PersonRow & { id: string }>(sql`
          select id, handle, display_name, avatar_media_id from members where id in (${sql.join(firstIds.map((f) => sql`${f.memberId}`), sql`, `)})`)).rows
      : []
    const counts = new Map<number, number>()
    if (question.kind === 'choice' && question.choices) {
      const { rows } = await q.execute<{ choice: number; n: number }>(sql`
        select choice, count(*)::int as n from games.trivia_answers where question_id = ${question.id} group by choice`)
      for (const r of rows) counts.set(r.choice, Number(r.n))
    }
    return {
      question,
      counts,
      reveal: {
        id: question.id,
        position: question.position,
        prompt: question.prompt,
        kind: question.kind as 'choice' | 'typed',
        voided: Boolean(question.voidedAt),
        // Blank once a host's account is erased (their questions are their writing).
        answer: (question.kind === 'choice' ? question.choices?.[question.correctChoice ?? -1] : question.accepted?.[0]) ?? '',
        alsoAccepted: question.kind === 'typed' ? (question.accepted ?? []).slice(1) : [],
        explanation: question.explanation,
        image,
        answered: question.answered,
        rightCount: question.rightCount,
        firsts: firstIds.flatMap((f) => {
          const p = people.find((r) => r.id === f.memberId)
          return p ? [{ ...this.person(p), ms: f.ms }] : []
        }),
      },
    }
  }

  /** One player's view from the round's shared part and their own. */
  private compose(s: SharedRound, me: ViewerPart, viewerId: string, canAnswer: boolean, runs: boolean): RoundView {
    const { round, live } = s
    let current: CurrentQuestion | null = null
    if (live && round.status === 'live') {
      const opened = live.opensAt! <= me.now
      const a = me.mine.get(live.id)
      current = {
        id: live.id,
        position: live.position,
        opensAt: live.opensAt!,
        closesAt: live.closesAt!,
        kind: live.kind as 'choice' | 'typed',
        prompt: opened ? live.prompt : null,
        choices: opened && live.kind === 'choice' ? choiceOrder(live.id, viewerId, live.choices!.length).map((i) => ({ id: i, text: live.choices![i]! })) : null,
        image: opened ? pictureOf(s.pictures, live) : null,
        yourAnswer: a ? { choice: a.choice, text: a.text, ms: Number(a.ms) } : null,
      }
    }

    let last: Reveal | null = null
    if (s.last) {
      const { question: q, reveal: r, counts } = s.last
      const a = me.mine.get(q.id)
      last = {
        id: r.id,
        position: r.position,
        prompt: r.prompt,
        kind: r.kind,
        voided: r.voided,
        answer: r.answer,
        alsoAccepted: r.alsoAccepted,
        explanation: r.explanation,
        choices:
          q.kind === 'choice' && q.choices
            ? choiceOrder(q.id, viewerId, q.choices.length).map((i) => ({ id: i, text: q.choices![i]!, count: counts.get(i) ?? 0, right: i === q.correctChoice }))
            : null,
        image: r.image,
        answered: r.answered,
        rightCount: r.rightCount,
        firsts: r.firsts,
        you: a ? { choice: a.choice, text: a.text, correct: Boolean(a.correct), points: a.points, place: a.place, ms: Number(a.ms) } : null,
      }
    }

    const { top, yours } = this.standings(s, viewerId, me.blocks)
    return {
      id: round.id,
      title: round.title,
      status: round.status,
      startsAt: round.startsAt,
      secondsPerQuestion: round.secondsPerQuestion,
      questions: s.questionCount,
      host: s.host,
      community: s.community,
      threadPostId: round.threadPostId,
      resultPostId: round.resultPostId,
      // The player's version: should the shared part be newer, the page asks again at once.
      version: me.version,
      serverTime: me.now,
      you: { host: round.hostId === viewerId, runs, canAnswer, points: yours?.points ?? 0 },
      current,
      last,
      standings: top,
      yourStanding: yours,
      final: s.final,
      lobby: null,
    }
  }

  /**
   * The top of the board and the player's own line, as they see them: without members blocked
   * either way. While the round is on, the places close up around those left out; once
   * published, they are the published places.
   */
  private standings(s: SharedRound, viewerId: string, blocks: Set<string>): { top: Standing[]; yours: Standing | null } {
    const line = (l: BoardLine, rank: number): Standing => ({ ...l.person, rank, points: l.points, you: l.memberId === viewerId })
    // Most players have blocked nobody on the board, and see its places as they are.
    if (![...blocks].some((id) => s.lineOf.has(id))) {
      const mine = s.lineOf.get(viewerId)
      return { top: s.board.slice(0, STANDINGS_SIZE).map((l) => line(l, l.rank)), yours: mine === undefined ? null : line(s.board[mine]!, s.board[mine]!.rank) }
    }
    const seen = s.board.filter((l) => l.memberId === viewerId || !blocks.has(l.memberId))
    const places = s.final ? seen.map((l) => l.rank) : livePlaces(seen)
    const mine = seen.findIndex((l) => l.memberId === viewerId)
    return { top: seen.slice(0, STANDINGS_SIZE).map((l, i) => line(l, places[i]!)), yours: mine < 0 ? null : line(seen[mine]!, places[mine]!) }
  }

  /** Everything about a round for its host: the questions with their answers, and the wrong typed answers to review. */
  async hostView(memberId: string, roundId: string): Promise<HostView> {
    const rights = await this.hostRights(memberId)
    const round = await this.ownRound(this.db, memberId, roundId, false, rights)
    const now = await this.dbNow()
    const community = round.communityId
      ? (await this.db.select({ slug: communities.slug, name: communities.name }).from(communities).where(eq(communities.id, round.communityId)))[0] ?? null
      : null
    const [host] = await this.db.select({ handle: members.handle }).from(members).where(eq(members.id, round.hostId))
    const questions = await this.db.select().from(triviaQuestions).where(eq(triviaQuestions.roundId, roundId)).orderBy(asc(triviaQuestions.position))
    const { rows: wrong } = await this.db.execute<{ question_id: string; normalised: string; sample: string; n: number; fast: number }>(sql`
      select a.question_id, a.normalised, min(a.text) as sample, count(*)::int as n,
        count(*) filter (where a.answered_at - q.opens_at < interval '600 milliseconds')::int as fast
      from games.trivia_answers a join games.trivia_questions q on q.id = a.question_id
      where a.round_id = ${roundId} and q.kind = 'typed' and q.judged_at is not null and a.correct = false
      group by a.question_id, a.normalised
      order by n desc`)
    const { rows: counts } = await this.db.execute<{ question_id: string; n: number }>(sql`
      select question_id, count(*)::int as n from games.trivia_answers where round_id = ${roundId} group by question_id`)
    const answered = new Map(counts.map((c) => [c.question_id, Number(c.n)]))
    const pictures = await this.pictures(questions)
    return {
      id: round.id,
      title: round.title,
      status: round.status,
      startsAt: round.startsAt,
      secondsPerQuestion: round.secondsPerQuestion,
      autoAdvance: round.autoAdvance,
      community,
      poster: await this.poster(round),
      threadPostId: round.threadPostId,
      version: round.version,
      serverTime: now,
      endedAt: round.endedAt,
      publishesAt: round.status === 'reviewing' && round.endedAt ? new Date(round.endedAt.getTime() + REVIEW_MS) : null,
      hostsIn: hostsInOf(rights),
      host: { handle: host!.handle, you: round.hostId === memberId },
      questions: questions.map((q) => ({
        id: q.id,
        position: q.position,
        kind: q.kind as 'choice' | 'typed',
        prompt: q.prompt,
        choices: q.choices,
        correctChoice: q.correctChoice,
        accepted: q.accepted,
        explanation: q.explanation,
        image: pictures.get(q.id) ?? null,
        opensAt: q.opensAt,
        closesAt: q.closesAt,
        judged: Boolean(q.judgedAt),
        voided: Boolean(q.voidedAt),
        answered: answered.get(q.id) ?? 0,
        rightCount: q.rightCount,
        wrong: wrong.filter((w) => w.question_id === q.id).map((w) => ({ normalised: w.normalised, sample: w.sample, count: Number(w.n), fast: Number(w.fast) })),
      })),
    }
  }

  /**
   * Whether a long-poll should answer now instead of waiting. A new version always does.
   * A question opening by the clock is not a new version, so a page also says which open
   * question it already shows (`has`; '' for none): a request that reaches the server just
   * after a question opened, still showing the countdown, gets the question at once instead
   * of waiting until it closes. Pages that do not say (older apps) wait as before.
   */
  answersNow(view: Pick<RoundView, 'version' | 'status' | 'current' | 'lobby'>, after: number, has?: string, lobby?: number): boolean {
    if (after < 0 || view.version > after || view.status === 'published' || view.status === 'cancelled') return true
    // A page that says which waiting room it shows (`lobby`, its stamp) gets a newer one at once.
    if (lobby !== undefined && view.lobby && view.lobby.stamp !== lobby) return true
    return has !== undefined && view.current?.prompt != null && view.current.id !== has
  }

  /** Whether the question on the page has run out of time and is not judged yet: the long-poll judges it before answering. */
  due(view: Pick<RoundView, 'current' | 'serverTime'>): boolean {
    return view.current != null && view.current.closesAt.getTime() <= view.serverTime.getTime()
  }

  /** The next moment a round changes by the clock alone (a question appears or closes), for the long-poll. */
  nextEdge(view: RoundView): Date | null {
    const c = view.current
    if (!c) return null
    return c.opensAt > view.serverTime ? c.opensAt : c.closesAt
  }
}
