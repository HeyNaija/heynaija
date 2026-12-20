import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, beforeEach, test } from 'node:test'
import {
  ageAssurances,
  appleTokens,
  memberOrgs,
  circles,
  circleChoices,
  orgUnknowns,
  orgNames,
  orgSites,
  orgs,
  bookmarks,
  communities,
  chessChallenges,
  chessGames,
  kenoRounds,
  kenoTickets,
  communityMemberships,
  competitionEntries,
  competitions,
  featureFlagChanges,
  featureFlagMembers,
  featureFlags,
  follows,
  gameEvents,
  gameProfiles,
  gameSeasons,
  gistMembers,
  gistReportParticipants,
  gistReminders,
  gists,
  governanceAuditLog,
  ideas,
  ideaVotes,
  lichessAccounts,
  lichessLinkAttempts,
  inviteRedemptions,
  invites,
  likes,
  media,
  members,
  moderationActions,
  mutes,
  blocks,
  notificationOptOuts,
  notifications,
  pollOptions,
  pollVotes,
  postPolls,
  postHashtags,
  postMentions,
  seasonScores,
  triviaAnswers,
  triviaQuestions,
  triviaResults,
  triviaRounds,
  posts,
  privacyRequests,
  problemDetails,
  profileBadges,
  pushDevices,
  pushSubscriptions,
  releasedHandles,
  reports,
  reposts,
  videoDetails,
  videoRenditions,
} from '@heynaija/db'
import { and, eq, isNull, or, type SQL, sql } from 'drizzle-orm'
import type { PgTable } from 'drizzle-orm/pg-core'
import { CommunitiesService } from '../communities/communities.service.js'
import { ExportService } from '../export/export.service.js'
import { FeatureFlags, removeFromAllowLists } from '../flags/feature-flags.js'
import type { MediaJobs } from '../media/media.service.js'
import { MediaService } from '../media/media.service.js'
import type { Bucket, ObjectStore } from '../media/object-store.js'
import { MembersService } from '../members/members.service.js'
import { ModerationService, ModerationTargetError } from '../moderation/moderation.service.js'
import { notify } from '../notifications/notifications.service.js'
import { PostsService } from '../posts/posts.service.js'
import { MemoryVideoStore } from '../video/memory-video-store.js'
import { DEFAULT_VIDEO_CONFIG } from '../video/video-config.js'
import { originalKey, posterKey, quarantineOriginalKey, playlistKey } from '../video/video-keys.js'
import { VideoService } from '../video/video.service.js'
import { db, migrate, pool, reset } from '../test-db.js'
import { AccountDeletionError, AccountDeletionService, type DeletionNotices, tombstoneHandle } from './account-deletion.service.js'

// The database is real; Kratos, email addresses and storage are stood in for.
class MemoryStore implements ObjectStore {
  readonly objects = new Map<string, Buffer>()
  async presignUpload(key: string) {
    return `memory://uploads/${key}`
  }
  async size(bucket: Bucket, key: string) {
    return this.objects.get(`${bucket}/${key}`)?.length ?? null
  }
  async read(bucket: Bucket, key: string) {
    return this.objects.get(`${bucket}/${key}`)!
  }
  async write(bucket: Bucket, key: string, body: Buffer) {
    this.objects.set(`${bucket}/${key}`, body)
  }
  async remove(bucket: Bucket, key: string) {
    this.objects.delete(`${bucket}/${key}`)
  }
  keys(bucket: Bucket) {
    return [...this.objects.keys()].filter((k) => k.startsWith(`${bucket}/`)).sort()
  }
}

class RecordingJobs implements MediaJobs {
  readonly purged: string[] = []
  async processPostImage() {}
  async purgeCdn(keys: string[]) {
    this.purged.push(...keys)
  }
}

/** Kratos as the deletion sees it: which identities had their sessions ended or were deleted. */
class FakeKratos {
  readonly revoked: string[] = []
  readonly deactivated = new Set<string>()
  readonly deleted = new Set<string>()
  failing = new Set<'address' | 'sessions' | 'deactivate' | 'identity'>()
  async revokeAllSessions(memberId: string) {
    if (this.failing.has('sessions')) throw new Error('Kratos is down')
    this.revoked.push(memberId)
  }
  async deactivateIdentity(memberId: string) {
    if (this.failing.has('deactivate')) throw new Error('Kratos is down')
    this.deactivated.add(memberId)
  }
  async deleteIdentity(memberId: string) {
    if (this.failing.has('identity')) throw new Error('Kratos is down')
    this.deleted.add(memberId)
  }
  // KratosAddresses: an address while the identity exists and is active.
  async addressFor(memberId: string) {
    if (this.failing.has('address')) throw new Error('Kratos is down')
    return this.deleted.has(memberId) || this.deactivated.has(memberId) ? null : `${memberId}@example.test`
  }
}

class RecordingNotices implements DeletionNotices {
  readonly scheduledFor: [string, Date][] = []
  readonly erasedTo: string[] = []
  failErased = false
  async scheduled(memberId: string, at: Date) {
    this.scheduledFor.push([memberId, at])
  }
  async erased(email: string) {
    if (this.failErased) throw new Error('SMTP is down')
    this.erasedTo.push(email)
  }
}

const DAY = 24 * 60 * 60 * 1000
const now = new Date('2026-10-30T09:00:00Z')
const days = (n: number) => new Date(now.getTime() + n * DAY)
const env = { ACCOUNT_DELETION_GRACE_DAYS: 14, PRIVACY_REQUEST_DUE_DAYS: 30 }

let store: MemoryStore
let jobs: RecordingJobs
let kratos: FakeKratos
let notices: RecordingNotices
let failFiles: boolean
let gistsEnded: string[]
let deletion: AccountDeletionService
let videoStore: MemoryVideoStore
let videoService: VideoService
let moderationWithVideo: ModerationService
const videoPurged: string[] = []
const postsService = new PostsService(db)
const membersService = new MembersService(db)
const moderation = new ModerationService(db)

const xena = randomUUID() // deletes her account
const yemi = randomUUID()
const zara = randomUUID()
const sam = randomUUID() // site moderator

before(migrate)
beforeEach(async () => {
  await reset()
  await db.insert(members).values([
    { id: xena, handle: 'xena', displayName: 'Xena Okafor', bio: 'I love jollof', onboardedAt: now, lastSeenAt: now },
    { id: yemi, handle: 'yemi' },
    { id: zara, handle: 'zara' },
    { id: sam, handle: 'sam' },
  ])
  await moderation.setSiteModerator('sam', true)
  store = new MemoryStore()
  jobs = new RecordingJobs()
  kratos = new FakeKratos()
  notices = new RecordingNotices()
  failFiles = false
  gistsEnded = []
  const mediaService = new MediaService(db, store, jobs)
  videoStore = new MemoryVideoStore()
  videoPurged.length = 0
  videoService = new VideoService(db, videoStore, { processVideo: async () => {}, purgeCdn: async (keys) => void videoPurged.push(...keys) }, DEFAULT_VIDEO_CONFIG)
  deletion = new AccountDeletionService(
    db,
    env,
    kratos,
    kratos,
    { eraseFilesOf: async (id) => (failFiles ? Promise.reject(new Error('R2 is down')) : mediaService.eraseFilesOf(id)) },
    membersService,
    // GistsService.endHostedBy has its own tests; here, that the erase asks for it before the rows go.
    { endHostedBy: async (id) => void gistsEnded.push(`${id} with ${await count(gists, eq(gists.hostId, id))} Gists`) },
    notices,
    videoService,
  )
  moderationWithVideo = new ModerationService(db, undefined, undefined, undefined, videoService)
})
after(() => pool.end())

const member = async (id: string) => (await db.select().from(members).where(eq(members.id, id)))[0]!
const post = async (id: string) => (await db.select().from(posts).where(eq(posts.id, id)))[0]!
const requestsOf = (id: string) => db.select().from(privacyRequests).where(eq(privacyRequests.memberId, id))
const count = async (table: PgTable, where: SQL | undefined) =>
  (await db.select({ n: sql<number>`count(*)::int` }).from(table).where(where))[0]!.n

/** A ready image of `owner`'s, with its published files in the bucket. */
async function image(owner: string, kind: 'avatar' | 'post_image', postId: string | null = null) {
  const [row] = await db
    .insert(media)
    .values({ ownerId: owner, kind, status: 'ready', contentType: 'image/webp', bytes: 1, postId, position: postId ? 0 : null, readyAt: now })
    .returning({ id: media.id })
  const sizes = kind === 'avatar' ? [96, 256] : [640, 1600]
  for (const px of sizes) store.objects.set(`media/${kind === 'avatar' ? 'avatars' : 'posts'}/${row!.id}/${px}.webp`, Buffer.from('img'))
  return row!.id
}

