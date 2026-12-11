import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, beforeEach, test } from 'node:test'
import { ageAssurances, blocks, follows, members, mutes, notificationOptOuts, notifications, posts, profileBadges, profileBells } from '@heynaija/db'
import { ForbiddenException, NotFoundException } from '@nestjs/common'
import { GUARDS_METADATA } from '@nestjs/common/constants.js'
import { and, eq, sql } from 'drizzle-orm'
import { SessionGuard, type AuthedRequest } from '../auth/session.guard.js'
import { linesFor } from '../email/digest.js'
import { NotificationsService } from '../notifications/notifications.service.js'
import { PostsService } from '../posts/posts.service.js'
import { MemoryRateLimiter } from '../rate-limit.js'
import { db, migrate, pool, reset } from '../test-db.js'
import { MembersController } from './members.controller.js'
import { BellRefusedError, MembersService } from './members.service.js'

// The bell on a profile (docs/adr/0047): someone who follows a member may be told
// about each of their new posts, in the Notifications tab and by push, never by email.

const service = new MembersService(db)
const inbox = new NotificationsService(db)
// Every post rings here unless a test hands in a limiter: the hourly cap has a test of its own.
const posting = new PostsService(db)
const ada = randomUUID()
const bayo = randomUUID()
const chi = randomUUID()
const kid = randomUUID()

const born = (years: number) => {
  const d = new Date()
  d.setUTCFullYear(d.getUTCFullYear() - years)
  return d.toISOString().slice(0, 10)
}

before(migrate)
beforeEach(async () => {
  await reset()
  await db.insert(members).values([
    { id: ada, handle: 'ada', displayName: 'Ada Obi' },
    { id: bayo, handle: 'bayo' },
    { id: chi, handle: 'chi' },
    { id: kid, handle: 'kid' },
  ])
  await db.insert(ageAssurances).values([{ memberId: kid, band: 'under_18', method: 'self_declared', birthDate: born(15) }])
})
after(() => pool.end())

const follow = (follower: string, followee: string) => db.insert(follows).values({ followerId: follower, followeeId: followee })

/** Posts as `author` with `poster` and waits for the bells it rang. */
async function post(author: string, text: string, options: Parameters<PostsService['create']>[2] = {}, poster = posting) {
  const created = await poster.create(author, text, options)
  await poster.bellsRung()
  return created
}

/** What `viewer` is shown as new posts from people whose bell they rang. */
const rung = async (viewer: string) =>
  (await inbox.list(viewer, 50)).notifications.filter((n) => n.kind === 'new_post').map((n) => n.post?.excerpt)

const bell = async (viewer: string, handle: string) => (await service.profile(viewer, handle))?.viewerBell

test('only someone who follows a member gets the bell; it starts off and turns on and off', async () => {
  // Signed out, a stranger and the member themselves are offered no bell.
  assert.equal((await service.profile(null, 'ada'))?.viewerBell, null)
  assert.equal(await bell(bayo, 'ada'), null)
  assert.equal(await bell(ada, 'ada'), null)
  await assert.rejects(service.setBell(bayo, 'ada', true), (err: BellRefusedError) => err.reason === 'not_following')
  await assert.rejects(service.setBell(ada, 'ada', true), (err: BellRefusedError) => err.reason === 'unavailable')
  assert.equal(await service.setBell(bayo, 'nobody', true), false)

  await follow(bayo, ada)
  assert.equal(await bell(bayo, 'ada'), false)
  assert.equal(await service.setBell(bayo, 'ada', true), true)
  assert.equal(await service.setBell(bayo, 'ada', true), true, 'twice is harmless')
  assert.equal(await bell(bayo, 'ada'), true)
  // Nobody else learns of it: not ada, not chi.
  assert.equal(await bell(ada, 'ada'), null)
  assert.equal(await bell(chi, 'ada'), null)
  assert.equal(await service.setBell(bayo, 'ada', false), true)
  assert.equal(await bell(bayo, 'ada'), false)
})

