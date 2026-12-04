import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, beforeEach, test } from 'node:test'
import { communities, communityMemberships, follows, members, posts } from '@heynaija/db'
import { eq, or, sql } from 'drizzle-orm'
import { MembersService } from '../members/members.service.js'
import { ModerationService } from '../moderation/moderation.service.js'
import { OnboardingService } from '../onboarding/onboarding.service.js'
import { CommunityNotFoundError, NotACommunityMemberError, PostsService } from '../posts/posts.service.js'
import { db, migrate, pool, reset } from '../test-db.js'
import { CommunitiesService } from './communities.service.js'

const service = new CommunitiesService(db)
const postsService = new PostsService(db)
const ada = randomUUID()
const bayo = randomUUID()
const chi = randomUUID()
let lagos: string

before(migrate)
beforeEach(async () => {
  await reset()
  await db.insert(members).values([
    { id: ada, handle: 'ada' },
    { id: bayo, handle: 'bayo' },
    { id: chi, handle: 'chi' },
  ])
  const rows = await db
    .insert(communities)
    .values([
      { slug: 'lagos', name: 'Lagos', description: 'Lagos things', rules: 'Be kind' },
      { slug: 'abuja', name: 'Abuja', description: 'Abuja things' },
    ])
    .returning({ id: communities.id, slug: communities.slug })
  lagos = rows.find((r) => r.slug === 'lagos')!.id
})
after(() => pool.end())

test('the list is alphabetical, with member counts and the viewer\'s own membership', async () => {
  await service.join(ada, 'lagos')
  await service.join(bayo, 'lagos')

  const asAda = await service.list(ada)
  assert.deepEqual(asAda.map((c) => [c.slug, c.memberCount, c.viewerIsMember]), [
    ['abuja', 0, false],
    ['lagos', 2, true],
  ])
  assert.deepEqual((await service.list(null)).map((c) => c.viewerIsMember), [false, false])
  assert.equal((await service.list(chi)).find((c) => c.slug === 'lagos')!.viewerIsMember, false)
})

test('join and leave are idempotent', async () => {
  assert.equal(await service.join(ada, 'lagos'), true)
  assert.equal(await service.join(ada, 'lagos'), true)
  assert.equal((await service.detail(ada, 'lagos'))!.memberCount, 1)

  assert.equal(await service.leave(ada, 'lagos'), true)
  assert.equal(await service.leave(ada, 'lagos'), true)
  const after = (await service.detail(ada, 'lagos'))!
  assert.equal(after.memberCount, 0)
  assert.equal(after.viewerIsMember, false)
})

test('detail carries the rules and the moderators\' handles', async () => {
  await service.join(ada, 'lagos')
  await service.join(bayo, 'lagos')
  await db.update(communityMemberships).set({ role: 'moderator' }).where(eq(communityMemberships.memberId, bayo))
  const detail = (await service.detail(null, 'lagos'))!
  assert.equal(detail.rules, 'Be kind')
  assert.deepEqual(detail.moderators, ['bayo'])
})

test('unknown and inactive communities are not found and cannot be joined', async () => {
  assert.equal(await service.detail(null, 'nowhere'), null)
  assert.equal(await service.join(ada, 'nowhere'), false)

  await db.update(communities).set({ active: false }).where(eq(communities.id, lagos))
  assert.equal(await service.detail(null, 'lagos'), null)
  assert.equal(await service.join(ada, 'lagos'), false)
  assert.deepEqual((await service.list(null)).map((c) => c.slug), ['abuja'])
})

test('a suspended member stops counting', async () => {
  await service.join(chi, 'lagos')
  await db.update(members).set({ active: false }).where(eq(members.id, chi))
  assert.equal((await service.detail(null, 'lagos'))!.memberCount, 0)
})

// communities.member_count is kept by triggers (migration 0062). These tests
// check it against counting active members' memberships afresh.

/** Communities whose stored member count differs from counting their active members afresh. */
const countDrift = async () =>
  (
    await db.execute<{ slug: string }>(sql`
      select c.slug from communities c
      where c.member_count <> (select count(*) from community_memberships cm join members m on m.id = cm.member_id and m.active
                               where cm.community_id = c.id)`)
  ).rows

/** Each community's stored member count, by slug. */
const storedCounts = async () =>
  Object.fromEntries((await db.select({ slug: communities.slug, n: communities.memberCount }).from(communities)).map((r) => [r.slug, r.n]))

// Async, so the update starts when called: a Drizzle query on its own runs only once awaited.
const setActive = async (id: string, active: boolean) => {
  await db.update(members).set({ active }).where(eq(members.id, id))
}

const idOf = async (slug: string) => (await db.select({ id: communities.id }).from(communities).where(eq(communities.slug, slug)))[0]!.id