test('asking takes the account off the site at once, schedules the erase, and is recorded', async () => {
  const { id: hello } = await postsService.create(xena, 'hello everyone')
  assert.ok(await membersService.profile(null, 'xena'))

  assert.deepEqual(await deletion.request(xena, { channel: 'self_service' }, now), { scheduledFor: days(14), alreadyRequested: false })

  const row = await member(xena)
  assert.equal(row.active, false)
  assert.equal(row.status, null, 'a deletion is not a suspension')
  assert.deepEqual([row.deletionRequestedAt, row.deletionScheduledFor, row.deletedAt], [now, days(14), null])
  assert.equal(await membersService.profile(null, 'xena'), null)
  assert.equal(await postsService.post(null, hello), null)
  assert.deepEqual(await deletion.state(xena), { state: 'scheduled', scheduledFor: days(14) })
  assert.deepEqual(kratos.revoked, [xena], 'signed out everywhere')
  assert.deepEqual(notices.scheduledFor, [[xena, days(14)]])

  const [request] = await requestsOf(xena)
  assert.deepEqual(
    [request!.kind, request!.channel, request!.status, request!.receivedAt, request!.dueBy, request!.handledBy, request!.closedAt],
    ['deletion', 'self_service', 'in_progress', now, days(30), null, null],
  )

  // Asking again changes nothing...
  assert.deepEqual(await deletion.request(xena, { channel: 'self_service' }, days(1)), { scheduledFor: days(14), alreadyRequested: true })
  // ...except that an operator may bring the erase forward.
  assert.deepEqual(await deletion.request(xena, { channel: 'email', immediate: true, handledBy: sam }, days(2)), { scheduledFor: days(2), alreadyRequested: true })
  assert.equal((await requestsOf(xena)).length, 1)
  assert.equal(notices.scheduledFor.length, 1)
})

test('if Kratos cannot be reached the account still leaves the site; the erase signs it out', async () => {
  kratos.failing.add('sessions')
  await deletion.request(xena, { channel: 'self_service' }, now)
  assert.equal((await member(xena)).active, false)
  kratos.failing.clear()
  await deletion.erase(xena, days(14))
  assert.deepEqual(kratos.revoked, [xena])
})

test('the erase revokes Sign in with Apple while its token is kept, and is tried again if Apple cannot be reached', async () => {
  await db.insert(appleTokens).values({ memberId: xena, refreshToken: 'r.apple' })
  const revoked: string[] = []
  let appleDown = true
  const withApple = new AccountDeletionService(
    db,
    env,
    kratos,
    kratos,
    { eraseFilesOf: async () => {} },
    membersService,
    { endHostedBy: async () => {} },
    notices,
    undefined,
    {
      revokeFor: async (id) => {
        if (appleDown) throw new Error('Apple answered 503')
        revoked.push(`${id} with ${await count(appleTokens, eq(appleTokens.memberId, id))} token`)
      },
    },
  )
  await withApple.request(xena, { channel: 'self_service' }, now)
  await assert.rejects(withApple.erase(xena, days(14)), /503/)
  assert.equal((await member(xena)).deletedAt, null)
  appleDown = false
  assert.equal(await withApple.erase(xena, days(14)), 'erased')
  assert.deepEqual(revoked, [`${xena} with 1 token`])
  assert.equal(await count(appleTokens, eq(appleTokens.memberId, xena)), 0)
})

test('a site moderator is demoted before deleting their own account; an operator can delete one', async () => {
  await assert.rejects(
    deletion.request(sam, { channel: 'self_service' }, now),
    (err: unknown) => err instanceof AccountDeletionError && err.code === 'site_moderator',
  )
  assert.equal((await member(sam)).active, true)
  await deletion.request(sam, { channel: 'email', immediate: true, handledBy: yemi }, now)
  assert.equal(await deletion.erase(sam, now), 'erased')
  assert.equal((await member(sam)).role, 'member')
  assert.equal((await moderation.scope(sam)).siteWide, false)
})

test('cancelling brings the account back; a suspended one stays suspended', async () => {
  await deletion.request(xena, { channel: 'self_service' }, now)
  assert.equal(await deletion.cancel(xena, days(13)), true)
  const back = await member(xena)
  assert.deepEqual([back.active, back.deletionRequestedAt, back.deletionScheduledFor], [true, null, null])
  assert.deepEqual(await deletion.state(xena), { state: 'none' })
  const [request] = await requestsOf(xena)
  assert.deepEqual([request!.status, request!.closedAt], ['cancelled', days(13)])
  assert.equal(await deletion.cancel(xena, days(13)), false, 'nothing left to cancel')

  await moderation.setSuspended(sam, 'yemi', true)
  await deletion.request(yemi, { channel: 'self_service' }, now)
  await deletion.cancel(yemi, days(1))
  const suspended = await member(yemi)
  assert.deepEqual([suspended.active, suspended.status], [false, 'suspended'])
})

test('once the erase is due it is too late to cancel, and an erase is refused before then', async () => {
  await deletion.request(xena, { channel: 'self_service' }, now)
  await assert.rejects(deletion.erase(xena, days(13)), (err: unknown) => err instanceof AccountDeletionError && err.code === 'not_due')
  await assert.rejects(deletion.cancel(xena, days(14)), (err: unknown) => err instanceof AccountDeletionError && err.code === 'too_late')
  assert.equal(await deletion.erase(xena, days(14)), 'erased')
  await assert.rejects(deletion.request(xena, { channel: 'email' }, days(15)), (err: unknown) => err instanceof AccountDeletionError && err.code === 'erased')
})

test('a cancelled deletion is never erased', async () => {
  await deletion.request(xena, { channel: 'self_service' }, now)
  await deletion.cancel(xena, days(1))
  assert.equal(await deletion.erase(xena, days(20)), 'cancelled')
  assert.equal((await member(xena)).handle, 'xena')
  assert.equal(kratos.deleted.size, 0)
})

test('a deletion asked for by email completes the request recorded when it arrived', async () => {
  const [recorded] = await db
    .insert(privacyRequests)
    .values({ memberId: null, kind: 'deletion', channel: 'email', status: 'received', receivedAt: days(-3), dueBy: days(27) })
    .returning()
  await deletion.request(xena, { channel: 'email', handledBy: sam, requestId: recorded!.id }, now)
  const linked = await requestsOf(xena)
  assert.deepEqual(
    linked.map((r) => [r.id, r.status, r.receivedAt, r.dueBy, r.handledBy]),
    [[recorded!.id, 'in_progress', days(-3), days(27), sam]],
    'one request, still due from when it arrived',
  )
  await deletion.erase(xena, days(14))
  assert.equal((await requestsOf(xena))[0]!.status, 'completed')

  // Another member's request is not this account's to complete, and nothing changes.
  const [yemis] = await db
    .insert(privacyRequests)
    .values({ memberId: yemi, kind: 'deletion', channel: 'email', status: 'received', receivedAt: now, dueBy: days(30) })
    .returning()
  await assert.rejects(
    deletion.request(zara, { channel: 'email', requestId: yemis!.id }, now),
    (err: unknown) => err instanceof AccountDeletionError && err.code === 'no_request',
  )
  assert.equal((await member(zara)).active, true)
})

test('an emailed request for an account already waiting for deletion is linked to it and completed by the erase', async () => {
  await deletion.request(xena, { channel: 'self_service' }, now)
  // From an address no account has, so nobody's until the operator says whose.
  const [recorded] = await db
    .insert(privacyRequests)
    .values({ memberId: null, kind: 'deletion', channel: 'email', status: 'received', receivedAt: now, dueBy: days(30) })
    .returning()
  assert.deepEqual(await deletion.request(xena, { channel: 'email', handledBy: sam, requestId: recorded!.id }, days(1)), {
    scheduledFor: days(14),
    alreadyRequested: true,
  })
  const [linked] = await db.select().from(privacyRequests).where(eq(privacyRequests.id, recorded!.id))
  assert.deepEqual([linked!.memberId, linked!.status, linked!.handledBy], [xena, 'in_progress', sam])

  await deletion.erase(xena, days(14))
  assert.deepEqual((await requestsOf(xena)).map((r) => r.status), ['completed', 'completed'])
})

test('the erases due are the accounts past their time and not yet erased, longest waiting first', async () => {
  await deletion.request(xena, { channel: 'self_service' }, now)
  await deletion.request(yemi, { channel: 'email', immediate: true, handledBy: sam }, days(1))
  await deletion.request(zara, { channel: 'self_service' }, now)
  await deletion.cancel(zara, days(1))
  assert.deepEqual(await deletion.due(days(13)), [yemi])
  assert.deepEqual(await deletion.due(days(14)), [yemi, xena])
  await deletion.erase(yemi, days(14))
  assert.deepEqual(await deletion.due(days(14)), [xena])
})

