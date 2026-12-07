import { createHash } from 'node:crypto'
import { promisify } from 'node:util'
import { gunzip, gzip } from 'node:zlib'
import { DISCOVER_RULES, MINUTE_MS, minuteOf } from './discover.js'

// Discover in two parts (ADR 0014, amendment of 4 December 2026). Once a minute,
// the points that are the same for everyone are worked out for every post in the
// window (`SharedRanking`). When a member opens Discover, only their own inputs
// are read (`Reader`), and `rank` adds their points to the shared ones. The
// result is the same list ranking every post for them would give.

type Rules = typeof DISCOVER_RULES

/** One post in Discover's window, as the minute's query reads it. */
export type SharedRow = {
  id: string
  author_id: string
  community_id: string | null
  /** Hours from when it was posted to the moment. */
  hours: number
  /** The points that are the same for everyone: the starting point, people in the conversation, likes and reposts. */
  points: number
  /** Someone took part: a reply or quote by someone other than the author, a like or a repost. */
  took_part: boolean
  /** Its author is under 18, so only the people they follow are shown it (ADR 0020). */
  minor: boolean
}

/** Every post in Discover's window as of one moment, best shared score first. */
export type SharedRanking = {
  asOf: string
  ids: string[]
  authors: string[]
  communities: (string | null)[]
  points: Int32Array
  /** (hours since posted + ageOffsetHours) ^ gravity: what a post's points are divided by. */
  ages: Float64Array
  /** Shared points / age: the score with no reader's points, highest first. */
  scores: Float64Array
  tookPart: Uint8Array
  minors: Uint8Array
  byId: Map<string, number>
  byAuthor: Map<string, number[]>
  byCommunity: Map<string, number[]>
  /** The authors under 18, to ask which of them follow the reader. */
  minorAuthors: string[]
  /** The visitors' list, worked out once per ranking. */
  visitors?: Ranked[]
}

/** A reply, quote or repost by someone the reader follows, up to the moment. */
export type Act = {
  postId: string
  memberId: string
  action: 'replied' | 'quoted' | 'reposted'
  handle: string
  displayName: string | null
}

/** What is the reader's own, read when they open Discover. */
export type Reader = {
  id: string
  /** The people they follow and can see. */
  followed: ReadonlySet<string>
  /** The communities they joined that are still active. */
  joined: ReadonlySet<string>
  /** Authors they blocked or muted, or who blocked them. */
  hidden: ReadonlySet<string>
  /** The authors under 18 who follow them. */
  minorsFollowing: ReadonlySet<string>
  /** What the people they follow replied to, quoted or reposted, latest first. */
  acts: readonly Act[]
}

/** One post in a reader's Discover, with what its reason line needs. */
export type Ranked = {
  id: string
  score: number
  followsAuthor: boolean
  inJoined: boolean
  tookPart: boolean
  /** How many people the reader follows replied, quoted or reposted. */
  followed: number
  /** The latest of them to act. */
  via: Act | null
}

// Discover's order: highest first, ties by ID, highest first.
const byIdDesc = (a: string, b: string) => (a < b ? 1 : a > b ? -1 : 0)

export function sharedRanking(asOf: string, rows: readonly SharedRow[], rules: Rules = DISCOVER_RULES): SharedRanking {
  const scored = rows.map((row) => {
    const age = (row.hours + rules.ageOffsetHours) ** rules.gravity
    return { row, age, score: row.points / age }
  })
  scored.sort((a, b) => b.score - a.score || byIdDesc(a.row.id, b.row.id))
  const n = scored.length
  const ranking: SharedRanking = {
    asOf,
    ids: new Array<string>(n),
    authors: new Array<string>(n),
    communities: new Array<string | null>(n),
    points: new Int32Array(n),
    ages: new Float64Array(n),
    scores: new Float64Array(n),
    tookPart: new Uint8Array(n),
    minors: new Uint8Array(n),
    byId: new Map(),
    byAuthor: new Map(),
    byCommunity: new Map(),
    minorAuthors: [],
  }
  const minorAuthors = new Set<string>()
  scored.forEach(({ row, age, score }, i) => {
    ranking.ids[i] = row.id
    ranking.authors[i] = row.author_id
    ranking.communities[i] = row.community_id
    ranking.points[i] = row.points
    ranking.ages[i] = age
    ranking.scores[i] = score
    ranking.tookPart[i] = row.took_part ? 1 : 0
    ranking.minors[i] = row.minor ? 1 : 0
    ranking.byId.set(row.id, i)
    push(ranking.byAuthor, row.author_id, i)
    if (row.community_id) push(ranking.byCommunity, row.community_id, i)
    if (row.minor) minorAuthors.add(row.author_id)
  })
  ranking.minorAuthors = [...minorAuthors]
  return ranking
}

function push<K, V>(map: Map<K, V[]>, key: K, value: V) {
  const list = map.get(key)
  if (list) list.push(value)
  else map.set(key, [value])
}