/** Waits until another connection is waiting for a row lock. */
async function untilSomeoneWaits(): Promise<void> {
  for (let i = 0; i < 500; i++) {
    const { rows } = await pool.query<{ n: number }>(
      `select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
    )
    if (rows[0]!.n > 0) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error('no connection waited for a lock')
}

test('joining and leaving move the stored member count once each', async () => {
  await service.join(ada, 'lagos')
  await service.join(ada, 'lagos')
  await service.join(bayo, 'lagos')
  await service.join(bayo, 'abuja')
  assert.deepEqual(await storedCounts(), { lagos: 2, abuja: 1 })

  await service.leave(bayo, 'lagos')
  await service.leave(bayo, 'lagos')
  await service.leave(chi, 'lagos')
  assert.deepEqual(await storedCounts(), { lagos: 1, abuja: 1 })
  // The list, a community's page and search all read it.
  assert.deepEqual((await service.list(null)).map((c) => [c.slug, c.memberCount]), [['abuja', 1], ['lagos', 1]])
  assert.equal((await service.detail(null, 'lagos'))!.memberCount, 1)
  assert.deepEqual((await service.search(null, 'things', 10)).map((c) => [c.slug, c.memberCount]), [['abuja', 1], ['lagos', 1]])
  assert.deepEqual(await countDrift(), [])
})

test('suspending and reinstating a member moves every community they joined, without counting twice', async () => {
  const moderation = new ModerationService(db)
  const sam = randomUUID()
  await db.insert(members).values({ id: sam, handle: 'sam' })
  await moderation.setSiteModerator('sam', true)
  await service.join(ada, 'lagos')
  await service.join(ada, 'abuja')
  await service.join(bayo, 'lagos')

  await moderation.setSuspended(sam, 'ada', true)
  assert.deepEqual(await storedCounts(), { lagos: 1, abuja: 0 })

  // Changes made while suspended must not move the counts a second time.
  await service.leave(ada, 'abuja')
  await setActive(chi, false)
  await service.join(chi, 'lagos')
  assert.deepEqual(await storedCounts(), { lagos: 1, abuja: 0 })

  await moderation.setSuspended(sam, 'ada', false)
  await setActive(chi, true)
  assert.deepEqual(await storedCounts(), { lagos: 3, abuja: 0 })
  assert.equal((await service.detail(null, 'lagos'))!.memberCount, 3)
  assert.deepEqual(await countDrift(), [])
})

test('bulk inserts and deletes, the welcome flow and a moderator grant count each active member once', async () => {
  const abuja = await idOf('abuja')
  const dee = randomUUID()
  await db.insert(members).values({ id: dee, handle: 'dee' })
  await service.join(ada, 'lagos')
  await setActive(chi, false)

  // One statement for many rows, as the load-test seed writes them: a suspended
  // member, and a row that is already there.
  await db
    .insert(communityMemberships)
    .values([
      { communityId: lagos, memberId: ada },
      { communityId: lagos, memberId: bayo },
      { communityId: lagos, memberId: chi },
      { communityId: abuja, memberId: bayo },
      { communityId: abuja, memberId: chi },
    ])
    .onConflictDoNothing()
  assert.deepEqual(await storedCounts(), { lagos: 2, abuja: 1 })

  // The welcome flow joins several in one transaction, and says so in the order chosen.
  const onboarding = new OnboardingService(db, service, new MembersService(db))
  assert.deepEqual((await onboarding.complete(dee, { communities: ['lagos', 'abuja', 'lagos'], follow: [] })).joined, ['lagos', 'abuja'])
  assert.deepEqual(await storedCounts(), { lagos: 3, abuja: 2 })

  // Making a member a moderator changes their row; making someone new one joins them.
  const moderation = new ModerationService(db)
  await moderation.setCommunityModerator('ada', 'lagos', true)
  await moderation.setCommunityModerator('ada', 'abuja', true)
  assert.deepEqual(await storedCounts(), { lagos: 3, abuja: 3 })

  // One delete across communities, with a suspended member's rows among them.
  await db.delete(communityMemberships).where(or(eq(communityMemberships.memberId, bayo), eq(communityMemberships.memberId, chi)))
  assert.deepEqual(await storedCounts(), { lagos: 2, abuja: 2 })
  assert.deepEqual(await countDrift(), [])
})

test('a join racing a suspension is counted according to whichever commits first', async () => {
  const held = await pool.connect()
  try {
    // The suspension first: the join waits for it, then does not count.
    await held.query('begin')
    await held.query('update members set active = false where id = $1', [ada])
    const joining = service.join(ada, 'lagos')
    await untilSomeoneWaits()
    await held.query('commit')
    await joining
    assert.deepEqual(await storedCounts(), { lagos: 0, abuja: 0 })

    // The join first: the suspension waits for it, then takes it out of the count.
    await held.query('begin')
    await held.query('insert into community_memberships (community_id, member_id) values ($1, $2)', [lagos, bayo])
    const suspending = setActive(bayo, false)
    await untilSomeoneWaits()
    await held.query('commit')
    await suspending
    assert.deepEqual(await storedCounts(), { lagos: 0, abuja: 0 })
    assert.deepEqual(await countDrift(), [])
  } finally {
    await held.query('rollback').catch(() => {})
    held.release()
  }
})

test('a suspension and a newcomer joining the same communities at once do not deadlock', async () => {
  const abuja = await idOf('abuja')
  await service.join(ada, 'lagos')
  await service.join(ada, 'abuja')
  const held = await pool.connect()
  try {
    // A newcomer joins abuja, then lagos, as the welcome flow does (in slug order).
    // Between the two, ada is suspended: her count change must wait for abuja
    // without holding lagos, or the newcomer's second join would wait on her.
    await held.query('begin')
    await held.query('insert into community_memberships (community_id, member_id) values ($1, $2)', [abuja, bayo])
    const suspending = setActive(ada, false)
    await untilSomeoneWaits()
    await held.query('insert into community_memberships (community_id, member_id) values ($1, $2)', [lagos, bayo])
    await held.query('commit')
    await suspending
    assert.deepEqual(await storedCounts(), { lagos: 1, abuja: 1 })
    assert.deepEqual(await countDrift(), [])
  } finally {
    await held.query('rollback').catch(() => {})
    held.release()
  }
})

test('only members can post into a community', async () => {
  await assert.rejects(postsService.create(ada, 'hi', { communitySlug: 'lagos' }), NotACommunityMemberError)
  await assert.rejects(postsService.create(ada, 'hi', { communitySlug: 'nowhere' }), CommunityNotFoundError)

  await service.join(ada, 'lagos')
  await postsService.create(ada, 'hello lagos', { communitySlug: 'lagos' })
  await postsService.create(ada, 'hello everyone')

  const inLagos = (await postsService.inCommunity(null, lagos, 10)).posts
  assert.deepEqual(inLagos.map((p) => p.text), ['hello lagos'])
  assert.deepEqual(inLagos[0]!.community, { slug: 'lagos', name: 'Lagos' })

  // Community posts are public: they also appear in the Latest feed, labelled.
  const latest = (await postsService.feed(null, 10)).posts
  assert.deepEqual(latest.map((p) => [p.text, p.community?.slug ?? null]), [
    ['hello everyone', null],
    ['hello lagos', 'lagos'],
  ])
})

test('a reply inherits its parent\'s community, even from a non-member', async () => {
  await service.join(ada, 'lagos')
  const root = await postsService.create(ada, 'root', { communitySlug: 'lagos' })
  const reply = await postsService.create(bayo, 'reply', { replyTo: root.id, communitySlug: 'abuja' })
  const [row] = await db.select().from(posts).where(eq(posts.id, reply.id))
  assert.equal(row!.communityId, lagos)
})

test('leaving a community keeps your posts there', async () => {
  await service.join(ada, 'lagos')
  await postsService.create(ada, 'still here', { communitySlug: 'lagos' })
  await service.leave(ada, 'lagos')
  assert.deepEqual((await postsService.inCommunity(null, lagos, 10)).posts.map((p) => p.text), ['still here'])
})

test('the following feed mixes people and communities, and says why each post is there', async () => {
  await service.join(bayo, 'lagos')
  await service.join(chi, 'lagos')
  await postsService.create(bayo, 'from someone I follow')
  await postsService.create(chi, 'from my community', { communitySlug: 'lagos' })
  await postsService.create(chi, 'from a stranger')
  await postsService.create(bayo, 'followed AND in my community', { communitySlug: 'lagos' })
  await postsService.create(ada, 'mine')

  await db.insert(follows).values({ followerId: ada, followeeId: bayo })
  await service.join(ada, 'lagos')

  const feed = (await postsService.followingFeed(ada, 10)).posts
  assert.deepEqual(feed.map((p) => [p.text, p.reason]), [
    ['mine', 'own'],
    ['followed AND in my community', 'following'],
    ['from my community', 'community'],
    ['from someone I follow', 'following'],
  ])
  // Outside the following feed there is no reason to give.
  assert.equal((await postsService.feed(ada, 10)).posts[0]!.reason, null)
})

test('a post in a deactivated community loses its label but is not lost', async () => {
  await service.join(ada, 'lagos')
  await postsService.create(ada, 'orphaned', { communitySlug: 'lagos' })
  await db.update(communities).set({ active: false }).where(eq(communities.id, lagos))
  const [post] = (await postsService.byAuthor(null, ada, 10)).posts
  assert.equal(post!.text, 'orphaned')
  assert.equal(post!.community, null)
})

test('community search matches name or description, case-insensitively and literally', async () => {
  const found = async (q: string) => (await service.search(null, q, 10)).map((c) => c.slug)
  assert.deepEqual(await found('LAG'), ['lagos'])
  assert.deepEqual(await found('things'), ['abuja', 'lagos'])
  assert.deepEqual(await found('%'), [])
  assert.deepEqual(await found('_'), [])
})