test('reinstating a member waiting for deletion lifts the suspension but keeps them off the site', async () => {
  // Both ways of reinstating: a decided appeal, and directly.
  await moderation.setSuspended(sam, 'xena', true)
  await moderation.appeal(xena, 'it was a joke')
  await deletion.request(xena, { channel: 'self_service' }, now)
  const [appeal] = await db.select().from(reports).where(eq(reports.reason, 'appeal'))
  await moderation.resolve(sam, appeal!.id, 'reinstate_member')
  let row = await member(xena)
  assert.deepEqual([row.active, row.status], [false, null])

  await moderation.setSuspended(sam, 'yemi', true)
  await deletion.request(yemi, { channel: 'self_service' }, now)
  await moderation.setSuspended(sam, 'yemi', false)
  row = await member(yemi)
  assert.deepEqual([row.active, row.status], [false, null])

  // Cancelling then brings them back, as nothing else holds them off.
  await deletion.cancel(yemi, days(1))
  assert.equal((await member(yemi)).active, true)
})

test('a member waiting for deletion cannot appeal, but can still be suspended', async () => {
  await moderation.setSuspended(sam, 'xena', true)
  await deletion.request(xena, { channel: 'self_service' }, now)
  await assert.rejects(moderation.appeal(xena, 'please'), (err: unknown) => err instanceof ModerationTargetError && /waiting to be deleted/.test(err.message))

  await deletion.request(yemi, { channel: 'self_service' }, now)
  await moderation.setSuspended(sam, 'yemi', true)
  await deletion.cancel(yemi, days(1))
  const row = await member(yemi)
  assert.deepEqual([row.active, row.status], [false, 'suspended'])
})

test('like, reply and repost counts leave with the request, come back on a cancel, and stay right after the erase', async () => {
  const { id: target } = await postsService.create(zara, 'who wants suya?')
  await postsService.like(xena, target)
  await postsService.like(yemi, target)
  await postsService.create(xena, 'me!', { replyTo: target })
  await postsService.repost(xena, target)
  const counts = async () => {
    const p = await post(target)
    return [p.likeCount, p.replyCount, p.repostCount]
  }
  assert.deepEqual(await counts(), [2, 1, 1])
  await deletion.request(xena, { channel: 'self_service' }, now)
  assert.deepEqual(await counts(), [1, 0, 0])
  await deletion.cancel(xena, days(1))
  assert.deepEqual(await counts(), [2, 1, 1])
  await deletion.request(xena, { channel: 'self_service' }, days(1))
  await deletion.erase(xena, days(15))
  assert.deepEqual(await counts(), [1, 0, 0])
  // And what readers are shown agrees.
  assert.equal((await postsService.post(null, target))!.likeCount, 1)
})

test('community member counts leave with the request, come back on a cancel, and stay right after the erase', async () => {
  await db.insert(communities).values([
    { slug: 'lagos', name: 'Lagos', description: '' },
    { slug: 'abuja', name: 'Abuja', description: '' },
  ])
  const communitiesService = new CommunitiesService(db)
  await communitiesService.join(xena, 'lagos')
  await communitiesService.join(xena, 'abuja')
  await communitiesService.join(yemi, 'lagos')
  const counts = async () => (await communitiesService.list(null)).map((c) => [c.slug, c.memberCount])
  assert.deepEqual(await counts(), [['abuja', 1], ['lagos', 2]])
  await deletion.request(xena, { channel: 'self_service' }, now)
  assert.deepEqual(await counts(), [['abuja', 0], ['lagos', 1]])
  await deletion.cancel(xena, days(1))
  assert.deepEqual(await counts(), [['abuja', 1], ['lagos', 2]])
  // The erase deletes her memberships while she is inactive: nothing moves twice.
  await deletion.request(xena, { channel: 'self_service' }, days(1))
  await deletion.erase(xena, days(15))
  assert.deepEqual(await counts(), [['abuja', 0], ['lagos', 1]])
  assert.equal((await db.select().from(communityMemberships).where(eq(communityMemberships.memberId, xena))).length, 0)
})

test('the erase removes what is personal and keeps what is evidence', async () => {
  // Xena's life on HeyNaija, then a suspension, an appeal and a deletion.
  const [lagos] = await db.insert(communities).values({ slug: 'lagos', name: 'Lagos', description: '' }).returning()
  await moderation.setCommunityModerator('xena', 'lagos', true)
  const { id: zPost } = await postsService.create(zara, 'jollof or fried rice?')
  const { id: yPost } = await postsService.create(yemi, 'thanks @xena for the recipe')
  const { id: ordinary } = await postsService.create(xena, 'hello @yemi #jollof see https://example.com/page', { communitySlug: 'lagos', gif: { provider: 'giphy', id: 'danceHall1', description: 'a man dancing' } })
  const { id: quoted } = await postsService.create(xena, 'this one', { quote: zPost })
  const { id: reply } = await postsService.create(xena, 'jollof, obviously', { replyTo: zPost })
  const { id: reported } = await postsService.create(xena, 'you are all wrong', { gif: { provider: 'giphy', id: 'evidenceGif', description: 'rude gif' } })
  const { id: removed } = await postsService.create(xena, 'something awful')
  const { id: idea } = await postsService.create(xena, 'Dark mode\n\nplease')
  await db.insert(ideas).values([{ postId: idea, kind: 'problem', title: 'Dark mode' }, { postId: yPost, kind: 'idea', title: 'thanks' }])
  await db.insert(problemDetails).values({ postId: idea, page: '/settings', browser: 'Firefox', appVersion: 'abc123' })
  await db.insert(ideaVotes).values([{ postId: idea, memberId: yemi }, { postId: yPost, memberId: xena }])

  const ordinaryImage = await image(xena, 'post_image', ordinary)
  const evidenceImage = await image(xena, 'post_image', reported)
  const unused = await image(xena, 'post_image')
  const avatar = await image(xena, 'avatar')
  await db.update(members).set({ avatarMediaId: avatar }).where(eq(members.id, xena))
  const [pending] = await db.insert(media).values({ ownerId: xena, kind: 'post_image', status: 'pending', contentType: 'image/jpeg', bytes: 9 }).returning()
  store.objects.set(`uploads/posts/${pending!.id}`, Buffer.from('raw'))

  await postsService.like(xena, zPost)
  await postsService.repost(xena, zPost)
  await postsService.bookmark(xena, zPost)
  await postsService.like(yemi, ordinary)
  await membersService.follow(xena, 'yemi')
  await membersService.follow(yemi, 'xena')
  await membersService.block(xena, 'zara')
  await membersService.mute(sam, 'xena')
  await postsService.pinToProfile(xena, ordinary)
  await postsService.pinInCommunity(sam, ordinary)
  await db.insert(notificationOptOuts).values({ memberId: xena, kind: 'like' })
  await db.insert(pushSubscriptions).values({ memberId: xena, endpoint: 'https://push.example/x', p256dh: 'k', auth: 'a' })
  await db.insert(pushDevices).values({ memberId: xena, service: 'fcm', token: 'xena-android:APA91b', key: 'k' })
  await membersService.setFounder('xena', true)
  // The erase below runs at days(14). A hold is judged by that time, not the real clock:
  // one released 29 days before it is still running, one released 31 days before has run out.
  await db.insert(releasedHandles).values([
    { handle: 'xena_old', memberId: xena, releasedAt: days(14 - 29) },
    { handle: 'xena_older', memberId: xena, releasedAt: days(14 - 31) },
  ])
  await db.insert(invites).values({ codeHash: 'hash', note: 'for xena' })
  await db.insert(inviteRedemptions).values({ identityId: xena, codeHash: 'hash' })
  await db.insert(ageAssurances).values({ memberId: xena, band: '18_plus', method: 'self_declared' })
  await db.insert(governanceAuditLog).values({ subjectId: xena, event: 'age_declared', reason: '18_plus' })

  await moderation.report(yemi, { postId: reported }, 'harassment', 'she was rude to me')
  await moderation.report(zara, { postId: removed }, 'hate')
  const [removal] = await db.select().from(reports).where(eq(reports.postId, removed))
  await moderation.resolve(sam, removal!.id, 'remove_post')
  await moderation.report(xena, { postId: yPost }, 'spam', 'he keeps posting this')
  await moderation.setSuspended(sam, 'xena', true)
  await moderation.appeal(xena, 'I was provoked')

  await deletion.request(xena, { channel: 'self_service' }, now)
  assert.equal(await deletion.erase(xena, days(14)), 'erased')

  // The tombstone.
  const x = await member(xena)
  assert.deepEqual(
    [x.handle, x.displayName, x.bio, x.avatarMediaId, x.role, x.active, x.lastSeenAt, x.onboardedAt, x.emailNotifications, x.pinnedPostId, x.deletedAt],
    [tombstoneHandle(xena), null, '', null, 'member', false, null, null, false, null, days(14)],
  )
  assert.equal(x.status, 'suspended', 'the suspension stays on the record')

  // What she wrote: blanked, except what moderators looked at.
  for (const id of [ordinary, quoted, reply, idea]) {
    const p = await post(id)
    assert.deepEqual([p.text, p.linkUrl, p.quotePostId, p.deletedAt !== null], ['', null, null, true], id)
  }
  assert.deepEqual([(await post(ordinary)).gifProvider, (await post(ordinary)).gifId, (await post(ordinary)).gifAlt], [null, null, null], 'a GIF and its description go with the text')
  assert.deepEqual([(await post(reported)).gifProvider, (await post(reported)).gifId, (await post(reported)).gifAlt], ['giphy', 'evidenceGif', 'rude gif'], 'evidence keeps its GIF until the sweep, like its text')
  assert.equal((await post(reported)).text, 'you are all wrong')
  assert.equal((await post(removed)).text, 'something awful')
  assert.ok((await post(reported)).deletedAt && (await post(removed)).deletedAt)
  assert.equal(await count(postMentions, or(eq(postMentions.memberId, xena), eq(postMentions.postId, ordinary))), 0)
  assert.equal(await count(postHashtags, eq(postHashtags.postId, ordinary)), 0)
  assert.equal((await db.select().from(ideas).where(eq(ideas.postId, idea)))[0]!.title, '')
  assert.equal(await count(problemDetails, eq(problemDetails.postId, idea)), 0)
  assert.equal((await db.select().from(communities).where(eq(communities.id, lagos!.id)))[0]!.pinnedPostId, null)
  // Others' words about her stay as they wrote them.
  assert.equal((await post(yPost)).text, 'thanks @xena for the recipe')

  // What she did, and who she knew: gone. What others did is theirs.
  for (const [table, column] of [[likes, likes.memberId], [reposts, reposts.memberId], [bookmarks, bookmarks.memberId], [ideaVotes, ideaVotes.memberId]] as const) {
    assert.equal(await count(table, eq(column, xena)), 0)
  }
  assert.equal(await count(likes, eq(likes.memberId, yemi)), 1)
  assert.equal(await count(ideaVotes, eq(ideaVotes.memberId, yemi)), 1)
  assert.equal(await count(follows, or(eq(follows.followerId, xena), eq(follows.followeeId, xena))), 0)
  assert.equal(await count(blocks, or(eq(blocks.blockerId, xena), eq(blocks.blockedId, xena))), 0)
  assert.equal(await count(mutes, or(eq(mutes.muterId, xena), eq(mutes.mutedId, xena))), 0)
  assert.equal(await count(communityMemberships, eq(communityMemberships.memberId, xena)), 0)
  assert.equal(await count(notifications, or(eq(notifications.recipientId, xena), eq(notifications.actorId, xena))), 0)
  assert.equal(await count(notificationOptOuts, eq(notificationOptOuts.memberId, xena)), 0)
  assert.equal(await count(pushSubscriptions, eq(pushSubscriptions.memberId, xena)), 0)
  assert.equal(await count(pushDevices, eq(pushDevices.memberId, xena)), 0)
  assert.equal(await count(profileBadges, eq(profileBadges.memberId, xena)), 0)
  assert.equal(await count(inviteRedemptions, eq(inviteRedemptions.identityId, xena)), 0)
  assert.equal(await count(invites, eq(invites.codeHash, 'hash')), 1, 'the invite itself is the operator’s record')
  assert.equal(await count(ageAssurances, eq(ageAssurances.memberId, xena)), 0)
  assert.equal(await count(governanceAuditLog, and(eq(governanceAuditLog.subjectId, xena), eq(governanceAuditLog.event, 'age_declared'))), 1)

  // Handles: her own held, an old hold still running kept, one that ran out gone.
  const held = await db.select({ handle: releasedHandles.handle }).from(releasedHandles).where(eq(releasedHandles.memberId, xena))
  assert.deepEqual(held.map((h) => h.handle).sort(), ['xena', 'xena_old'])

  // Moderation records: all kept. Her report stays open and hers; her appeal is closed.
  const hers = await db.select().from(reports).where(eq(reports.reporterId, xena))
  assert.deepEqual(hers.map((r) => [r.reason, r.status, r.details, r.resolvedBy]).sort(), [
    ['appeal', 'dismissed', 'I was provoked', null],
    ['spam', 'open', 'he keeps posting this', null],
  ])
  assert.equal(await count(reports, eq(reports.postId, reported)), 1)
  assert.equal(await count(moderationActions, or(eq(moderationActions.memberId, xena), eq(moderationActions.postId, removed))), 2)

  // Images: evidence kept privately, everything else deleted and purged from the CDN.
  const statuses = Object.fromEntries((await db.select().from(media).where(eq(media.ownerId, xena))).map((m) => [m.id, m.status]))
  assert.deepEqual(statuses, { [ordinaryImage]: 'deleted', [evidenceImage]: 'quarantined', [unused]: 'deleted', [avatar]: 'deleted', [pending!.id]: 'deleted' })
  assert.deepEqual(store.keys('media'), [])
  assert.deepEqual(store.keys('uploads'), [`uploads/quarantine/posts/${evidenceImage}/1600.webp`, `uploads/quarantine/posts/${evidenceImage}/640.webp`])
  for (const id of [ordinaryImage, unused, evidenceImage]) assert.ok(jobs.purged.includes(`posts/${id}/640.webp`), id)
  assert.ok(jobs.purged.includes(`avatars/${avatar}/256.webp`))

  // Kratos, the request and the last email.
  assert.ok(kratos.deleted.has(xena))
  const [request] = await requestsOf(xena)
  assert.deepEqual([request!.status, request!.closedAt], ['completed', days(14)])
  assert.deepEqual(notices.erasedTo, [`${xena}@example.test`])
  assert.deepEqual(await deletion.state(xena), { state: 'erased' })
})

