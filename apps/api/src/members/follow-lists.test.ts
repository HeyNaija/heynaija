import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, beforeEach, test } from 'node:test'
import { ageAssurances, blocks, follows, members, profileBadges } from '@heynaija/db'
import { ForbiddenException, NotFoundException } from '@nestjs/common'
import { GUARDS_METADATA } from '@nestjs/common/constants.js'
import { eq } from 'drizzle-orm'
import { SessionGuard, type AuthedRequest } from '../auth/session.guard.js'
import { InvalidCursorError } from '../cursor.js'
import { MemoryRateLimiter } from '../rate-limit.js'
import { db, migrate, pool, reset } from '../test-db.js'
import { MembersController } from './members.controller.js'
import { type FollowList, ListsHiddenError, MembersService } from './members.service.js'

// The lists of people on a profile (docs/adr/0046): its followers, the people it
// follows, and the followers the viewer follows too. The minors' rules are in
// governance/minors.test.ts with the rest of ADR 0020's.

const service = new MembersService(db)
const ada = randomUUID()
const bayo = randomUUID()
const chi = randomUUID()
const dayo = randomUUID()
const efe = randomUUID()
const funmi = randomUUID()

/** A minute apart, oldest first, so newest-first order is unambiguous. */
const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 12, minute))

before(migrate)
beforeEach(async () => {
  await reset()
  await db.insert(members).values([
    { id: ada, handle: 'ada', displayName: 'Ada Obi', bio: 'Lagos writer' },
    { id: bayo, handle: 'bayo' },
    { id: chi, handle: 'chi' },
    { id: dayo, handle: 'dayo' },
    { id: efe, handle: 'efe' },
    { id: funmi, handle: 'funmi' },
  ])
})
after(() => pool.end())

const handles = async (viewer: string, handle: string, list: FollowList, limit = 30, cursor?: string) => {
  const page = await service.followList(viewer, handle, list, limit, cursor)
  assert.ok(page, `${handle}'s ${list}`)
  return page.members.map((m) => m.handle)
}

test('followers and following come newest follow first', async () => {
  await db.insert(follows).values([
    { followerId: bayo, followeeId: ada, createdAt: at(1) },
    { followerId: chi, followeeId: ada, createdAt: at(3) },
    { followerId: dayo, followeeId: ada, createdAt: at(2) },
    { followerId: ada, followeeId: efe, createdAt: at(5) },
    { followerId: ada, followeeId: bayo, createdAt: at(4) },
  ])
  assert.deepEqual(await handles(funmi, 'ada', 'followers'), ['chi', 'dayo', 'bayo'])
  assert.deepEqual(await handles(funmi, 'ada', 'following'), ['efe', 'bayo'])
})

test('pages continue where the last one stopped, even between follows made in the same instant', async () => {
  const same = at(9)
  await db.insert(follows).values([
    { followerId: bayo, followeeId: ada, createdAt: at(1) },
    { followerId: chi, followeeId: ada, createdAt: same },
    { followerId: dayo, followeeId: ada, createdAt: same },
    { followerId: efe, followeeId: ada, createdAt: same },
  ])
  const all = await handles(funmi, 'ada', 'followers')
  const first = (await service.followList(funmi, 'ada', 'followers', 2))!
  assert.equal(first.members.length, 2)
  assert.ok(first.cursor)
  const second = (await service.followList(funmi, 'ada', 'followers', 2, first.cursor))!
  assert.equal(second.members.length, 2)
  assert.equal(second.cursor, null)
  assert.deepEqual([...first.members, ...second.members].map((m) => m.handle), all)
  assert.equal(all.at(-1), 'bayo')
  await assert.rejects(service.followList(funmi, 'ada', 'followers', 2, 'not-a-cursor'), InvalidCursorError)
})

test('each row says who they are and how they and the viewer relate', async () => {
  await db.insert(follows).values([
    { followerId: ada, followeeId: chi },
    { followerId: bayo, followeeId: chi },
    { followerId: funmi, followeeId: chi },
    // Ada follows the viewer back; the viewer follows Bayo.
    { followerId: ada, followeeId: funmi },
    { followerId: funmi, followeeId: bayo },
  ])
  await db.insert(profileBadges).values({ memberId: ada, kind: 'founder' })
  const page = (await service.followList(funmi, 'chi', 'followers', 30))!
  const row = (handle: string) => page.members.find((m) => m.handle === handle)!
  assert.deepEqual(row('ada'), {
    handle: 'ada',
    displayName: 'Ada Obi',
    avatar: null,
    founder: true,
    bio: 'Lagos writer',
    identityBadge: false,
    automatedBadge: false,
    followsYou: true,
    viewerFollows: false,
    isSelf: false,
  })
  assert.equal(row('bayo').viewerFollows, true)
  assert.equal(row('bayo').followsYou, false)
  assert.equal(row('funmi').isSelf, true)
})

