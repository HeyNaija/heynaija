import assert from 'node:assert/strict'
import { gzipSync } from 'node:zlib'
import { test } from 'node:test'
import { DISCOVER_RULES, minuteOf } from './discover.js'
import {
  type Act,
  FIRST_LOOK,
  packSharedRows,
  type Ranked,
  type Reader,
  rank,
  type SharedRanking,
  SharedRankings,
  type SharedRow,
  sharedRanking,
  sharedRowsKey,
  unpackSharedRows,
} from './discover-ranking.js'

// A small seeded random number generator, so a failure can be run again.
function random(seed: number) {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const id = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`

/** A window of posts by a few prolific authors and many occasional ones, as members post. */
function window(rnd: () => number, posts: number, authors: number) {
  const rows: SharedRow[] = []
  const ties = rnd() < 0.3
  for (let n = 0; n < posts; n++) {
    const took = rnd() < 0.7
    rows.push({
      id: id(1_000_000 + n),
      author_id: id(Math.floor(authors * rnd() ** 3)),
      community_id: rnd() < 0.25 ? id(500_000 + Math.floor(rnd() * 5)) : null,
      // Whole hours in some windows, so that scores tie and the IDs decide.
      hours: ties ? Math.floor(rnd() * DISCOVER_RULES.windowHours) : rnd() * DISCOVER_RULES.windowHours,
      points: DISCOVER_RULES.startingPoints + (took ? Math.floor(rnd() ** 4 * 60) + 1 : 0),
      took_part: took,
      minor: false,
    })
  }
  // A few authors are under 18.
  for (const row of rows) if (Number.parseInt(row.author_id.slice(-4), 16) % 97 === 5) row.minor = true
  return rows
}

function reader(rnd: () => number, shared: SharedRanking, authors: number): Reader {
  const pick = (n: number, of: () => string) => new Set(Array.from({ length: n }, of))
  const anyAuthor = () => id(Math.floor(authors * rnd() ** 2))
  const followed = pick(Math.floor(rnd() * 40), anyAuthor)
  const acts: Act[] = []
  for (const member of followed) {
    for (let k = Math.floor(rnd() * 6); k > 0; k--) {
      const i = Math.floor(rnd() * shared.ids.length)
      acts.push({ postId: shared.ids[i]!, memberId: member, action: (['replied', 'quoted', 'reposted'] as const)[k % 3]!, handle: member, displayName: null })
    }
  }
  // Latest first: any order, as long as both rankings get the same one.
  acts.sort(() => rnd() - 0.5)
  return {
    id: anyAuthor(),
    followed,
    joined: pick(Math.floor(rnd() * 3), () => id(500_000 + Math.floor(rnd() * 5))),
    // Some readers block or mute many of the busiest authors.
    hidden: pick(rnd() < 0.2 ? 150 : Math.floor(rnd() * 5), () => id(Math.floor(authors * rnd() ** 4))),
    minorsFollowing: new Set(shared.minorAuthors.filter(() => rnd() < 0.5)),
    acts,
  }
}

/** Discover as ADR 0014 states it: every post in the window scored for the reader. */
function everyPost(shared: SharedRanking, r: Reader | null): Ranked[] {
  const rules = DISCOVER_RULES
  const scored: (Ranked & { author: string })[] = []
  shared.ids.forEach((postId, i) => {
    const author = shared.authors[i]!
    if (r ? author === r.id || r.hidden.has(author) || (shared.minors[i] && !r.minorsFollowing.has(author)) : shared.minors[i]) return
    const acting = (r?.acts ?? []).filter((a) => a.postId === postId && a.memberId !== author)
    const followed = new Set(acting.map((a) => a.memberId)).size
    const followsAuthor = r?.followed.has(author) ?? false
    const community = shared.communities[i]
    const inJoined = !!community && (r?.joined.has(community) ?? false)
    const points =
      shared.points[i]! +
      rules.followedPoints * followed +
      (followsAuthor ? rules.followsAuthorPoints : 0) +
      (inJoined ? rules.joinedCommunityPoints : 0)
    scored.push({ id: postId, author, score: points / shared.ages[i]!, followsAuthor, inJoined, tookPart: !!shared.tookPart[i], followed, via: acting[0] ?? null })
  })
  const order = (a: Ranked, b: Ranked) => b.score - a.score || (a.id < b.id ? 1 : -1)
  const places = new Map<string, number>()
  return scored
    .sort(order)
    .map(({ author, ...row }) => {
      const place = places.get(author) ?? 0
      places.set(author, place + 1)
      return { ...row, score: row.score * rules.authorDecay ** place }
    })
    .sort(order)
    .slice(0, rules.maxPosts)
}

test('ranking the reader’s own interest with the best shared posts gives the same list as ranking every post', () => {
  for (let seed = 1; seed <= 60; seed++) {
    const rnd = random(seed)
    const authors = 50 + Math.floor(rnd() * 3000)
    const shared = sharedRanking(minuteOf(Date.now()), window(rnd, 200 + Math.floor(rnd() * 6000), authors))
    assert.deepEqual(rank(shared, null), everyPost(shared, null), `visitors, seed ${seed}`)
    for (let n = 0; n < 5; n++) {
      const r = reader(rnd, shared, authors)
      assert.deepEqual(rank(shared, r), everyPost(shared, r), `reader ${n}, seed ${seed}`)
    }
  }
})

test('a reader who hides the busiest authors gets a full list from further down', () => {
  const rnd = random(7)
  // One author wrote the best 2,000 posts, so the first look holds a handful of posts once spread out.
  const rows = window(rnd, 3000, 500).map((row, n) => (n < 2000 ? { ...row, author_id: id(1), points: 100_000 } : row))
  const shared = sharedRanking(minuteOf(Date.now()), rows)
  assert.ok(shared.ids.slice(0, FIRST_LOOK).every((_, i) => shared.authors[i] === id(1)))
  const hiding: Reader = { id: id(2), followed: new Set(), joined: new Set(), hidden: new Set([id(1)]), minorsFollowing: new Set(), acts: [] }
  const list = rank(shared, hiding)
  assert.equal(list.length, DISCOVER_RULES.maxPosts)
  assert.deepEqual(list, everyPost(shared, hiding))
})

const ranking = (asOf: string): SharedRanking => sharedRanking(asOf, [])

test('the latest ranking is the current minute’s, or the minute before’s while it is worked out', async () => {
  let now = Date.parse('2026-12-04T12:00:30Z')
  const asked: string[] = []
  let release = () => {}
  const rankings = new SharedRankings(
    (asOf) => {
      asked.push(asOf)
      return asked.length === 1 ? Promise.resolve(ranking(asOf)) : new Promise((done) => (release = () => done(ranking(asOf))))
    },
    () => now,
  )
  // The first waits for its minute.
  assert.equal((await rankings.latest()).asOf, '2026-12-04T12:00:00.000Z')
  assert.equal((await rankings.latest()).asOf, '2026-12-04T12:00:00.000Z')
  // A minute on, the last minute's is served while the new one is worked out, once.
  now += 60_000
  assert.equal((await rankings.latest()).asOf, '2026-12-04T12:00:00.000Z')
  assert.equal((await rankings.latest()).asOf, '2026-12-04T12:00:00.000Z')
  release()
  assert.equal((await rankings.of('2026-12-04T12:01:00.000Z')).asOf, '2026-12-04T12:01:00.000Z')
  assert.equal((await rankings.latest()).asOf, '2026-12-04T12:01:00.000Z')
  assert.deepEqual(asked, ['2026-12-04T12:00:00.000Z', '2026-12-04T12:01:00.000Z'])
  // After a quiet spell, nothing that old is served: the page waits for its minute.
  now += 10 * 60_000
  release = () => {}
  const waiting = rankings.latest()
  release()
  assert.equal((await waiting).asOf, '2026-12-04T12:11:00.000Z')
})

test('older minutes are worked out again one at a time, and only the last few are kept', async () => {
  const now = Date.parse('2026-12-04T12:30:00Z')
  const running = new Set<string>()
  let most = 0
  const asked: string[] = []
  const rankings = new SharedRankings(
    async (asOf) => {
      asked.push(asOf)
      running.add(asOf)
      most = Math.max(most, running.size)
      await new Promise((done) => setTimeout(done, 5))
      running.delete(asOf)
      return ranking(asOf)
    },
    () => now,
    3,
  )
  const minutes = [1, 2, 3, 4, 5].map((m) => minuteOf(now - m * 60_000))
  // Asked twice each, at once: each is worked out once, one at a time.
  const got = await Promise.all([...minutes, ...minutes].map((m) => rankings.of(m)))
  assert.deepEqual(got.map((r) => r.asOf), [...minutes, ...minutes])
  assert.equal(most, 1)
  assert.deepEqual(asked, minutes)
  // Only the last three are kept.
  await rankings.of(minutes[4]!)
  await rankings.of(minutes[0]!)
  assert.deepEqual(asked, [...minutes, minutes[0]])
})

test('a ranking that fails to load is tried again', async () => {
  let fail = true
  const rankings = new SharedRankings(async (asOf) => {
    if (fail) throw new Error('database away')
    return ranking(asOf)
  })
  await assert.rejects(rankings.latest(), /database away/)
  fail = false
  assert.ok(await rankings.latest())
})

test('a minute’s rows read back from another process are the rows worked out, and rank the same', async () => {
  const rnd = random(55)
  const rows = window(rnd, 3_000, 400)
  assert.ok(rows.some((row) => row.community_id === null) && rows.some((row) => row.community_id !== null))
  assert.ok(rows.some((row) => row.minor) && rows.some((row) => !row.took_part))
  const packed = await packSharedRows(rows)
  const back = await unpackSharedRows(packed)
  assert.deepEqual(back, rows)
  const asOf = '2026-12-04T12:00:00.000Z'
  assert.deepEqual(sharedRanking(asOf, back), sharedRanking(asOf, rows))
  // Each author and community is written once, so the rows take far less room than as they are.
  assert.ok(packed.length < Buffer.byteLength(JSON.stringify(rows)) / 4, `${packed.length} bytes`)
  assert.deepEqual(await unpackSharedRows(await packSharedRows([])), [])
})

test('rows kept by another release are refused, not misread', async () => {
  await assert.rejects(unpackSharedRows(gzipSync(JSON.stringify({ format: 0, ids: [] }))), /format 0/)
  // The key names the format and the rules, so a release with other rules keeps its rows apart.
  assert.match(sharedRowsKey('2026-12-04T12:00:00.000Z'), /^hn:discover:rows:1:[0-9a-f]{12}:2026-12-04T12:00:00\.000Z$/)
})