test('a photo is kept privately while a report about the account is still open', async () => {
  const avatar = await image(xena, 'avatar')
  await db.update(members).set({ avatarMediaId: avatar }).where(eq(members.id, xena))
  await moderation.report(yemi, { handle: 'xena' }, 'harassment', 'look at her photo')
  await deletion.request(xena, { channel: 'self_service' }, now)
  await deletion.erase(xena, days(14))
  assert.equal((await db.select().from(media).where(eq(media.id, avatar)))[0]!.status, 'quarantined')
  assert.deepEqual(store.keys('media'), [])
  assert.equal((await member(xena)).avatarMediaId, null)
})

test('a community photo they uploaded is the community’s: it stays, reported or not', async () => {
  const [lagos, abuja] = await db
    .insert(communities)
    .values([
      { slug: 'lagos', name: 'Lagos', description: '' },
      { slug: 'abuja', name: 'Abuja', description: '' },
    ])
    .returning({ id: communities.id })
  const photoOf = async (communityId: string) => {
    const [row] = await db
      .insert(media)
      .values({ ownerId: xena, kind: 'community_photo', status: 'ready', contentType: 'image/webp', bytes: 1, communityId, readyAt: now })
      .returning({ id: media.id })
    for (const px of [96, 256]) store.objects.set(`media/community-photos/${row!.id}/${px}.webp`, Buffer.from('img'))
    await db.update(communities).set({ photoMediaId: row!.id }).where(eq(communities.id, communityId))
    return row!.id
  }
  const plain = await photoOf(lagos!.id)
  const reported = await photoOf(abuja!.id)
  await moderation.report(yemi, { communitySlug: 'abuja' }, 'hate')

  await deletion.request(xena, { channel: 'self_service' }, now)
  await deletion.erase(xena, days(14))

  const statusOf = async (id: string) => (await db.select().from(media).where(eq(media.id, id)))[0]!.status
  assert.deepEqual([await statusOf(plain), await statusOf(reported)], ['ready', 'ready'])
  assert.equal(store.keys('media').filter((k) => k.startsWith('media/community-photos/')).length, 4)
  assert.deepEqual(store.keys('uploads'), [])
  assert.ok(!jobs.purged.some((k) => k.startsWith('community-photos/')), 'nothing purged from the CDN')
  const photos = await db.select({ slug: communities.slug, photo: communities.photoMediaId }).from(communities)
  assert.deepEqual(Object.fromEntries(photos.map((c) => [c.slug, c.photo])), { lagos: plain, abuja: reported })
  // The report still reaches site moderators, who can take the photo down as before.
  const [item] = await moderation.queue(sam)
  assert.equal(item!.communityPhoto!.slug, 'abuja')
})