/** How many of the shared ranking's best posts are looked at first, besides the reader's own interest. */
export const FIRST_LOOK = 400

/**
 * The reader's Discover (a visitor's when `reader` is null): at most `maxPosts`
 * posts, best first, each scored as ranking every post in the window would
 * score it.
 *
 * A reader's points only ever raise a post, and only the posts by people they
 * follow, in communities they joined, or acted on by people they follow get
 * any. So those are ranked together with the shared ranking's best posts. Every
 * other post scores what it scores for everyone, no more than the first shared
 * score left out. Once the last post kept scores above that, nothing left out can
 * reach the list or change an author's spread, and the list is final; until
 * then, more of the shared ranking is looked at.
 */
export function rank(shared: SharedRanking, reader: Reader | null, rules: Rules = DISCOVER_RULES): Ranked[] {
  const n = shared.ids.length
  const actors = new Map<number, Set<string>>()
  const via = new Map<number, Act>()
  const interest = new Set<number>()
  if (reader) {
    for (const member of reader.followed) for (const i of shared.byAuthor.get(member) ?? []) interest.add(i)
    for (const community of reader.joined) for (const i of shared.byCommunity.get(community) ?? []) interest.add(i)
    for (const act of reader.acts) {
      const i = shared.byId.get(act.postId)
      // The author's own replies are not anyone taking part.
      if (i === undefined || act.memberId === shared.authors[i]) continue
      const who = actors.get(i)
      if (who) who.add(act.memberId)
      else actors.set(i, new Set([act.memberId]))
      if (!via.has(i)) via.set(i, act)
      interest.add(i)
    }
  }

  const shown = (i: number) => {
    const author = shared.authors[i]!
    if (!reader) return !shared.minors[i]
    return author !== reader.id && !reader.hidden.has(author) && (!shared.minors[i] || reader.minorsFollowing.has(author))
  }
  const followsAuthor = (i: number) => reader?.followed.has(shared.authors[i]!) ?? false
  const inJoined = (i: number) => {
    const community = shared.communities[i]
    return community !== null && community !== undefined && (reader?.joined.has(community) ?? false)
  }
  const pointsFor = (i: number) =>
    shared.points[i]! +
    rules.followedPoints * (actors.get(i)?.size ?? 0) +
    (followsAuthor(i) ? rules.followsAuthorPoints : 0) +
    (inJoined(i) ? rules.joinedCommunityPoints : 0)

  for (let k = Math.min(n, FIRST_LOOK); ; k = Math.min(n, k * 4)) {
    const authors = new Map<string, { i: number; score: number }[]>()
    const consider = (i: number) => {
      if (shown(i)) push(authors, shared.authors[i]!, { i, score: reader ? pointsFor(i) / shared.ages[i]! : shared.scores[i]! })
    }
    for (let i = 0; i < k; i++) consider(i)
    for (const i of interest) if (i >= k) consider(i)

    // Each author's posts best first: the second scores authorDecay as much, the third its square.
    const spread: { i: number; score: number }[] = []
    for (const list of authors.values()) {
      list.sort((a, b) => b.score - a.score || byIdDesc(shared.ids[a.i]!, shared.ids[b.i]!))
      list.forEach(({ i, score }, place) => spread.push({ i, score: score * rules.authorDecay ** place }))
    }
    spread.sort((a, b) => b.score - a.score || byIdDesc(shared.ids[a.i]!, shared.ids[b.i]!))
    const top = spread.slice(0, rules.maxPosts)
    const last = top.at(-1)
    if (k === n || (top.length === rules.maxPosts && last!.score > shared.scores[k]!)) {
      return top.map(({ i, score }) => ({
        id: shared.ids[i]!,
        score,
        followsAuthor: followsAuthor(i),
        inJoined: inJoined(i),
        tookPart: shared.tookPart[i] === 1,
        followed: actors.get(i)?.size ?? 0,
        via: via.get(i) ?? null,
      }))
    }
  }
}

/** How many minutes' rankings each API process keeps for later pages and reloads. */
export const RANKINGS_KEPT = 10

// A minute's rows are worked out by one API process and kept in Redis for the
// others (docs/adr/0039, shared-work.ts). The key names the rules, so a release
// with other rules never reads another's points. Raise ROWS_FORMAT when the
// query or the packing below changes.
const ROWS_FORMAT = 1
const rulesTag = createHash('sha256').update(JSON.stringify(DISCOVER_RULES)).digest('hex').slice(0, 12)
/** Where a minute's rows are kept for the other API processes. */
export const sharedRowsKey = (asOf: string) => `hn:discover:rows:${ROWS_FORMAT}:${rulesTag}:${asOf}`
/** As long as any process may still ask for that minute, and one minute more. */
export const SHARED_ROWS_KEPT_MS = (RANKINGS_KEPT + 1) * MINUTE_MS