test('a new post and a quote ring; a reply does not; the notice reads "@ada posted" and is never emailed', async () => {
  await follow(bayo, ada)
  await service.setBell(bayo, 'ada', true)
  const first = await post(ada, 'Jollof at noon, who is coming?')
  await post(ada, 'Quoting myself', { quote: first.id })
  await post(ada, 'A reply to it', { replyTo: first.id })
  await post(chi, 'Somebody else posting')
  assert.deepEqual(await rung(bayo), ['Quoting myself', 'Jollof at noon, who is coming?'])

  const [row] = await db
    .select({ email: notifications.emailSettledAt, push: notifications.pushSettledAt })
    .from(notifications)
    .where(and(eq(notifications.kind, 'new_post'), eq(notifications.postId, first.id)))
  assert.ok(row?.email, 'settled for email at once, so no digest picks it up')
  assert.equal(row?.push, null, 'left for push')

  const [line] = linesFor([{ kind: 'new_post', actor: 'ada', postId: first.id, excerpt: 'Jollof at noon, who is coming?', community: null }], '')
  assert.deepEqual({ headline: line?.headline, quote: line?.quote, href: line?.href }, {
    headline: '@ada posted',
    quote: 'Jollof at noon, who is coming?',
    href: `/p/${first.id}`,
  })
})

test('unfollowing takes the bell away, and following again starts with it off', async () => {
  await follow(bayo, ada)
  await service.setBell(bayo, 'ada', true)
  await post(ada, 'before')
  await service.unfollow(bayo, 'ada')
  assert.equal(await bell(bayo, 'ada'), null)
  assert.deepEqual(await rung(bayo), [], 'and what it rang goes with it')
  await service.follow(bayo, 'ada')
  assert.equal(await bell(bayo, 'ada'), false)
  await post(ada, 'after')
  assert.deepEqual(await rung(bayo), [])
})

test('a block either way takes the bell away', async () => {
  await follow(bayo, ada)
  await follow(ada, bayo)
  await service.setBell(bayo, 'ada', true)
  await service.setBell(ada, 'bayo', true)
  await service.block(ada, 'bayo')
  const left = await db.select().from(profileBells)
  assert.deepEqual(left, [])
  // To the member who blocked them, bayo is not there to ring for.
  assert.equal(await service.setBell(bayo, 'ada', true), false)
  await assert.rejects(service.setBell(ada, 'bayo', true), (err: BellRefusedError) => err.reason === 'not_following')
})

test('muting stops the ringing and keeps the bell; it rings again after unmuting', async () => {
  await follow(bayo, ada)
  await service.setBell(bayo, 'ada', true)
  await db.insert(mutes).values({ muterId: bayo, mutedId: ada })
  await post(ada, 'while muted')
  assert.equal(await bell(bayo, 'ada'), true)
  await db.delete(mutes)
  assert.deepEqual(await rung(bayo), [])
  await post(ada, 'after unmuting')
  assert.deepEqual(await rung(bayo), ['after unmuting'])
})

test('a member\'s posts ring at most 4 times an hour; the rest are posted and ring nobody', async () => {
  const capped = new PostsService(db, undefined, undefined, undefined, undefined, undefined, new MemoryRateLimiter())
  await follow(bayo, ada)
  await service.setBell(bayo, 'ada', true)
  for (const n of [1, 2, 3, 4, 5]) await post(ada, `post ${n}`, {}, capped)
  assert.deepEqual(await rung(bayo), ['post 4', 'post 3', 'post 2', 'post 1'])
  assert.equal((await db.select().from(posts).where(eq(posts.authorId, ada))).length, 5)
  // Nobody with the bell on: nothing is counted, so a member who gains one later still rings.
  await post(chi, 'chi has no bells', {}, capped)
})

test('turned off in Settings, new posts ring nobody; switched back on, they ring again', async () => {
  await follow(bayo, ada)
  await service.setBell(bayo, 'ada', true)
  await db.insert(notificationOptOuts).values({ memberId: bayo, kind: 'new_post' })
  await post(ada, 'while off')
  assert.deepEqual(await rung(bayo), [])
  await db.delete(notificationOptOuts)
  await post(ada, 'back on')
  assert.deepEqual(await rung(bayo), ['back on'])
})