test('the erase takes their schools, years and hides; schools they added stay for others, without their name (docs/adr/0050)', async () => {
  const [school] = await db.insert(orgs).values({ slug: 'kings-college-lagos', kind: 'secondary_school', createdBy: xena }).returning({ id: orgs.id })
  const orgId = school!.id
  await db.insert(orgNames).values({ orgId, name: "King's College", searchName: 'kings college', createdBy: xena })
  await db.insert(orgSites).values({ orgId, country: 'NG', state: 'lagos', town: 'Lagos Island', createdBy: xena })
  await db.insert(memberOrgs).values([
    { memberId: xena, orgId, startYear: 2003, endYear: 2009, findable: 'years' },
    { memberId: yemi, orgId, startYear: 2004, endYear: 2010 },
    { memberId: zara, orgId, startYear: 2004, endYear: 2009, findable: 'years' },
  ])
  // "I don't know this person" (docs/adr/0051), said by them and about them, goes too; others' stays.
  await db.insert(orgUnknowns).values([
    { memberId: xena, orgId, otherId: yemi },
    { memberId: zara, orgId, otherId: xena },
    { memberId: zara, orgId, otherId: yemi },
  ])
  // Their choices about their circles (docs/adr/0053) go; others' stay.
  const [circle] = await db.insert(circles).values({ orgId, kind: 'set', year: 2009 }).returning({ id: circles.id })
  await db.insert(circleChoices).values([
    { circleId: circle!.id, memberId: xena, inFollowing: false },
    { circleId: circle!.id, memberId: zara, leftAt: new Date() },
  ])

  await deletion.request(xena, { channel: 'self_service' }, now)
  await deletion.erase(xena, days(14))
  assert.deepEqual((await db.select({ memberId: circleChoices.memberId }).from(circleChoices)).map((row) => row.memberId), [zara])

  assert.deepEqual(
    (await db.select({ memberId: memberOrgs.memberId }).from(memberOrgs)).map((row) => row.memberId),
    [yemi, zara],
  )
  assert.deepEqual(
    (await db.select().from(orgUnknowns)).map(({ memberId, otherId }) => ({ memberId, otherId })),
    [{ memberId: zara, otherId: yemi }],
  )
  assert.equal((await db.select().from(orgs))[0]!.createdBy, null)
  assert.equal((await db.select().from(orgNames))[0]!.createdBy, null)
  assert.equal((await db.select().from(orgSites))[0]!.createdBy, null)
})

test('the handle is held for 30 days and leads nowhere; the tombstone cannot be found', async () => {
  await deletion.request(xena, { channel: 'self_service' }, now)
  await deletion.erase(xena, days(14))
  assert.equal(await membersService.handleHeld('xena', null), true, 'nobody can sign up with it')
  assert.equal(await membersService.handleHeld('xena', yemi), true, 'nor rename to it')
  assert.equal(await membersService.movedTo(null, 'xena'), null)
  assert.equal(await membersService.profile(null, 'xena'), null)
  assert.equal(await membersService.profile(null, tombstoneHandle(xena)), null)
  assert.deepEqual(await membersService.search(null, 'deleted', 10), [])
  assert.match(tombstoneHandle(xena), /^deleted-[0-9a-f]{8}$/)
})

test('other people’s conversations keep their place around an erased account’s posts', async () => {
  const { id: root } = await postsService.create(zara, 'favourite street food?')
  const { id: hers } = await postsService.create(xena, 'boli and fish', { replyTo: root })
  const { id: answer } = await postsService.create(yemi, 'with groundnut!', { replyTo: hers })
  await postsService.create(xena, 'also suya', { replyTo: root })

  // Waiting for deletion she is hidden like a suspended member, branch and all.
  await deletion.request(xena, { channel: 'self_service' }, now)
  assert.deepEqual((await postsService.thread(zara, root))!.replies.map((r) => r.id), [])

  // Erased, her reply with an answer under it is a placeholder; the other is gone.
  await deletion.erase(xena, days(14))
  const replies = (await postsService.thread(zara, root))!.replies
  assert.deepEqual(replies.map((r) => [r.id, r.unavailable === true]), [[hers, true]])
  const thread = (await postsService.thread(null, answer))!
  assert.deepEqual(thread.ancestors.map((p) => [p.id, p.deleted, p.text]), [[root, false, 'favourite street food?'], [hers, true, '']])
  assert.equal(thread.post.text, 'with groundnut!')
  assert.equal(await postsService.thread(null, hers), null)
})

test('another member’s export still works and holds nothing of the erased account', async () => {
  const { id: hers } = await postsService.create(xena, 'my secret recipe')
  await db.update(members).set({ displayName: 'Xena Okafor' }).where(eq(members.id, xena))
  await postsService.create(yemi, 'thanks @xena')
  await postsService.like(yemi, hers)
  await membersService.follow(yemi, 'xena')
  await membersService.follow(xena, 'yemi')
  await membersService.mute(yemi, 'xena')
  await deletion.request(xena, { channel: 'self_service' }, now)
  await deletion.erase(xena, days(14))

  const exported = (await new ExportService(db).export(yemi, 'yemi@example.test'))!
  assert.deepEqual(exported.posts.map((p) => [p.text, p.mentions]), [['thanks @xena', []]])
  assert.deepEqual(exported.likes.map((l) => l.postId), [hers])
  assert.deepEqual([exported.following, exported.followers, exported.muted], [[], [], []])
  const json = JSON.stringify(exported)
  for (const trace of ['Xena Okafor', 'I love jollof', 'my secret recipe', tombstoneHandle(xena)]) assert.ok(!json.includes(trace), trace)
})

test('the erase is safe to repeat after a failure at any step', async () => {
  for (const failure of ['address', 'sessions', 'files', 'email', 'deactivate', 'identity'] as const) {
    const id = randomUUID()
    await db.insert(members).values({ id, handle: `m_${failure}` })
    const { id: postId } = await postsService.create(id, `post by ${failure}`)
    const picture = await image(id, 'post_image', postId)
    await deletion.request(id, { channel: 'self_service' }, now)

    if (failure === 'files') failFiles = true
    else if (failure === 'email') notices.failErased = true
    else kratos.failing.add(failure)
    await assert.rejects(deletion.erase(id, days(14)), failure)
    assert.equal((await member(id)).deletedAt, null, failure)
    assert.equal((await requestsOf(id))[0]!.status, 'in_progress', failure)

    failFiles = false
    notices.failErased = false
    kratos.failing.clear()
    assert.equal(await deletion.erase(id, days(14)), 'erased', failure)
    assert.equal(await deletion.erase(id, days(15)), 'already_erased', failure)

    const row = await member(id)
    assert.deepEqual([row.handle, row.deletedAt], [tombstoneHandle(id), days(14)], failure)
    assert.equal((await post(postId)).text, '', failure)
    assert.equal(store.keys('media').some((k) => k.includes(picture)), false, failure)
    assert.ok(kratos.deleted.has(id), failure)
    assert.equal((await requestsOf(id))[0]!.status, 'completed', failure)
    // Held once, whichever attempt got that far.
    assert.deepEqual((await db.select().from(releasedHandles).where(eq(releasedHandles.memberId, id))).map((h) => h.handle), [`m_${failure}`])
    // The last email went out once, or twice when switching the identity off failed just after it.
    const sent = notices.erasedTo.filter((to) => to === `${id}@example.test`).length
    assert.equal(sent, failure === 'deactivate' ? 2 : 1, failure)
  }
})

test('an erase that keeps failing after the last email does not send it again', async () => {
  await deletion.request(xena, { channel: 'self_service' }, now)
  kratos.failing.add('identity')
  for (let attempt = 0; attempt < 3; attempt++) await assert.rejects(deletion.erase(xena, days(14)))
  kratos.failing.clear()
  assert.equal(await deletion.erase(xena, days(14)), 'erased')
  assert.deepEqual(notices.erasedTo, [`${xena}@example.test`])
})

test('an erased account is notified of nothing', async () => {
  await deletion.request(xena, { channel: 'self_service' }, now)
  await deletion.erase(xena, days(14))
  await notify(db, [
    { recipientId: xena, kind: 'report_resolved', detail: 'actioned' },
    { recipientId: yemi, kind: 'report_resolved', detail: 'actioned' },
  ])
  const told = await db.select({ recipientId: notifications.recipientId }).from(notifications)
  assert.deepEqual(told.map((n) => n.recipientId), [yemi])
})

/** A poll on `postId` with two options; returns the option ids. */
async function poll(postId: string) {
  await db.insert(postPolls).values({ postId })
  const options = await db
    .insert(pollOptions)
    .values([{ postId, position: 0, text: 'jollof' }, { postId, position: 1, text: 'fried rice' }])
    .returning({ id: pollOptions.id })
  return options.map((o) => o.id) as [string, string]
}

test('polls: their votes go without moving a count, a poll on an ordinary post goes, one on an evidence post stays', async () => {
  const { id: zPost } = await postsService.create(zara, 'jollof or fried rice?')
  const [jollof, rice] = await poll(zPost)
  await db.insert(pollVotes).values([
    { postId: zPost, optionId: jollof, memberId: xena },
    { postId: zPost, optionId: jollof, memberId: yemi },
    { postId: zPost, optionId: rice, memberId: zara },
  ])
  const { id: ordinary } = await postsService.create(xena, 'which one?')
  const [oA] = await poll(ordinary)
  await db.insert(pollVotes).values({ postId: ordinary, optionId: oA, memberId: yemi })
  const { id: reported } = await postsService.create(xena, 'which one, reported?')
  const [rA] = await poll(reported)
  await db.insert(pollVotes).values({ postId: reported, optionId: rA, memberId: yemi })
  await moderation.report(yemi, { postId: reported }, 'spam')

  const tallies = async () => ({
    options: (await db.select({ id: pollOptions.id, n: pollOptions.voteCount }).from(pollOptions).where(eq(pollOptions.postId, zPost))).sort((a, b) => a.id.localeCompare(b.id)),
    voters: (await db.select().from(postPolls).where(eq(postPolls.postId, zPost)))[0]!.voterCount,
  })
  assert.equal((await tallies()).voters, 3)
  await deletion.request(xena, { channel: 'self_service' }, now)
  // Her vote left the counts with the request.
  const afterRequest = await tallies()
  assert.equal(afterRequest.voters, 2)
  assert.deepEqual(afterRequest.options.find((o) => o.id === jollof)!.n, 1)

  await deletion.erase(xena, days(14))

  assert.equal(await count(pollVotes, eq(pollVotes.memberId, xena)), 0)
  assert.equal(await count(pollVotes, eq(pollVotes.postId, zPost)), 2, 'other members’ votes stay')
  assert.deepEqual(await tallies(), afterRequest, 'the erase moves no count')
  assert.equal(await count(postPolls, eq(postPolls.postId, ordinary)), 0)
  assert.equal(await count(pollOptions, eq(pollOptions.postId, ordinary)), 0)
  assert.equal(await count(pollVotes, eq(pollVotes.postId, ordinary)), 0)
  assert.equal(await count(postPolls, eq(postPolls.postId, reported)), 1, 'evidence keeps its poll until the sweep')
  assert.equal(await count(pollOptions, eq(pollOptions.postId, reported)), 2)
  assert.equal(await count(pollVotes, eq(pollVotes.postId, reported)), 1)
  assert.equal(await count(postPolls, eq(postPolls.postId, zPost)), 1)
})