test('followers you know are the followers the viewer follows too, the ones they followed last first', async () => {
  await db.insert(follows).values([
    { followerId: bayo, followeeId: ada, createdAt: at(3) },
    { followerId: chi, followeeId: ada, createdAt: at(1) },
    { followerId: dayo, followeeId: ada, createdAt: at(2) },
    { followerId: funmi, followeeId: bayo, createdAt: at(10) },
    { followerId: funmi, followeeId: chi, createdAt: at(12) },
    { followerId: funmi, followeeId: efe, createdAt: at(11) },
  ])
  assert.deepEqual(await handles(funmi, 'ada', 'known'), ['chi', 'bayo'])
  const page = (await service.followList(funmi, 'ada', 'known', 1))!
  assert.deepEqual(page.members.map((m) => m.handle), ['chi'])
  assert.deepEqual(await handles(funmi, 'ada', 'known', 1, page.cursor!), ['bayo'])
  // On your own profile there is nobody to tell apart: they are all yours.
  assert.deepEqual(await handles(ada, 'ada', 'known'), [])
})

test('suspended, deactivated and deleted accounts are left out', async () => {
  await db.insert(follows).values([
    { followerId: bayo, followeeId: ada },
    { followerId: chi, followeeId: ada },
    { followerId: dayo, followeeId: ada },
    { followerId: ada, followeeId: chi },
  ])
  await db.update(members).set({ active: false, status: 'suspended' }).where(eq(members.id, chi))
  await db.update(members).set({ active: false, deletedAt: new Date() }).where(eq(members.id, dayo))
  assert.deepEqual(await handles(funmi, 'ada', 'followers'), ['bayo'])
  assert.deepEqual(await handles(funmi, 'ada', 'following'), [])
  // A suspended member has no profile, so no lists.
  assert.equal(await service.followList(funmi, 'chi', 'followers', 30), null)
})

test('nobody blocked either way is listed, and behind a block there are no lists', async () => {
  await db.insert(follows).values([
    { followerId: bayo, followeeId: ada },
    { followerId: chi, followeeId: ada },
    { followerId: dayo, followeeId: ada },
  ])
  await db.insert(blocks).values([
    { blockerId: funmi, blockedId: bayo },
    { blockerId: chi, blockedId: funmi },
  ])
  assert.deepEqual(await handles(funmi, 'ada', 'followers'), ['dayo'])
  // Others still see them.
  assert.deepEqual((await handles(efe, 'ada', 'followers')).sort(), ['bayo', 'chi', 'dayo'])

  // Someone who blocked you does not exist for you; someone you blocked keeps their lists from you.
  await db.insert(blocks).values([
    { blockerId: ada, blockedId: efe },
    { blockerId: funmi, blockedId: ada },
  ])
  assert.equal(await service.followList(efe, 'ada', 'followers', 30), null)
  await assert.rejects(service.followList(funmi, 'ada', 'following', 30), (err) => err instanceof ListsHiddenError && err.reason === 'blocked')
})

test('muted members are still listed: muting is about posts', async () => {
  await service.follow(bayo, 'ada')
  await service.mute(funmi, 'bayo')
  assert.deepEqual(await handles(funmi, 'ada', 'followers'), ['bayo'])
})

test('the routes are for members, and say why a list is hidden', async () => {
  for (const handler of [MembersController.prototype.followers, MembersController.prototype.following, MembersController.prototype.knownFollowers]) {
    assert.deepEqual(Reflect.getMetadata(GUARDS_METADATA, handler), [SessionGuard], handler.name)
  }
  const limits = new MemoryRateLimiter()
  const controller = new MembersController(service, null as never, limits)
  const as = (id: string) => ({ member: { id } }) as AuthedRequest
  await service.follow(bayo, 'ada')
  assert.deepEqual(await controller.followers(as(funmi), 'ada', {}), {
    members: [
      {
        handle: 'bayo',
        displayName: null,
        avatar: null,
        founder: false,
        bio: '',
        identityBadge: false,
        automatedBadge: false,
        followsYou: false,
        viewerFollows: false,
        isSelf: false,
      },
    ],
    cursor: null,
  })
  await assert.rejects(controller.following(as(funmi), 'nobody', {}), NotFoundException)
  await assert.rejects(controller.following(as(funmi), 'NOT A HANDLE', {}), NotFoundException)

  await db.insert(blocks).values({ blockerId: funmi, blockedId: ada })
  await assert.rejects(controller.followers(as(funmi), 'ada', {}), (err) => err instanceof ForbiddenException && (err.getResponse() as { code: string }).code === 'blocked')

  await db.insert(ageAssurances).values({ memberId: chi, band: 'under_18', method: 'self_declared', birthDate: '2011-01-01' })
  await assert.rejects(controller.knownFollowers(as(funmi), 'chi', {}), (err) => err instanceof ForbiddenException && (err.getResponse() as { code: string }).code === 'lists_hidden')
})
