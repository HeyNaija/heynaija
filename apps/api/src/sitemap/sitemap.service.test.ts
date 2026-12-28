import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, beforeEach, test } from 'node:test'
import { ageAssurances, communities, communityMemberships, gists, members, posts } from '@heynaija/db'
import { eq, inArray } from 'drizzle-orm'
import { CommunitiesService } from '../communities/communities.service.js'
import { PostsService } from '../posts/posts.service.js'
import type { SharedWork } from '../shared-work.js'
import { bornYearsAgo, db, migrate, pool, reset } from '../test-db.js'
import { SitemapService } from './sitemap.service.js'

// The sitemap lists what a signed-out visitor may open and nothing else (docs/adr/0045):
// no post marked sensitive, nothing in a sensitive community, no minor's post or
// profile, nothing deleted or taken down, no suspended member. It pages by key,
// oldest first, and keeps what it worked out for an hour.

const ada = randomUUID() // an adult who posts
const unknown = randomUUID() // posts, no date of birth yet: not treated as a minor
const kid = randomUUID() // 15, posts
const gone = randomUUID() // an adult who posts, then is suspended
const quiet = randomUUID() // an adult with nothing posted
const marked = randomUUID() // an adult whose only post is marked sensitive

const postsService = () => new PostsService(db)

/** Keeps every result for as long as the test runs, as Redis does for the hour. */
function keeping(): SharedWork & { keys: () => string[] } {
  const kept = new Map<string, Buffer>()
  return {
    async once(key, _keepMs, work) {
      const found = kept.get(key)
      if (found) return found
      const made = await work()
      kept.set(key, made)
      return made
    },
    keys: () => [...kept.keys()],
  }
}

before(migrate)
beforeEach(async () => {
  await reset()
  await db.insert(members).values([
    { id: ada, handle: 'ada' },
    { id: unknown, handle: 'unknown' },
    { id: kid, handle: 'kid' },
    { id: gone, handle: 'gone' },
    { id: quiet, handle: 'quiet' },
    { id: marked, handle: 'marked' },
  ])
  await db.insert(ageAssurances).values([
    { memberId: kid, band: 'under_18', method: 'self_declared', birthDate: bornYearsAgo(15) },
    ...[ada, gone, quiet, marked].map((memberId) => ({ memberId, band: '18_plus' as const, method: 'self_declared' as const, birthDate: bornYearsAgo(30) })),
  ])
})
after(() => pool.end())

/** Every page of a list, in order. */
async function all<T>(read: (page: number) => Promise<T[] | null>, pages: number): Promise<T[]> {
  const found: T[] = []
  for (let page = 1; page <= pages; page++) found.push(...((await read(page)) ?? assert.fail(`page ${page} is missing`)))
  return found
}

test('lists the posts and profiles a visitor may open, and nothing a visitor cannot see', async () => {
  const s = postsService()
  const [open, fans] = await db
    .insert(communities)
    .values([
      { slug: 'lagos', name: 'Lagos', description: 'Lagos things' },
      { slug: 'late-night', name: 'Late night', description: 'For adults' },
    ])
    .returning({ id: communities.id })
  await db.insert(communityMemberships).values([
    { communityId: open!.id, memberId: ada },
    { communityId: fans!.id, memberId: ada, role: 'moderator' },
  ])

  const plain = await s.create(ada, 'plain words')
  const inCommunity = await s.create(ada, 'in Lagos', { communitySlug: 'lagos' })
  const story = await s.create(ada, 'a story begins')
  const update = await s.create(ada, 'and goes on', { storyOf: story.id })
  const fromUnknown = await s.create(unknown, 'no date of birth yet')
  const reply = await s.create(ada, 'a reply', { replyTo: plain.id })
  const sensitive = await s.create(ada, 'marked sensitive', { sensitive: true })
  const inSensitive = await s.create(ada, 'late at night', { communitySlug: 'late-night' })
  assert.equal(await new CommunitiesService(db).setSensitive(ada, 'late-night', true), true)
  const deleted = await s.create(ada, 'deleted soon')
  assert.equal(await s.remove(ada, deleted.id), true)
  const takenDown = await s.create(ada, 'taken down soon')
  await db.update(posts).set({ removedAt: new Date() }).where(eq(posts.id, takenDown.id))
  const [gist] = await db.insert(gists).values({ hostId: ada, title: 'Room' }).returning({ id: gists.id })
  const [inGist] = await db.insert(posts).values({ authorId: ada, text: 'said in a Gist', gistId: gist!.id }).returning({ id: posts.id })
  const minors = await s.create(kid, "a minor's words")
  const suspended = await s.create(gone, 'before the suspension')
  await db.update(members).set({ active: false }).where(eq(members.id, gone))
  await s.create(marked, 'only marked words', { sensitive: true })

  const sitemap = new SitemapService(db)
  assert.deepEqual(await sitemap.index(), { posts: 1, profiles: 1 })
  const listed = (await sitemap.posts(1))!.map((p) => p.id)
  assert.deepEqual(listed, [plain.id, inCommunity.id, story.id, update.id, fromUnknown.id], 'oldest first')
  for (const left of [reply, sensitive, inSensitive, deleted, takenDown, inGist!, minors, suspended]) assert.ok(!listed.includes(left.id), left.id)

  // The same answer as the post's own page gives a visitor, for every post at the top of its conversation.
  for (const { id } of await db.select({ id: posts.id }).from(posts)) {
    if (id === reply.id) continue
    assert.equal(listed.includes(id), (await s.post(null, id)) !== null, id)
  }

  // Not the minor, the suspended member, nor those with nothing a visitor sees.
  // (They joined in one statement, at one time: the order between them is their ids'.)
  assert.deepEqual((await sitemap.profiles(1))!.map((p) => p.handle).sort(), ['ada', 'unknown'])
})