test('Gists: their place in other Gists goes, the Gists they hosted go with everyone’s place in them', async () => {
  const [theirs, zaras] = await db
    .insert(gists)
    .values([{ hostId: xena, title: 'Xena’s room', status: 'ended' }, { hostId: zara, title: 'Zara’s room' }])
    .returning({ id: gists.id })
  await db.insert(gistMembers).values([
    { gistId: theirs!.id, memberId: xena, role: 'host' },
    { gistId: theirs!.id, memberId: yemi },
    { gistId: zaras!.id, memberId: zara, role: 'host' },
    { gistId: zaras!.id, memberId: xena, role: 'speaker' },
    { gistId: zaras!.id, memberId: yemi, role: 'speaker', roleChangedBy: xena },
  ])

  await deletion.request(xena, { channel: 'self_service' }, now)
  await deletion.erase(xena, days(14))

  assert.deepEqual(gistsEnded, [`${xena} with 1 Gists`], 'a live one is ended, room and all, while its rows are still there')
  assert.equal(await count(gists, eq(gists.hostId, xena)), 0)
  assert.equal(await count(gistMembers, eq(gistMembers.gistId, theirs!.id)), 0, 'nobody keeps a place in a Gist without its host')
  assert.equal(await count(gistMembers, eq(gistMembers.memberId, xena)), 0)
  assert.equal(await count(gists, eq(gists.id, zaras!.id)), 1, 'another member’s Gist stays')
  const left = await db.select().from(gistMembers).where(eq(gistMembers.gistId, zaras!.id))
  assert.deepEqual(left.map((r) => [r.memberId, r.roleChangedBy]).sort(), [[yemi, xena], [zara, null]].sort(), 'a role change naming her stays, pointing at the tombstone')
})

test('Gists: their scheduled Gists end and go, with every reminder on them; their own reminders go too', async () => {
  const later = new Date(now.getTime() + 3 * 24 * 3600_000)
  const [theirs, zaras] = await db
    .insert(gists)
    .values([
      { hostId: xena, title: 'Xena’s plan', status: 'scheduled', scheduledFor: later },
      { hostId: zara, title: 'Zara’s plan', status: 'scheduled', scheduledFor: later },
    ])
    .returning({ id: gists.id })
  await db.insert(gistMembers).values([
    { gistId: theirs!.id, memberId: xena, role: 'host' },
    { gistId: zaras!.id, memberId: zara, role: 'host' },
  ])
  await db.insert(gistReminders).values([
    { gistId: theirs!.id, memberId: yemi },
    { gistId: zaras!.id, memberId: xena },
    { gistId: zaras!.id, memberId: yemi },
  ])

  await deletion.request(xena, { channel: 'self_service' }, now)
  await deletion.erase(xena, days(14))

  assert.equal(await count(gists, eq(gists.id, theirs!.id)), 0, 'their scheduled Gist goes')
  assert.equal(await count(gistReminders, eq(gistReminders.memberId, xena)), 0)
  assert.deepEqual(
    (await db.select().from(gistReminders)).map((r) => [r.gistId, r.memberId]),
    [[zaras!.id, yemi]],
    'only another member’s reminder on another member’s Gist is left',
  )
})

test('Gists: one they hosted that was reported stays as evidence, with the report’s record of who was in it', async () => {
  const [reported, plain] = await db
    .insert(gists)
    .values([{ hostId: xena, title: 'Reported room', status: 'ended' }, { hostId: xena, title: 'Quiet room', status: 'ended' }])
    .returning({ id: gists.id })
  await db.insert(gistMembers).values([
    { gistId: reported!.id, memberId: xena, role: 'host' },
    { gistId: reported!.id, memberId: yemi },
  ])
  const [report] = await db.insert(reports).values({ reporterId: yemi, gistId: reported!.id, reason: 'harassment' }).returning({ id: reports.id })
  await db.insert(gistReportParticipants).values([
    { reportId: report!.id, memberId: xena, role: 'host' },
    { reportId: report!.id, memberId: yemi, role: 'listener' },
  ])

  await deletion.request(xena, { channel: 'self_service' }, now)
  await deletion.erase(xena, days(14))

  assert.equal(await count(gists, eq(gists.id, reported!.id)), 1, 'the reported Gist stays, its host now the tombstone')
  assert.equal(await count(gists, eq(gists.id, plain!.id)), 0)
  assert.equal(await count(gistMembers, eq(gistMembers.gistId, reported!.id)), 0, 'places in it go; the report keeps its own record')
  assert.equal(await count(gistReportParticipants, eq(gistReportParticipants.reportId, report!.id)), 2)
  assert.equal(await count(reports, eq(reports.id, report!.id)), 1)
})

test('Gists: one they hosted with replies stays as a tombstone with a blank title; their own replies are erased, other people’s stay unreachable', async () => {
  const [room, empty] = await db
    .insert(gists)
    .values([{ hostId: xena, title: 'Xena’s secret title', status: 'ended' }, { hostId: xena, title: 'No replies here', status: 'ended' }])
    .returning({ id: gists.id })
  await db.insert(gistMembers).values([{ gistId: room!.id, memberId: xena, role: 'host' }, { gistId: empty!.id, memberId: xena, role: 'host' }])
  const hers = await db.insert(posts).values({ authorId: xena, text: 'I said this in my room', gistId: room!.id }).returning({ id: posts.id })
  const theirs = await db.insert(posts).values({ authorId: yemi, text: 'Yemi’s reply', gistId: room!.id }).returning({ id: posts.id })

  await deletion.request(xena, { channel: 'self_service' }, now)
  await deletion.erase(xena, days(14))

  const [tomb] = await db.select().from(gists).where(eq(gists.id, room!.id))
  assert.equal(tomb!.title, 'Deleted Gist')
  assert.equal(tomb!.hostId, xena)
  assert.equal(await count(gists, eq(gists.id, empty!.id)), 0)
  const [own] = await db.select().from(posts).where(eq(posts.id, hers[0]!.id))
  assert.equal(own!.text, '')
  assert.notEqual(own!.deletedAt, null)
  const [other] = await db.select().from(posts).where(eq(posts.id, theirs[0]!.id))
  assert.equal(other!.text, 'Yemi’s reply')
  assert.equal(other!.deletedAt, null)
})

test('Gists: one they hosted whose only replies are their own goes entirely; one with another member’s reply stays', async () => {
  const [alone, shared] = await db
    .insert(gists)
    .values([{ hostId: xena, title: 'Only me', status: 'ended' }, { hostId: xena, title: 'Not only me', status: 'ended' }])
    .returning({ id: gists.id })
  await db.insert(gistMembers).values([{ gistId: alone!.id, memberId: xena, role: 'host' }, { gistId: shared!.id, memberId: xena, role: 'host' }])
  await db.insert(posts).values([
    { authorId: xena, text: 'talking to myself', gistId: alone!.id },
    { authorId: xena, text: 'my room', gistId: shared!.id },
    { authorId: yemi, text: 'Yemi was here', gistId: shared!.id },
  ])

  await deletion.request(xena, { channel: 'self_service' }, now)
  await deletion.erase(xena, days(14))

  assert.equal(await count(gists, eq(gists.id, alone!.id)), 0, 'no tombstone for a Gist nobody else replied in')
  assert.equal(await count(posts, eq(posts.gistId, alone!.id)), 0)
  const [kept] = await db.select().from(gists).where(eq(gists.id, shared!.id))
  assert.equal(kept!.title, 'Deleted Gist')
})