type PackedRows = {
  format: number
  ids: string[]
  /** Each author once, and for each row the place of its author in `authors`. */
  authors: string[]
  author: number[]
  /** The same for communities; -1 for none. */
  communities: string[]
  community: number[]
  hours: number[]
  points: number[]
  /** 1: someone took part; 2: the author is under 18. */
  flags: number[]
}

const zip = promisify(gzip)
const unzip = promisify(gunzip)

/**
 * A minute's rows, by column, each author and community written once, gzipped:
 * about 1 MB at the load test's size. Numbers go through JSON
 * unchanged, so the ranking read back is the one worked out.
 */
export async function packSharedRows(rows: readonly SharedRow[]): Promise<Buffer> {
  const placeOf = (list: string[], places: Map<string, number>, value: string) => {
    let place = places.get(value)
    if (place === undefined) {
      place = list.length
      list.push(value)
      places.set(value, place)
    }
    return place
  }
  const authors: string[] = []
  const authorPlaces = new Map<string, number>()
  const communities: string[] = []
  const communityPlaces = new Map<string, number>()
  const packed: PackedRows = {
    format: ROWS_FORMAT,
    ids: rows.map((row) => row.id),
    authors,
    author: rows.map((row) => placeOf(authors, authorPlaces, row.author_id)),
    communities,
    community: rows.map((row) => (row.community_id === null ? -1 : placeOf(communities, communityPlaces, row.community_id))),
    hours: rows.map((row) => row.hours),
    points: rows.map((row) => row.points),
    flags: rows.map((row) => (row.took_part ? 1 : 0) | (row.minor ? 2 : 0)),
  }
  return zip(Buffer.from(JSON.stringify(packed)), { level: 1 })
}

export async function unpackSharedRows(data: Buffer): Promise<SharedRow[]> {
  const packed = JSON.parse((await unzip(data)).toString()) as PackedRows
  if (packed.format !== ROWS_FORMAT) throw new Error(`shared Discover rows in format ${packed.format}, not ${ROWS_FORMAT}`)
  return packed.ids.map((id, i) => {
    const community = packed.community[i]!
    return {
      id,
      author_id: packed.authors[packed.author[i]!]!,
      community_id: community < 0 ? null : packed.communities[community]!,
      hours: packed.hours[i]!,
      points: packed.points[i]!,
      took_part: (packed.flags[i]! & 1) === 1,
      minor: (packed.flags[i]! & 2) === 2,
    }
  })
}

/**
 * The shared rankings, one per minute, worked out when first asked for and kept
 * for later pages and reloads. The latest is the current minute's, or while
 * that is being worked out, the minute before's. An older minute no longer kept
 * is worked out again, one at a time, so old or made-up cursors cannot pile the
 * work up.
 */
export class SharedRankings {
  private readonly kept = new Map<string, SharedRanking>()
  private readonly loading = new Map<string, Promise<SharedRanking>>()
  private older: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly load: (asOf: string) => Promise<SharedRanking>,
    /** The clock, so tests can move to the next minute. */
    public now: () => number = Date.now,
    private readonly keep = RANKINGS_KEPT,
  ) {}

  /** The ranking a first page uses. */
  latest(): Promise<SharedRanking> {
    const now = this.now()
    const current = minuteOf(now)
    const ready = this.ready(current)
    if (ready) return Promise.resolve(ready)
    const next = this.start(current)
    const previous = this.ready(minuteOf(now - MINUTE_MS))
    if (!previous) return next
    next.catch(() => {})
    return Promise.resolve(previous)
  }

  /** The ranking as of `asOf`, a minute a page was ranked as of before. */
  of(asOf: string): Promise<SharedRanking> {
    const ready = this.ready(asOf)
    if (ready) return Promise.resolve(ready)
    return this.start(asOf, asOf !== minuteOf(this.now()))
  }

  private ready(asOf: string): SharedRanking | undefined {
    const ranking = this.kept.get(asOf)
    if (ranking) {
      // Most recently used last, so the one used longest ago goes first.
      this.kept.delete(asOf)
      this.kept.set(asOf, ranking)
    }
    return ranking
  }

  /** Works out `asOf`'s ranking, once however many ask; an older minute waits for the older minutes before it. */
  private start(asOf: string, older = false): Promise<SharedRanking> {
    const loading = this.loading.get(asOf)
    if (loading) return loading
    const run = () => this.load(asOf)
    const loaded = older ? this.older.then(run) : run()
    if (older) this.older = loaded.catch(() => {})
    const kept = loaded
      .then((ranking) => {
        this.kept.set(asOf, ranking)
        for (const old of this.kept.keys()) {
          if (this.kept.size <= this.keep) break
          this.kept.delete(old)
        }
        return ranking
      })
      .finally(() => this.loading.delete(asOf))
    this.loading.set(asOf, kept)
    return kept
  }
}