test('a post is given its time, a profile the time of its newest post a visitor sees', async () => {
  const s = postsService()
  const older = await s.create(ada, 'older')
  const newer = await s.create(ada, 'newer')
  const at = new Map([
    [older.id, '2026-11-01T08:00:00.123456Z'],
    [newer.id, '2026-11-02T09:30:15.999999Z'],
  ])
  for (const [id, time] of at) await db.update(posts).set({ createdAt: new Date(time) }).where(eq(posts.id, id))
  // Newer still, but not for a visitor: marked, deleted, and a minor's.
  const laterMarked = await s.create(ada, 'later and marked', { sensitive: true })
  const laterDeleted = await s.create(ada, 'later and deleted')
  await s.remove(ada, laterDeleted.id)
  await db.update(posts).set({ createdAt: new Date('2026-12-01T00:00:00Z') }).where(inArray(posts.id, [laterMarked.id, laterDeleted.id]))

  const sitemap = new SitemapService(db)
  assert.deepEqual(await sitemap.posts(1), [
    { id: older.id, at: '2026-11-01T08:00:00Z' },
    { id: newer.id, at: '2026-11-02T09:30:15Z' },
  ])
  assert.deepEqual(await sitemap.profiles(1), [{ handle: 'ada', at: '2026-11-02T09:30:15Z' }])

  // An edited post says when it changed, and keeps its place in the list (docs/adr/0059).
  await db.update(posts).set({ editedAt: new Date('2026-11-03T10:00:00Z') }).where(eq(posts.id, older.id))
  assert.deepEqual(await sitemap.posts(1), [
    { id: older.id, at: '2026-11-03T10:00:00Z' },
    { id: newer.id, at: '2026-11-02T09:30:15Z' },
  ])
})

test('pages hold at most the page size, by key, oldest first, each post once', async () => {
  // Seven posts a microsecond apart, two of them sharing a time: the id decides between them.
  const base = Date.parse('2026-12-01T12:00:00Z')
  const rows = Array.from({ length: 7 }, (_, i) => ({ id: randomUUID(), authorId: ada, text: `post ${i}`, createdAt: new Date(base + Math.min(i, 5) * 1000) }))
  await db.insert(posts).values(rows)
  const expected = [...rows].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : 1)).map((r) => r.id)
  // A hidden post between them takes no place on any page.
  const [hidden] = await db.insert(posts).values({ authorId: ada, text: 'marked', adultLabel: 'author', createdAt: new Date(base + 2500) }).returning({ id: posts.id })

  const sitemap = new SitemapService(db, undefined, undefined, 3)
  assert.deepEqual(await sitemap.index(), { posts: 3, profiles: 1 })
  const pages = await Promise.all([1, 2, 3].map((page) => sitemap.posts(page)))
  assert.deepEqual(pages.map((page) => page!.length), [3, 3, 1])
  assert.deepEqual(pages.flatMap((page) => page!.map((p) => p.id)), expected)
  assert.ok(!pages.flat().some((p) => p!.id === hidden!.id))
  for (const page of [0, 4, 1.5, -1]) assert.equal(await sitemap.posts(page), null, `page ${page}`)

  // Exactly two pages' worth makes two pages, not an empty third.
  await db.delete(posts).where(eq(posts.id, rows[6]!.id))
  assert.deepEqual(await new SitemapService(db, undefined, undefined, 3).index(), { posts: 2, profiles: 1 })
})

test('with nothing to list there are no pages', async () => {
  const sitemap = new SitemapService(db)
  assert.deepEqual(await sitemap.index(), { posts: 0, profiles: 0 })
  assert.equal(await sitemap.posts(1), null)
  assert.equal(await sitemap.profiles(1), null)
})

test('what was worked out is kept: a new post waits for the next hour, and a page keeps to the ends it was cut by', async () => {
  const s = postsService()
  const first = await s.create(ada, 'first')
  const shared = keeping()
  const sitemap = new SitemapService(db, shared, undefined, 2)
  assert.deepEqual(await sitemap.index(), { posts: 1, profiles: 1 })
  assert.deepEqual((await sitemap.posts(1))!.map((p) => p.id), [first.id])

  await s.create(ada, 'second')
  await s.create(ada, 'third')
  assert.deepEqual(await sitemap.index(), { posts: 1, profiles: 1 }, 'the pages are kept')
  assert.deepEqual((await sitemap.posts(1))!.map((p) => p.id), [first.id], 'and so is each page')
  assert.equal(await sitemap.posts(2), null)
  assert.ok(shared.keys().every((key) => key.startsWith('sitemap:')))

  // An hour later (nothing kept): two pages, the second starting after the first's end.
  const later = new SitemapService(db, keeping(), undefined, 2)
  assert.deepEqual(await later.index(), { posts: 2, profiles: 1 })
  assert.equal((await later.posts(1))!.length, 2)
  assert.equal((await later.posts(2))!.length, 1)
})