test('feature flags: they leave every allow-list; one that held only them goes off for everyone, and the log shows the tombstone', async () => {
  const flags = new FeatureFlags(db, 'production')
  await flags.set(sam, 'polls', { enabled: null, handles: ['xena'] })
  await flags.set(sam, 'reposts', { enabled: null, handles: ['xena', 'yemi'] })
  // A change she made, as a site moderator would.
  await flags.set(xena, 'quotePosts', { enabled: false })
  assert.equal(await flags.isEnabled('polls', yemi), false, 'on for her only')

  await deletion.request(xena, { channel: 'self_service' }, now)
  await deletion.erase(xena, days(14))

  assert.equal(await count(featureFlagMembers, eq(featureFlagMembers.memberId, xena)), 0)
  assert.deepEqual(
    (await db.select().from(featureFlagMembers).where(eq(featureFlagMembers.flagKey, 'reposts'))).map((r) => r.memberId),
    [yemi],
    'a list with others on it keeps them',
  )
  const [polls] = await db.select().from(featureFlags).where(eq(featureFlags.key, 'polls'))
  assert.equal(polls?.enabled, false, 'off for everyone, as it was for everyone but her, not back to its default (on)')
  const fresh = new FeatureFlags(db, 'production')
  assert.equal(await fresh.isEnabled('polls', yemi), false)
  assert.equal(await fresh.isEnabled('reposts', yemi), true)
  assert.equal(await fresh.isEnabled('reposts', zara), false)

  const erased = await db.select().from(featureFlagChanges).where(isNull(featureFlagChanges.actorId))
  assert.deepEqual(
    erased.map((c) => [c.flagKey, c.before, c.after]).sort(),
    [
      ['polls', { enabled: null, memberIds: [xena] }, { enabled: false, memberIds: [] }],
      ['reposts', { enabled: null, memberIds: [xena, yemi].sort() }, { enabled: null, memberIds: [yemi] }],
    ],
    'each change the erase made is logged, with no admin named',
  )
  const log = (await fresh.describe()).changes
  assert.ok(!JSON.stringify(log).includes('xena'), 'her handle is nowhere in the log')
  assert.equal(log.find((c) => c.flagKey === 'quotePosts')?.actorHandle, tombstoneHandle(xena), 'a change she made shows the tombstone')
  assert.deepEqual(log.find((c) => c.flagKey === 'polls' && c.actorHandle === null)?.before.handles, [tombstoneHandle(xena)])

  // Safe to repeat.
  await removeFromAllowLists(db, xena)
  assert.equal(await count(featureFlagChanges, isNull(featureFlagChanges.actorId)), 2)
})

test('Games: their stats, scores, entries and history go; a competition they created stays', async () => {
  const [season] = await db
    .insert(gameSeasons)
    .values({ slug: '2026-10', startsAt: new Date('2026-10-01T00:00:00Z'), endsAt: new Date('2026-11-01T00:00:00Z') })
    .returning({ id: gameSeasons.id })
  const [competition] = await db
    .insert(competitions)
    .values({
      game: 'keno',
      name: 'October draw',
      format: 'points',
      eligibility: 'open',
      entryOpensAt: days(-10),
      entryClosesAt: days(-5),
      startsAt: days(-5),
      endsAt: days(-1),
      standingsSource: 'keno_points',
      createdBy: xena,
    })
    .returning({ id: competitions.id })
  for (const id of [xena, yemi]) {
    await db.insert(gameProfiles).values({ memberId: id, game: 'keno', stats: { rounds: 3 } })
    await db.insert(seasonScores).values({ seasonId: season!.id, memberId: id, game: 'keno', points: 10, xp: 5 })
    await db.insert(competitionEntries).values({ competitionId: competition!.id, memberId: id })
    await db.insert(gameEvents).values({ game: 'keno', kind: 'round_played', memberId: id, competitionId: competition!.id })
  }

  await deletion.request(xena, { channel: 'self_service' }, now)
  await deletion.erase(xena, days(14))

  for (const [table, column] of [
    [gameProfiles, gameProfiles.memberId],
    [seasonScores, seasonScores.memberId],
    [competitionEntries, competitionEntries.memberId],
    [gameEvents, gameEvents.memberId],
  ] as const) {
    assert.equal(await count(table, eq(column, xena)), 0)
    assert.equal(await count(table, eq(column, yemi)), 1, 'another member’s rows stay')
  }
  assert.equal(await count(competitions, eq(competitions.createdBy, xena)), 1, 'the competition stays, pointing at the tombstone')
})

test('Chess: their Lichess account, any linking under way and every challenge they were in go, notifications with them', async () => {
  await db.insert(lichessAccounts).values([
    { memberId: xena, lichessId: 'xena', username: 'Xena', tokenBox: 'v1.sealed', scopes: 'challenge:write' },
    { memberId: yemi, lichessId: 'yemi', username: 'Yemi', tokenBox: 'v1.sealed', scopes: 'challenge:write' },
  ])
  await db.insert(lichessLinkAttempts).values({ stateHash: 'h', memberId: xena, verifierBox: 'v1.sealed', expiresAt: days(1) })
  const [theirs] = await db
    .insert(chessChallenges)
    .values({ challengerId: xena, challengedId: yemi, rated: true, clockLimit: 600, clockIncrement: 5, expiresAt: days(1) })
    .returning({ id: chessChallenges.id })
  await db.insert(chessChallenges).values({ challengerId: yemi, challengedId: zara, rated: false, days: 3, expiresAt: days(7) })
  await db.insert(notifications).values({ recipientId: yemi, kind: 'chess_challenge', actorId: xena, challengeId: theirs!.id })
  await db.insert(chessGames).values({ id: 'gm000001', whiteId: xena, blackId: yemi, rated: true, clockLimit: 600, clockIncrement: 5, challengeId: theirs!.id })
  await db.insert(notifications).values({ recipientId: xena, kind: 'chess_game_started', actorId: yemi, gameId: 'gm000001' })

  await deletion.request(xena, { channel: 'self_service' }, now)
  await deletion.erase(xena, days(14))

  assert.equal(await count(lichessAccounts, eq(lichessAccounts.memberId, xena)), 0)
  assert.equal(await count(lichessAccounts, eq(lichessAccounts.memberId, yemi)), 1)
  assert.equal(await count(lichessLinkAttempts, eq(lichessLinkAttempts.memberId, xena)), 0)
  assert.equal(await count(chessChallenges, eq(chessChallenges.challengerId, xena)), 0)
  assert.equal(await count(chessChallenges, eq(chessChallenges.challengerId, yemi)), 1, 'other members’ challenges stay')
  assert.equal(await count(notifications, eq(notifications.kind, 'chess_challenge')), 0)
  assert.equal(await count(chessGames, eq(chessGames.whiteId, xena)), 0, 'their games go too')
})

test('Keno: their tickets go; the shared rounds and other members’ tickets stay', async () => {
  const [round] = await db.insert(kenoRounds).values({ drawsAt: days(1), seedHash: 'h', seedSealed: 's' }).returning()
  await db.insert(kenoTickets).values([
    { memberId: xena, roundNumber: round!.number, numbers: [1, 2, 3], tableVersion: 'v1' },
    { memberId: yemi, roundNumber: round!.number, numbers: [4], tableVersion: 'v1' },
  ])
  await deletion.request(xena, { channel: 'self_service' }, now)
  await deletion.erase(xena, days(14))
  assert.equal(await count(kenoTickets, eq(kenoTickets.memberId, xena)), 0)
  assert.equal(await count(kenoTickets, eq(kenoTickets.memberId, yemi)), 1)
  assert.equal(await count(kenoRounds, eq(kenoRounds.number, round!.number)), 1)
})

test('Trivia: their answers and results go; a round they host is called off, their questions blanked and its poster dropped', async () => {
  const [played] = await db.insert(triviaRounds).values({ hostId: sam, title: 'Anime night', status: 'published', startsAt: days(-1) }).returning()
  const [q] = await db
    .insert(triviaQuestions)
    .values({ roundId: played!.id, position: 1, kind: 'choice', prompt: 'Who?', choices: ['A', 'B'], correctChoice: 0, opensAt: days(-1), closesAt: days(-0.9), judgedAt: days(-0.9) })
    .returning()
  await db.insert(triviaAnswers).values([
    { questionId: q!.id, memberId: xena, roundId: played!.id, choice: 0, correct: true, place: 1, points: 15 },
    { questionId: q!.id, memberId: yemi, roundId: played!.id, choice: 0, correct: true, place: 2, points: 13 },
  ])
  await db.insert(triviaResults).values([
    { roundId: played!.id, memberId: xena, points: 15, rightCount: 1, firsts: 1, timeMs: 900, place: 1 },
    { roundId: played!.id, memberId: yemi, points: 13, rightCount: 1, firsts: 0, timeMs: 1200, place: 2 },
  ])
  const [poster] = await db
    .insert(media)
    .values({ ownerId: xena, kind: 'post_image', status: 'ready', contentType: 'image/webp', bytes: 1000, width: 800, height: 600, readyAt: now })
    .returning({ id: media.id })
  const [hosted] = await db
    .insert(triviaRounds)
    .values({ hostId: xena, title: 'Xena’s round', status: 'draft', startsAt: days(2), posterImageId: poster!.id, posterAlt: 'Her poster' })
    .returning()
  await db.insert(triviaQuestions).values({ roundId: hosted!.id, position: 1, kind: 'typed', prompt: 'Her question', accepted: ['Her answer'], explanation: 'Her note' })

  await deletion.request(xena, { channel: 'self_service' }, now)
  await deletion.erase(xena, days(14))

  assert.equal(await count(triviaAnswers, eq(triviaAnswers.memberId, xena)), 0)
  assert.equal(await count(triviaResults, eq(triviaResults.memberId, xena)), 0)
  assert.equal(await count(triviaResults, eq(triviaResults.memberId, yemi)), 1, 'other players keep their places and points')
  const [theirs] = await db.select().from(triviaRounds).where(eq(triviaRounds.id, hosted!.id))
  assert.equal(theirs!.status, 'cancelled')
  assert.deepEqual(theirs!.endedAt, days(14), 'it ended when the erase ran')
  assert.equal(theirs!.title, '')
  assert.deepEqual([theirs!.posterImageId, theirs!.posterAlt], [null, ''])
  const [blank] = await db.select().from(triviaQuestions).where(eq(triviaQuestions.roundId, hosted!.id))
  assert.deepEqual([blank!.prompt, blank!.accepted, blank!.explanation], ['', null, null])
  const [other] = await db.select().from(triviaQuestions).where(eq(triviaQuestions.id, q!.id))
  assert.equal(other!.prompt, 'Who?', 'rounds others hosted are untouched')
})