test('someone already told about the post is not told twice; a story follower hears of an update once', async () => {
  await follow(bayo, ada)
  await service.setBell(bayo, 'ada', true)
  const start = await post(ada, 'A story begins')
  await post(ada, 'First update', { storyOf: start.id })
  // A post is a story once it has an update; bayo follows it from here.
  assert.equal(await posting.followStory(bayo, start.id), true)
  await post(ada, 'Second update', { storyOf: start.id })
  await post(ada, 'Hello @bayo')
  const kinds = (await inbox.list(bayo, 50)).notifications.map((n) => [n.kind, n.post?.excerpt])
  assert.deepEqual(kinds, [
    ['mention', 'Hello @bayo'],
    ['story_update', 'Second update'],
    ['new_post', 'First update'],
    ['new_post', 'A story begins'],
  ])
})

test('a deleted post leaves the Notifications tab, and so does one of a member who is suspended', async () => {
  await follow(bayo, ada)
  await service.setBell(bayo, 'ada', true)
  const gone = await post(ada, 'deleted soon')
  await post(ada, 'staying')
  await db.update(posts).set({ deletedAt: new Date() }).where(eq(posts.id, gone.id))
  assert.deepEqual(await rung(bayo), ['staying'])
  await db.update(members).set({ active: false }).where(eq(members.id, ada))
  assert.deepEqual(await rung(bayo), [])
})

test('HeyNaija\'s own accounts and erased accounts are told of nothing', async () => {
  await follow(bayo, ada)
  await follow(chi, ada)
  await service.setBell(bayo, 'ada', true)
  await service.setBell(chi, 'ada', true)
  await db.insert(profileBadges).values({ memberId: bayo, kind: 'automated' })
  await db.update(members).set({ deletedAt: new Date() }).where(eq(members.id, chi))
  await post(ada, 'hello')
  assert.equal((await db.select().from(notifications).where(eq(notifications.kind, 'new_post'))).length, 0)
})

test("on a minor's profile only people the minor follows get the bell (ADR 0020)", async () => {
  await follow(bayo, kid)
  await follow(chi, kid)
  await follow(kid, chi)
  // bayo follows the kid, but the kid does not follow bayo: a stranger, with no bell.
  assert.equal(await bell(bayo, 'kid'), null)
  await assert.rejects(service.setBell(bayo, 'kid', true), (err: BellRefusedError) => err.reason === 'unavailable')
  assert.equal(await bell(chi, 'kid'), false)
  await service.setBell(chi, 'kid', true)
  await post(kid, 'first')
  assert.deepEqual(await rung(chi), ['first'])
  // The kid stops following chi: no more ringing, and what rang is no longer shown.
  await db.delete(follows).where(and(eq(follows.followerId, kid), eq(follows.followeeId, chi)))
  assert.equal(await bell(chi, 'kid'), null)
  await post(kid, 'second')
  assert.deepEqual(await rung(chi), [])
  assert.equal((await db.select().from(notifications).where(sql`kind = 'new_post' and recipient_id = ${chi}`)).length, 1)
})

test('the bell routes need a session, answer 404 for nobody and 403 with a code when refused', async () => {
  const controller = new MembersController(service, {} as never, new MemoryRateLimiter())
  for (const name of ['ringBell', 'silenceBell'] as const) {
    assert.deepEqual(Reflect.getMetadata(GUARDS_METADATA, MembersController.prototype[name]), [SessionGuard], name)
  }
  const as = (id: string) => ({ member: { id } }) as AuthedRequest
  await assert.rejects(controller.ringBell(as(bayo), 'nobody'), NotFoundException)
  await assert.rejects(controller.ringBell(as(bayo), 'Not A Handle!'), NotFoundException)
  await assert.rejects(controller.ringBell(as(bayo), 'ada'), (err: ForbiddenException) => (err.getResponse() as { code: string }).code === 'not_following')
  await follow(bayo, ada)
  await controller.ringBell(as(bayo), 'ada')
  assert.equal(await bell(bayo, 'ada'), true)
  await controller.silenceBell(as(bayo), 'ada')
  assert.equal(await bell(bayo, 'ada'), false)
  await db.insert(blocks).values({ blockerId: ada, blockedId: bayo })
  await assert.rejects(controller.silenceBell(as(bayo), 'ada'), NotFoundException)
})