// --- Video (ADR 0019): the new tables are covered by the erase inventory ---

/** A video of `owner`'s in `status`, with the files that state has, and the scan rows. */
async function video(owner: string, status: typeof media.$inferInsert['status'], postId: string | null = null) {
  const [row] = await db
    .insert(media)
    .values({ ownerId: owner, kind: 'post_video', status, contentType: 'video/mp4', bytes: 1000, width: 640, height: 360, postId, position: postId ? 0 : null, readyAt: now })
    .returning({ id: media.id })
  const id = row!.id
  await db.insert(videoDetails).values({ mediaId: id, durationMs: 9000, width: 640, height: 360, scanResult: status === 'ready' ? 'clear' : 'unscanned', originalSha256: 'ab'.repeat(32), uploadId: status === 'uploading' ? `up-${id}` : null, partSize: 5 * 1024 * 1024 })
  if (status === 'ready') {
    await db.insert(videoRenditions).values({ mediaId: id, height: 360, width: 640, bytes: 3000, bitrateKbps: 600 })
    for (const key of [playlistKey(id, 360), posterKey(id)]) videoStore.objects.set(`media/${key}`, Buffer.from(key))
  }
  if (status === 'quarantined' || status === 'blocked') videoStore.objects.set(`uploads/${quarantineOriginalKey(id)}`, Buffer.from('original'))
  if (status === 'processing') videoStore.objects.set(`uploads/${originalKey(id)}`, Buffer.from('original'))
  if (status === 'uploading') videoStore.uploads.set(`up-${id}`, { key: originalKey(id), parts: new Map([[1, Buffer.alloc(10)]]) })
  return id
}

test('erasing an account takes its videos with it: files, open uploads, scan results; evidence and blocked ones stay private', async () => {
  const { id: ordinaryPost } = await postsService.create(xena, 'my clip')
  const { id: reportedPost } = await postsService.create(xena, 'reported clip')
  const ordinary = await video(xena, 'ready', ordinaryPost)
  const evidence = await video(xena, 'ready', reportedPost)
  const held = await video(xena, 'quarantined')
  const uploading = await video(xena, 'uploading')
  const processing = await video(xena, 'processing')
  const blocked = await video(xena, 'blocked')
  const others = await video(yemi, 'ready')
  await moderation.report(yemi, { postId: reportedPost }, 'harassment')

  await deletion.request(xena, { channel: 'self_service' }, now)
  assert.equal(await deletion.erase(xena, days(14)), 'erased')

  const status = async (id: string) => (await db.select().from(media).where(eq(media.id, id)))[0]!.status
  assert.deepEqual(
    [await status(ordinary), await status(evidence), await status(held), await status(uploading), await status(processing), await status(blocked), await status(others)],
    ['deleted', 'quarantined', 'deleted', 'deleted', 'deleted', 'blocked', 'ready'],
  )
  // Storage: nothing of hers is public; her evidence and the blocked original are private; nobody else's is touched.
  assert.deepEqual(
    videoStore.keys('media').filter((k) => k.includes(ordinary) || k.includes(evidence)),
    [],
  )
  assert.deepEqual(
    videoStore.keys('uploads').sort(),
    [`quarantine/${playlistKey(evidence, 360)}`, `quarantine/${posterKey(evidence)}`, quarantineOriginalKey(blocked)].sort(),
  )
  assert.ok(videoStore.keys('media').some((k) => k.includes(others)), 'another member’s video is untouched')
  assert.ok(videoStore.aborted.includes(`up-${uploading}`), 'the open multipart upload was aborted')
  assert.ok(videoPurged.includes(playlistKey(ordinary, 360)), 'the CDN was purged')
  // Scan results and renditions: gone for what was deleted, kept with the evidence and the blocked one.
  const detailIds = (await db.select().from(videoDetails)).map((d) => d.mediaId).sort()
  assert.deepEqual(detailIds, [evidence, blocked, others].sort())
  assert.equal(await count(videoRenditions, eq(videoRenditions.mediaId, ordinary)), 0)
})

test('the video erase can be repeated after a failure (rows go last)', async () => {
  const { id: postId } = await postsService.create(xena, 'my clip')
  const ready = await video(xena, 'ready', postId)
  await deletion.request(xena, { channel: 'self_service' }, now)
  failFiles = true
  await assert.rejects(() => deletion.erase(xena, days(14)), /R2 is down/)
  failFiles = false
  assert.equal(await deletion.erase(xena, days(14)), 'erased')
  assert.deepEqual(videoStore.keys('media'), [])
  assert.equal(await count(videoDetails, eq(videoDetails.mediaId, ready)), 0)
})

test('a failed video erase leaves its rows, so the retry finds the same files; the retry removes them, then the rows', async () => {
  const { id: postId } = await postsService.create(xena, 'my clip')
  const ready = await video(xena, 'ready', postId)
  await deletion.request(xena, { channel: 'self_service' }, now)
  videoStore.failOnce('remove', playlistKey(ready, 360))
  await assert.rejects(() => deletion.erase(xena, days(14)), /storage failed on remove/)
  assert.equal(await count(videoDetails, eq(videoDetails.mediaId, ready)), 1, 'the scan row survives the failure')
  assert.equal(await count(videoRenditions, eq(videoRenditions.mediaId, ready)), 1, 'and so do the renditions that name the files')
  assert.equal((await member(xena)).deletedAt, null, 'the erase is not marked done')

  assert.equal(await deletion.erase(xena, days(14)), 'erased')
  assert.deepEqual(videoStore.keys('media'), [])
  assert.equal(await count(videoDetails, eq(videoDetails.mediaId, ready)), 0)
  assert.equal(await count(videoRenditions, eq(videoRenditions.mediaId, ready)), 0)
})

test('a failed abort of an open upload is not swallowed: the upload id survives and the retry aborts it', async () => {
  const uploading = await video(xena, 'uploading')
  await deletion.request(xena, { channel: 'self_service' }, now)
  videoStore.failOnce('abortMultipart', originalKey(uploading))
  await assert.rejects(() => deletion.erase(xena, days(14)), /storage failed on abortMultipart/)
  assert.equal((await db.select().from(videoDetails).where(eq(videoDetails.mediaId, uploading)))[0]!.uploadId, `up-${uploading}`)
  assert.deepEqual(videoStore.aborted, [])

  assert.equal(await deletion.erase(xena, days(14)), 'erased')
  assert.deepEqual(videoStore.aborted, [`up-${uploading}`])
  assert.equal(await count(videoDetails, eq(videoDetails.mediaId, uploading)), 0)
})

test('restoring a removed post whose author was erased does not republish the video: it stays private', async () => {
  const { id: postId } = await postsService.create(xena, 'my clip')
  const id = await video(xena, 'ready', postId)
  await moderationWithVideo.report(yemi, { postId }, 'spam')
  const [report] = await db.select().from(reports).where(eq(reports.postId, postId))
  await moderationWithVideo.resolve(sam, report!.id, 'remove_post')
  assert.equal((await db.select().from(media).where(eq(media.id, id)))[0]!.status, 'quarantined')

  await deletion.request(xena, { channel: 'self_service' }, now)
  assert.equal(await deletion.erase(xena, days(14)), 'erased')
  await moderationWithVideo.restorePost(sam, postId)

  assert.equal((await db.select().from(media).where(eq(media.id, id)))[0]!.status, 'quarantined')
  assert.deepEqual(videoStore.keys('media'), [])
  assert.ok(videoStore.keys('uploads').includes(`quarantine/${playlistKey(id, 360)}`))
})
