import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, beforeEach, test } from 'node:test'
import { communities, communityMemberships, gists, media, members, moderationActions, notifications, posts, reports, STANDARD_COMMUNITY_RULES } from '@heynaija/db'
import { eq } from 'drizzle-orm'
import { CommunitiesService } from '../communities/communities.service.js'
import { FakeRoomService } from '../gists/fake-room-service.js'
import { GistsService } from '../gists/gists.service.js'
import { PostsService } from '../posts/posts.service.js'
import { MemoryRateLimiter } from '../rate-limit.js'
import { db, giveBirthDates, migrate, pool, reset } from '../test-db.js'
import { ModerationService, ModerationTargetError, NotAModeratorError } from './moderation.service.js'
import type { SafetyAlerts } from './safety-alerts.js'

// Alerts are recorded rather than emailed.
const alerts: { subject: string; lines: string[] }[] = []
const recordingAlerts: SafetyAlerts = { alert: async (subject, lines) => void alerts.push({ subject, lines }) }
const service = new ModerationService(db, undefined, recordingAlerts)
const postsService = new PostsService(db)
const communitiesService = new CommunitiesService(db)

const ada = randomUUID() // ordinary member
const bayo = randomUUID() // ordinary member
const sam = randomUUID() // site moderator
const lola = randomUUID() // moderator of the Lagos community only

before(migrate)
beforeEach(async () => {
  await reset()
  alerts.length = 0
  await db.insert(members).values([
    { id: ada, handle: 'ada' },
    { id: bayo, handle: 'bayo' },
    { id: sam, handle: 'sam' },
    { id: lola, handle: 'lola' },
  ])
  await giveBirthDates([ada, bayo, sam, lola])
  await db.insert(communities).values([
    { slug: 'lagos', name: 'Lagos', description: '' },
    { slug: 'abuja', name: 'Abuja', description: '' },
  ])
  await service.setSiteModerator('sam', true)
  await service.setCommunityModerator('lola', 'lagos', true)
})
after(() => pool.end())

const feedTexts = async () => (await postsService.feed(null, 50)).posts.map((p) => p.text)
const openReports = async () => (await db.select().from(reports).where(eq(reports.status, 'open'))).length

test('roles: site-wide, one community, or none', async () => {
  assert.deepEqual(await service.scope(sam), { siteWide: true, communityIds: [] })
  const lolaScope = await service.scope(lola)
  assert.equal(lolaScope.siteWide, false)
  assert.equal(lolaScope.communityIds.length, 1)
  assert.deepEqual(await service.scope(ada), { siteWide: false, communityIds: [] })

  // Granting a community role also joins the community, and it shows on the page.
  assert.deepEqual((await communitiesService.detail(null, 'lagos'))!.moderators, ['lola'])
  await service.setCommunityModerator('lola', 'lagos', false)
  assert.deepEqual((await service.scope(lola)).communityIds, [])
  await assert.rejects(service.setSiteModerator('nobody', true), ModerationTargetError)
})

test('ordinary members cannot see the queue, the log, or resolve anything', async () => {
  const { id } = await postsService.create(bayo, 'spam')
  await service.report(ada, { postId: id }, 'spam')
  const [report] = await db.select().from(reports)
  await assert.rejects(service.queue(ada), NotAModeratorError)
  await assert.rejects(service.log(ada), NotAModeratorError)
  await assert.rejects(service.resolve(ada, report!.id, 'remove_post'), NotAModeratorError)
  await assert.rejects(service.restorePost(ada, id), NotAModeratorError)
  await assert.rejects(service.setSuspended(ada, 'bayo', true), NotAModeratorError)
  assert.deepEqual(await feedTexts(), ['spam'])
})

test('reporting: no duplicates, not your own, not something that is gone', async () => {
  const { id } = await postsService.create(bayo, 'rude')
  await service.report(ada, { postId: id }, 'harassment', 'called me names')
  await service.report(ada, { postId: id }, 'spam')
  assert.equal(await openReports(), 1)

  await assert.rejects(service.report(bayo, { postId: id }, 'spam'), ModerationTargetError)
  await assert.rejects(service.report(ada, { handle: 'ada' }, 'spam'), ModerationTargetError)
  await assert.rejects(service.report(ada, { postId: randomUUID() }, 'spam'), ModerationTargetError)
  await assert.rejects(service.report(ada, { handle: 'ghost' }, 'spam'), ModerationTargetError)

  await service.report(ada, { handle: 'bayo' }, 'harassment')
  assert.equal(await openReports(), 2)
})

test('the queue shows what was reported, by whom, and how many times', async () => {
  const { id } = await postsService.create(bayo, 'buy my coin')
  await service.report(ada, { postId: id }, 'scam', 'crypto scam')
  await service.report(lola, { postId: id }, 'spam')

  const queue = await service.queue(sam)
  assert.equal(queue.length, 2)
  assert.deepEqual(
    { reason: queue[0]!.reason, details: queue[0]!.details, by: queue[0]!.reporterHandle, count: queue[0]!.reportCount },
    { reason: 'scam', details: 'crypto scam', by: 'ada', count: 2 },
  )
  assert.deepEqual(queue[0]!.post, { id, text: 'buy my coin', textWhenReported: null, images: [], hasVideo: false, gif: null, authorHandle: 'bayo', communityName: null, markable: true, moderatorLabel: null })
})

test('a reported GIF is in the queue for site and community moderators, with its description', async () => {
  await communitiesService.join(bayo, 'lagos')
  const { id } = await postsService.create(bayo, '', { communitySlug: 'lagos', gif: { provider: 'giphy', id: 'danceHall1', description: 'a man dancing' } })
  await service.report(ada, { postId: id }, 'spam')

  for (const moderator of [sam, lola]) {
    const [item] = await service.queue(moderator)
    assert.deepEqual(item!.post!.gif, { provider: 'giphy', id: 'danceHall1', alt: 'a man dancing' }, moderator === sam ? 'site-wide' : 'community-scoped')
  }
})

test('removing a post hides it everywhere, closes every report on it, and is logged', async () => {
  const { id } = await postsService.create(bayo, 'bad post')
  const reply = await postsService.create(ada, 'reply to it', { replyTo: id })
  await service.report(ada, { postId: id }, 'hate')
  await service.report(lola, { postId: id }, 'hate')
  const [first] = await service.queue(sam)

  await service.resolve(sam, first!.id, 'remove_post', 'hate speech')

  assert.deepEqual(await feedTexts(), [])
  assert.equal(await postsService.thread(null, id), null)
  assert.equal((await postsService.search(null, 'bad', 10)).length, 0)
  const thread = (await postsService.thread(null, reply.id))!
  assert.equal(thread.ancestors[0]!.deleted, true)
  assert.equal(thread.ancestors[0]!.text, '')
  await assert.rejects(postsService.create(ada, 'x', { replyTo: id }))

  assert.equal(await openReports(), 0)
  assert.deepEqual((await db.select().from(reports)).map((r) => [r.status, r.resolvedBy]), [
    ['actioned', sam],
    ['actioned', sam],
  ])
  const [entry] = await service.log(sam)
  assert.deepEqual(
    { action: entry!.action, note: entry!.note, actor: entry!.actorHandle, postId: entry!.postId, member: entry!.memberHandle },
    { action: 'remove_post', note: 'hate speech', actor: 'sam', postId: id, member: 'bayo' },
  )

  // Already resolved: a second moderator clicking the same report gets a clear refusal.
  await assert.rejects(service.resolve(sam, first!.id, 'dismiss'), ModerationTargetError)

  await service.restorePost(sam, id, 'on reflection, fine')
  assert.deepEqual(await feedTexts(), ['bad post'])
  await assert.rejects(service.restorePost(sam, id), ModerationTargetError)
})

test('marking a reported post sensitive keeps it up for adults only, tells its author, and is undone only by a site moderator', async () => {
  const { id } = await postsService.create(bayo, 'graphic footage')
  await service.report(ada, { postId: id }, 'needs_label')
  const [item] = await service.queue(sam)
  assert.equal(item!.reason, 'needs_label')
  assert.equal(item!.post!.markable, true)

  await service.resolve(sam, item!.id, 'label_post', 'injury footage')

  const label = async () => (await db.select({ l: posts.adultLabel }).from(posts).where(eq(posts.id, id)))[0]!.l
  assert.equal(await label(), 'moderator')
  assert.deepEqual(await feedTexts(), [], 'signed out, it is gone from the feed')
  assert.equal(await openReports(), 0)
  const told = await db.select().from(notifications).where(eq(notifications.recipientId, bayo))
  assert.deepEqual(told.map((n) => [n.kind, n.postId]), [['post_labelled', id]])
  assert.equal((await service.log(sam))[0]!.action, 'label_post')
  // The author cannot take a moderator's mark off.
  assert.equal(await postsService.setAdultLabel(bayo, id, false), false)

  await assert.rejects(service.unlabelPost(lola, id), NotAModeratorError)
  await service.unlabelPost(sam, id, 'on appeal')
  assert.equal(await label(), null)
  assert.deepEqual(await feedTexts(), ['graphic footage'])
  assert.equal((await service.log(sam))[0]!.action, 'unlabel_post')
  await assert.rejects(service.unlabelPost(sam, id), ModerationTargetError)
})

test('labelling a reported post as an unverified result keeps it up for everyone, tells its author, and only a site moderator takes it off', async () => {
  const chi = randomUUID()
  await db.insert(members).values({ id: chi, handle: 'chi' })
  const { id } = await postsService.create(bayo, 'PU 004 Surulere: 212, 187, 40. It is over!')
  await service.report(ada, { postId: id }, 'other', 'no source for these figures')
  await service.report(chi, { postId: id }, 'spam')
  const [item] = await service.queue(sam)
  assert.equal(item!.post!.moderatorLabel, null)

  await service.resolve(sam, item!.id, 'label_unverified', 'not on IReV yet')

  const label = async () => (await db.select({ l: posts.moderatorLabel }).from(posts).where(eq(posts.id, id)))[0]!.l
  assert.equal(await label(), 'unverified_result')
  assert.deepEqual(await feedTexts(), ['PU 004 Surulere: 212, 187, 40. It is over!'], 'signed out, it is still there')
  assert.equal((await postsService.post(null, id))!.moderatorLabel?.title, 'Unverified result: check INEC’s IReV')
  assert.equal(await openReports(), 0, 'both reports are closed with it')
  const told = await db.select().from(notifications)
  assert.deepEqual(
    told.map((n) => [n.recipientId, n.kind, n.postId, n.detail]).sort(),
    [
      [ada, 'report_resolved', id, 'actioned'],
      [bayo, 'post_unverified', id, null],
      [chi, 'report_resolved', id, 'actioned'],
    ].sort(),
  )
  const [entry] = await service.log(sam)
  assert.deepEqual([entry!.action, entry!.postId, entry!.memberHandle, entry!.note], ['label_unverified', id, 'bayo', 'not on IReV yet'])

  // A new report shows the label already there, and labelling again is refused.
  await service.report(ada, { postId: id }, 'scam')
  const [again] = await service.queue(sam)
  assert.equal(again!.post!.moderatorLabel?.kind, 'unverified_result')
  await assert.rejects(service.resolve(sam, again!.id, 'label_unverified'), ModerationTargetError)
  assert.equal(await openReports(), 1, 'the report stays open')

  // The list on the moderation page: site moderators only.
  await assert.rejects(service.labelledPosts(lola), NotAModeratorError)
  await assert.rejects(service.labelledPosts(ada), NotAModeratorError)
  const listed = await service.labelledPosts(sam)
  assert.deepEqual(
    listed.map((p) => [p.postId, p.label.kind, p.authorHandle, p.labelledBy, p.gone]),
    [[id, 'unverified_result', 'bayo', 'sam', false]],
  )
  assert.ok(listed[0]!.labelledAt instanceof Date)

  // The author cannot take it off; nor can a community moderator; a site moderator can.
  await assert.rejects(service.unlabelUnverified(bayo, id), NotAModeratorError)
  await assert.rejects(service.unlabelUnverified(lola, id), NotAModeratorError)
  await service.unlabelUnverified(sam, id, 'matches the form on IReV')
  assert.equal(await label(), null)
  assert.equal((await postsService.post(null, id))!.moderatorLabel, null)
  const [undone] = await service.log(sam)
  assert.deepEqual([undone!.action, undone!.postId, undone!.memberHandle, undone!.note], ['unlabel_unverified', id, 'bayo', 'matches the form on IReV'])
  assert.deepEqual(await service.labelledPosts(sam), [])
  await assert.rejects(service.unlabelUnverified(sam, id), ModerationTargetError)
  // The author is told when it goes on, not when it comes off.
  assert.equal((await db.select().from(notifications).where(eq(notifications.recipientId, bayo))).length, 1)
})

test('a community moderator labels posts in their own community, whoever wrote them, and nowhere else', async () => {
  const kid = randomUUID()
  await db.insert(members).values({ id: kid, handle: 'kid' })
  await giveBirthDates([kid], 15)
  const slugs = new Map((await db.select({ id: communities.id, slug: communities.slug }).from(communities)).map((c) => [c.slug, c.id]))
  await db.insert(communityMemberships).values([
    { communityId: slugs.get('lagos')!, memberId: kid },
    { communityId: slugs.get('abuja')!, memberId: bayo },
  ])
  const inLagos = await postsService.create(kid, 'my uncle says 300 votes at our unit', { communitySlug: 'lagos' })
  const inAbuja = await postsService.create(bayo, 'abuja figures', { communitySlug: 'abuja' })
  const plain = await postsService.create(bayo, 'figures, no community')
  for (const post of [inLagos, inAbuja, plain]) await service.report(ada, { postId: post.id }, 'other')
  const byPost = async (who: string) => new Map((await service.queue(who)).map((i) => [i.post!.id, i.id]))

  const lolas = await byPost(lola)
  assert.deepEqual([...lolas.keys()], [inLagos.id], 'only her community is in her queue')
  // Unlike the sensitive mark, the label hides nothing, so a minor's post can carry it.
  await service.resolve(lola, lolas.get(inLagos.id)!, 'label_unverified')
  // A minor's post is not shown to visitors; its author sees the label.
  assert.equal((await postsService.post(kid, inLagos.id))!.moderatorLabel?.kind, 'unverified_result')

  const sams = await byPost(sam)
  await assert.rejects(service.resolve(lola, sams.get(inAbuja.id)!, 'label_unverified'), NotAModeratorError)
  await assert.rejects(service.resolve(lola, sams.get(plain.id)!, 'label_unverified'), NotAModeratorError)
  assert.equal((await postsService.post(null, inAbuja.id))!.moderatorLabel, null)

  // Only a site moderator takes it off, even one a community moderator put on.
  await assert.rejects(service.unlabelUnverified(lola, inLagos.id), NotAModeratorError)
})

test('only a report about a post can be decided with the label', async () => {
  await service.report(ada, { handle: 'bayo' }, 'harassment')
  const [item] = await service.queue(sam)
  await assert.rejects(service.resolve(sam, item!.id, 'label_unverified'), ModerationTargetError)
  assert.equal(await openReports(), 1)
})

test('a post by someone not counted as an adult cannot be marked sensitive, only removed', async () => {
  const kid = randomUUID()
  const unknown = randomUUID() // no date of birth yet
  await db.insert(members).values([
    { id: kid, handle: 'kid' },
    { id: unknown, handle: 'unknown' },
  ])
  await giveBirthDates([kid], 15)
  for (const author of [kid, unknown]) {
    const { id } = await postsService.create(author, 'graphic footage')
    await service.report(ada, { postId: id }, 'needs_label')
    const item = (await service.queue(sam)).find((i) => i.post?.id === id)!
    assert.equal(item.post!.markable, false)
    await assert.rejects(service.resolve(sam, item.id, 'label_post'), ModerationTargetError)
    assert.equal((await db.select({ l: posts.adultLabel }).from(posts).where(eq(posts.id, id)))[0]!.l, null)
    assert.equal(await openReports(), 1, 'the report stays open')
    await service.resolve(sam, item.id, 'remove_post')
    assert.equal(await openReports(), 0)
  }
})

test('dismissing leaves the post alone', async () => {
  const { id } = await postsService.create(bayo, 'fine post')
  await service.report(ada, { postId: id }, 'other')
  const [item] = await service.queue(sam)
  await service.resolve(sam, item!.id, 'dismiss', 'nothing wrong')
  assert.deepEqual(await feedTexts(), ['fine post'])
  assert.equal((await db.select().from(reports))[0]!.status, 'dismissed')
  assert.equal((await service.log(sam))[0]!.action, 'dismiss_report')
})

test('a community moderator only handles posts in their own community', async () => {
  await communitiesService.join(bayo, 'lagos')
  await communitiesService.join(bayo, 'abuja')
  const inLagos = await postsService.create(bayo, 'lagos post', { communitySlug: 'lagos' })
  const inAbuja = await postsService.create(bayo, 'abuja post', { communitySlug: 'abuja' })
  const nowhere = await postsService.create(bayo, 'general post')
  for (const post of [inLagos, inAbuja, nowhere]) await service.report(ada, { postId: post.id }, 'spam')
  await service.report(ada, { handle: 'bayo' }, 'spam')

  const lolaQueue = await service.queue(lola)
  assert.deepEqual(lolaQueue.map((r) => r.post?.text), ['lagos post'])
  assert.equal((await service.queue(sam)).length, 4)

  const all = await db.select().from(reports)
  const reportFor = (postId: string) => all.find((r) => r.postId === postId)!.id
  await assert.rejects(service.resolve(lola, reportFor(inAbuja.id), 'remove_post'), NotAModeratorError)
  await assert.rejects(service.resolve(lola, reportFor(nowhere.id), 'dismiss'), NotAModeratorError)
  // In scope, but suspending accounts is for site moderators.
  await assert.rejects(service.resolve(lola, reportFor(inLagos.id), 'suspend_member'), NotAModeratorError)
  await assert.rejects(service.restorePost(lola, inLagos.id), NotAModeratorError)

  await service.resolve(lola, reportFor(inLagos.id), 'remove_post')
  assert.deepEqual((await feedTexts()).sort(), ['abuja post', 'general post'])
  // Community moderators see their own decisions in the log, not everyone's.
  assert.equal((await service.log(lola)).length, 1)
})

test('suspending an account hides its posts; reinstating brings them back', async () => {
  const { id } = await postsService.create(bayo, 'from bayo')
  await service.report(ada, { postId: id }, 'harassment')
  const [item] = await service.queue(sam)

  await service.resolve(sam, item!.id, 'suspend_member', 'repeated harassment')
  const [suspended] = await db.select().from(members).where(eq(members.id, bayo))
  assert.deepEqual([suspended!.active, suspended!.status], [false, 'suspended'])
  assert.deepEqual(await feedTexts(), [])

  await service.setSuspended(sam, 'bayo', false, 'appeal upheld')
  assert.deepEqual(await feedTexts(), ['from bayo'])
  assert.deepEqual((await service.log(sam)).map((e) => e.action), ['reinstate_member', 'suspend_member'])
})

test('moderators cannot suspend themselves or another site moderator', async () => {
  await assert.rejects(service.setSuspended(sam, 'sam', true), ModerationTargetError)
  await db.insert(members).values({ id: randomUUID(), handle: 'tolu', role: 'moderator' })
  await assert.rejects(service.setSuspended(sam, 'tolu', true), ModerationTargetError)

  const { id } = await postsService.create(sam, 'by a moderator')
  await service.report(ada, { postId: id }, 'other')
  const [item] = await service.queue(sam)
  await assert.rejects(service.resolve(sam, item!.id, 'suspend_member'), ModerationTargetError)
  // A refused action must leave no trace.
  assert.equal(await openReports(), 1)
  assert.equal((await db.select().from(moderationActions)).length, 0)
})

test('appeals: only when suspended, one at a time, and they can be granted', async () => {
  await assert.rejects(service.appeal(bayo, 'I did nothing wrong'), ModerationTargetError)

  await service.setSuspended(sam, 'bayo', true, 'spam')
  await service.appeal(bayo, 'That was not spam, it was a community notice.')
  await service.appeal(bayo, 'Hello? Please look again.')
  const queue = await service.queue(sam)
  assert.equal(queue.length, 1)
  assert.deepEqual(
    { reason: queue[0]!.reason, by: queue[0]!.reporterHandle, member: queue[0]!.member },
    { reason: 'appeal', by: 'bayo', member: { handle: 'bayo', active: false, displayName: null, bio: '', avatar: null } },
  )

  await service.resolve(sam, queue[0]!.id, 'reinstate_member', 'fair point')
  assert.equal((await db.select().from(members).where(eq(members.id, bayo)))[0]!.active, true)
  assert.equal(await openReports(), 0)
})

test('an author deleting a reported post does not break the queue', async () => {
  const { id } = await postsService.create(bayo, 'regret')
  await service.report(ada, { postId: id }, 'other')
  await postsService.remove(bayo, id)
  const [item] = await service.queue(sam)
  assert.equal(item!.post!.text, 'regret')
  await service.resolve(sam, item!.id, 'dismiss')
  assert.equal((await db.select().from(posts))[0]!.removedAt, null)
})

test('a site moderator assigns community moderators in the app; it is logged and the member told', async () => {
  await service.assignCommunityModerator(sam, 'ada', 'abuja', true, 'knows the city')
  assert.equal((await service.scope(ada)).communityIds.length, 1)
  assert.deepEqual(
    (await service.moderatorRoster(sam)).map((c) => [c.slug, c.moderators.map((m) => m.handle)]),
    [
      ['abuja', ['ada']],
      ['lagos', ['lola']],
    ],
  )

  const [entry] = await service.log(sam)
  assert.deepEqual([entry!.action, entry!.memberHandle, entry!.communityName, entry!.note], [
    'grant_community_moderator',
    'ada',
    'Abuja',
    'knows the city',
  ])
  const [told] = await db.select().from(notifications).where(eq(notifications.recipientId, ada))
  assert.equal(told!.kind, 'moderator_granted')

  await assert.rejects(service.assignCommunityModerator(sam, 'ada', 'abuja', true), /already moderates/)
  await service.assignCommunityModerator(sam, 'ada', 'abuja', false)
  assert.deepEqual((await service.scope(ada)).communityIds, [])
  await assert.rejects(service.assignCommunityModerator(sam, 'ada', 'abuja', false), /does not moderate/)
})

const physics = {
  slug: 'unn-physics-anime',
  name: 'UNN Physics Anime Club',
  description: 'Anime nights, trivia and arguments about endings, for UNN Physics students.',
  rules: '',
  moderator: null,
}

test('a site moderator creates a community with its first moderator; both are logged and the moderator told', async () => {
  assert.deepEqual(await service.createCommunity(sam, { ...physics, moderator: 'ada' }, 'for the department trivia'), {
    slug: 'unn-physics-anime',
  })

  // Open to everyone at once, with the standard rules, ada moderating and counted as a member.
  const made = (await communitiesService.detail(null, 'unn-physics-anime'))!
  assert.deepEqual([made.name, made.rules, made.moderators, made.memberCount], [physics.name, STANDARD_COMMUNITY_RULES, ['ada'], 1])
  assert.ok((await communitiesService.list(null)).some((c) => c.slug === 'unn-physics-anime'))
  assert.equal((await service.scope(ada)).communityIds.length, 1)

  // Newest first: the appointment, then the community it was made with.
  const [granted, created] = await service.log(sam)
  assert.deepEqual([created!.action, created!.communityName, created!.communitySlug, created!.memberHandle, created!.note], [
    'create_community',
    'UNN Physics Anime Club',
    'unn-physics-anime',
    null,
    'for the department trivia',
  ])
  assert.deepEqual([granted!.action, granted!.memberHandle, granted!.communityName], ['grant_community_moderator', 'ada', 'UNN Physics Anime Club'])
  const told = await db.select().from(notifications).where(eq(notifications.recipientId, ada))
  assert.deepEqual(told.map((n) => [n.kind, n.communityId]), [['moderator_granted', made.id]])
})

test('a community can be created with its own rules and no moderator yet', async () => {
  await service.createCommunity(sam, { ...physics, rules: 'Spoilers in a spoiler tag.\nBe kind.' })
  const made = (await communitiesService.detail(null, 'unn-physics-anime'))!
  assert.deepEqual([made.rules, made.moderators, made.memberCount], ['Spoilers in a spoiler tag.\nBe kind.', [], 0])
  assert.deepEqual((await service.log(sam)).map((e) => e.action), ['create_community'])
  assert.equal((await db.select().from(notifications)).length, 0)
})

test('only site moderators create communities, and nothing is made when the address, name or moderator is wrong', async () => {
  await assert.rejects(service.createCommunity(lola, physics), NotAModeratorError)
  await assert.rejects(service.createCommunity(ada, physics), NotAModeratorError)

  await assert.rejects(service.createCommunity(sam, { ...physics, slug: 'lagos' }), /address \/c\/lagos is taken/)
  // A closed community keeps its address, so links to its posts never lead somewhere else.
  await db.update(communities).set({ active: false }).where(eq(communities.slug, 'abuja'))
  await assert.rejects(service.createCommunity(sam, { ...physics, slug: 'abuja' }), /address \/c\/abuja is taken/)
  await assert.rejects(service.createCommunity(sam, { ...physics, name: 'lagos' }), /already a community called lagos/)
  await assert.rejects(service.createCommunity(sam, { ...physics, moderator: 'nobody' }), /no member @nobody/)
  await service.setSuspended(sam, 'bayo', true)
  await assert.rejects(service.createCommunity(sam, { ...physics, moderator: 'bayo' }), /suspended/)

  assert.equal((await db.select().from(communities)).length, 2)
  assert.deepEqual(
    (await db.select().from(moderationActions)).map((a) => a.action),
    ['suspend_member'],
  )

  // A closed community's name is free again.
  await service.createCommunity(sam, { ...physics, slug: 'abuja-again', name: 'Abuja' })
  assert.equal((await communitiesService.detail(null, 'abuja-again'))!.name, 'Abuja')
})

test('a site moderator features communities in order; lists put them first, and each change is logged', async () => {
  await service.createCommunity(sam, physics)
  const listed = async () => (await communitiesService.list(null)).map((c) => [c.slug, c.featured])
  // None featured: by name.
  assert.deepEqual(await listed(), [['abuja', false], ['lagos', false], ['unn-physics-anime', false]])

  await service.setFeaturedCommunities(sam, ['unn-physics-anime', 'lagos'], 'for new members')
  assert.deepEqual(await listed(), [['unn-physics-anime', true], ['lagos', true], ['abuja', false]])
  // Newest first: each community featured, with the note.
  assert.deepEqual((await service.log(sam)).slice(0, 2).map((e) => [e.action, e.communitySlug, e.note]), [
    ['feature_community', 'lagos', 'for new members'],
    ['feature_community', 'unn-physics-anime', 'for new members'],
  ])

  // Lagos moves up and the club is taken off: only what changed is logged.
  const before = (await service.log(sam)).length
  await service.setFeaturedCommunities(sam, ['lagos'])
  assert.deepEqual(await listed(), [['lagos', true], ['abuja', false], ['unn-physics-anime', false]])
  const changed = (await service.log(sam)).slice(0, -before)
  assert.deepEqual(changed.map((e) => [e.action, e.communitySlug]), [
    ['unfeature_community', 'unn-physics-anime'],
    ['feature_community', 'lagos'],
  ])
  // The same list again changes nothing and logs nothing.
  await service.setFeaturedCommunities(sam, ['lagos'])
  assert.equal((await service.log(sam)).length, before + 2)

  // An empty list features none.
  await service.setFeaturedCommunities(sam, [])
  assert.deepEqual(await listed(), [['abuja', false], ['lagos', false], ['unn-physics-anime', false]])
})

test('only site moderators feature communities: open ones, each once, five at most', async () => {
  await assert.rejects(service.setFeaturedCommunities(lola, ['lagos']), NotAModeratorError)
  await assert.rejects(service.setFeaturedCommunities(ada, ['lagos']), NotAModeratorError)
  await assert.rejects(service.setFeaturedCommunities(sam, ['lagos', 'lagos']), /chosen twice/)
  await assert.rejects(service.setFeaturedCommunities(sam, ['lagos', 'nowhere']), /no open community at \/c\/nowhere/)
  await db.update(communities).set({ active: false }).where(eq(communities.slug, 'abuja'))
  await assert.rejects(service.setFeaturedCommunities(sam, ['abuja']), /no open community at \/c\/abuja/)
  await assert.rejects(service.setFeaturedCommunities(sam, ['a', 'b', 'c', 'd', 'e', 'f']), /at most 5/)
  assert.ok((await db.select().from(communities)).every((c) => c.featuredRank === null))
  assert.equal((await db.select().from(moderationActions)).length, 0)
})

test('only site moderators assign roles, and never to a suspended account', async () => {
  await assert.rejects(service.assignCommunityModerator(lola, 'ada', 'lagos', true), NotAModeratorError)
  await assert.rejects(service.assignCommunityModerator(ada, 'bayo', 'lagos', true), NotAModeratorError)
  await assert.rejects(service.moderatorRoster(lola), NotAModeratorError)
  await assert.rejects(service.assignCommunityModerator(sam, 'ada', 'nowhere', true), /no community/)

  await service.setSuspended(sam, 'bayo', true)
  await assert.rejects(service.assignCommunityModerator(sam, 'bayo', 'lagos', true), /suspended/)
})

test('reports of illegal content come first in the queue, and alert whoever handles safety', async () => {
  const spam = await postsService.create(bayo, 'buy followers')
  const other = await postsService.create(bayo, 'something odd')
  const illegal = await postsService.create(bayo, 'something illegal')
  await service.report(ada, { postId: spam.id }, 'spam')
  await service.report(ada, { postId: other.id }, 'other')
  assert.equal(alerts.length, 0)
  await service.report(ada, { postId: illegal.id }, 'illegal')

  assert.deepEqual((await service.queue(sam)).map((i) => i.post!.text), ['something illegal', 'buy followers', 'something odd'])
  assert.equal(alerts.length, 1)
  assert.match(alerts[0]!.lines.join(' '), new RegExp(illegal.id))
  // The alert names what to look at, never the content.
  assert.doesNotMatch(alerts[0]!.lines.join(' '), /something illegal/)
})

test('a child-safety report is urgent like illegal content: first in the queue, alerts safety, and a dismissal elsewhere leaves it open', async () => {
  const spam = await postsService.create(bayo, 'buy followers')
  const abuse = await postsService.create(bayo, 'something harmful')
  await service.report(ada, { postId: spam.id }, 'spam')
  await service.report(ada, { postId: abuse.id }, 'spam')
  assert.equal(alerts.length, 0)
  // Saying more about the same post makes the open report an urgent one.
  await service.report(ada, { postId: abuse.id }, 'child_safety', 'a child')
  await service.report(lola, { postId: abuse.id }, 'other')

  const queue = await service.queue(sam)
  assert.deepEqual(queue.map((i) => [i.post!.text, i.reason]), [
    ['something harmful', 'child_safety'],
    ['buy followers', 'spam'],
    ['something harmful', 'other'],
  ])
  assert.equal(alerts.length, 1)
  assert.match(alerts[0]!.subject, /child sexual abuse or exploitation/)
  assert.match(alerts[0]!.lines.join(' '), new RegExp(abuse.id))
  assert.doesNotMatch(alerts[0]!.lines.join(' '), /something harmful|a child/)

  // Dismissing the ordinary report about the post does not close the child-safety one.
  await service.resolve(sam, queue[2]!.id, 'dismiss')
  assert.deepEqual((await service.queue(sam)).map((i) => i.reason), ['child_safety', 'spam'])
})

test('false election information comes after urgent reports around polling days, and waits its turn otherwise', async () => {
  const spam = await postsService.create(bayo, 'buy followers')
  const rumour = await postsService.create(bayo, 'polls moved to Sunday')
  const illegal = await postsService.create(bayo, 'something illegal')
  await service.report(ada, { postId: spam.id }, 'spam')
  await service.report(ada, { postId: rumour.id }, 'false_election_info', 'INEC said no such thing')
  await service.report(ada, { postId: illegal.id }, 'illegal')
  // It is not urgent: one alert, for the illegal post only, and nobody hears about the election report.
  assert.equal(alerts.length, 1)
  assert.doesNotMatch(alerts[0]!.lines.join(' '), new RegExp(rumour.id))

  const order = async (now: Date) => (await service.queue(sam, now)).map((i) => i.reason)
  // Polling day, Saturday 16 January 2027, Nigerian time.
  assert.deepEqual(await order(new Date('2027-01-16T10:00:00+01:00')), ['illegal', 'false_election_info', 'spam'])
  // Today, and after the results days, oldest first after the urgent ones.
  assert.deepEqual(await order(new Date('2026-12-17T10:00:00+01:00')), ['illegal', 'spam', 'false_election_info'])
  assert.deepEqual(await order(new Date('2027-01-21T00:00:00+01:00')), ['illegal', 'spam', 'false_election_info'])
})

test('Report a safety concern: about nothing in particular, for site moderators only, closed as handled, and the reporter told', async () => {
  await service.reportConcern(ada, 'child_safety', 'Someone in a Gist kept asking teenagers for photos.')
  await service.reportConcern(bayo, 'other', 'The app crashes when I open a Gist.')
  await assert.rejects(service.reportConcern(ada, 'needs_label', 'not a post at all'), ModerationTargetError)

  // An urgent one alerts safety without what was written.
  assert.equal(alerts.length, 1)
  assert.match(alerts[0]!.subject, /child sexual abuse or exploitation/)
  assert.doesNotMatch(alerts[0]!.lines.join(' '), /teenagers/)

  const queue = await service.queue(sam)
  assert.deepEqual(
    queue.map((i) => ({ reason: i.reason, concern: i.concern, by: i.reporterHandle, count: i.reportCount, about: [i.post, i.member, i.gist, i.communityPhoto] })),
    [
      { reason: 'child_safety', concern: true, by: 'ada', count: 1, about: [null, null, null, null] },
      { reason: 'other', concern: true, by: 'bayo', count: 1, about: [null, null, null, null] },
    ],
  )
  // A community moderator sees only their community's posts.
  assert.deepEqual(await service.queue(lola), [])
  await assert.rejects(service.resolve(lola, queue[0]!.id, 'handled'), NotAModeratorError)

  // Nothing to remove or suspend: it is closed once dealt with, or dismissed.
  await assert.rejects(service.resolve(sam, queue[0]!.id, 'remove_post'), ModerationTargetError)
  await assert.rejects(service.resolve(sam, queue[0]!.id, 'suspend_member'), ModerationTargetError)
  await service.resolve(sam, queue[0]!.id, 'handled', 'suspended the account and reported it')
  await service.resolve(sam, queue[1]!.id, 'dismiss')
  assert.equal(await openReports(), 0)

  const told = await db.select().from(notifications)
  assert.deepEqual(
    told.map((n) => [n.recipientId, n.kind, n.detail]).sort(),
    [
      [ada, 'report_resolved', 'concern_actioned'],
      [bayo, 'report_resolved', 'concern_dismissed'],
    ].sort(),
  )
  const log = await db.select().from(moderationActions)
  assert.deepEqual(log.map((a) => a.action).sort(), ['close_report', 'dismiss_report'])
})

test('only a safety concern is closed as handled', async () => {
  const { id } = await postsService.create(bayo, 'rude')
  await service.report(ada, { postId: id }, 'harassment')
  const [item] = await service.queue(sam)
  assert.equal(item!.concern, false)
  await assert.rejects(service.resolve(sam, item!.id, 'handled'), ModerationTargetError)
  assert.equal(await openReports(), 1)
})

test('a report the upload scanner filed has no reporter, and closing it tells nobody', async () => {
  await db.insert(reports).values({ reporterId: null, memberId: bayo, reason: 'illegal', details: 'matched' })
  const [item] = await service.queue(sam)
  assert.equal(item!.reporterHandle, null)
  assert.equal(item!.member!.handle, 'bayo')

  await service.resolve(sam, item!.id, 'suspend_member')
  assert.equal((await db.select().from(members).where(eq(members.id, bayo)))[0]!.active, false)
  assert.deepEqual(await db.select().from(notifications), [])
})

// --- Reporting a community's photo ---

const photo = randomUUID()
const setPhoto = async (slug: string, mediaId: string | null) => {
  if (mediaId) {
    await db
      .insert(media)
      .values({ id: mediaId, ownerId: sam, kind: 'community_photo', status: 'ready', contentType: 'image/jpeg', bytes: 1 })
      .onConflictDoNothing()
  }
  await db.update(communities).set({ photoMediaId: mediaId }).where(eq(communities.slug, slug))
}

test('photo reports: no duplicates, not for moderators, not for a community without a photo', async () => {
  await assert.rejects(service.report(ada, { communitySlug: 'lagos' }, 'other'), ModerationTargetError)
  await assert.rejects(service.report(ada, { communitySlug: 'nowhere' }, 'other'), ModerationTargetError)

  await setPhoto('lagos', photo)
  await service.report(ada, { communitySlug: 'lagos' }, 'hate', 'rude picture')
  await service.report(ada, { communitySlug: 'lagos' }, 'spam')
  assert.equal(await openReports(), 1)
  await service.report(bayo, { communitySlug: 'lagos' }, 'spam')
  assert.equal(await openReports(), 2)

  // Whoever can change the photo can just remove it.
  await assert.rejects(service.report(lola, { communitySlug: 'lagos' }, 'spam'), ModerationTargetError)
  await assert.rejects(service.report(sam, { communitySlug: 'lagos' }, 'spam'), ModerationTargetError)

  // A different photo is a different thing to report.
  await setPhoto('lagos', randomUUID())
  await service.report(ada, { communitySlug: 'lagos' }, 'spam')
  assert.equal(await openReports(), 3)
})

test('a photo report reaches site moderators only, and an illegal one alerts safety', async () => {
  await setPhoto('lagos', photo)
  await service.report(ada, { communitySlug: 'lagos' }, 'illegal', 'rude')
  assert.equal(alerts.length, 1)
  assert.doesNotMatch(alerts[0]!.lines.join(' '), /rude/)

  const [item] = await service.queue(sam)
  assert.deepEqual(item!.communityPhoto, { slug: 'lagos', name: 'Lagos', photo: `/media/community-photos/${photo}` })
  assert.equal(item!.post, null)
  assert.equal(item!.member, null)
  assert.deepEqual(await service.queue(lola), [])
  await assert.rejects(service.resolve(lola, item!.id, 'remove_community_photo'), NotAModeratorError)
  await assert.rejects(service.resolve(sam, item!.id, 'remove_post'), ModerationTargetError)
  await assert.rejects(service.resolve(sam, item!.id, 'suspend_member'), ModerationTargetError)
})

test('removing a reported photo clears it, closes every report on it, tells reporters and is logged', async () => {
  await setPhoto('lagos', photo)
  await service.report(ada, { communitySlug: 'lagos' }, 'hate')
  await service.report(bayo, { communitySlug: 'lagos' }, 'hate')
  const [item] = await service.queue(sam)
  assert.equal(item!.reportCount, 2)

  await service.resolve(sam, item!.id, 'remove_community_photo', 'not ok')
  assert.equal((await communitiesService.detail(null, 'lagos'))!.photo, null)
  assert.equal(await openReports(), 0)
  assert.deepEqual((await db.select().from(reports)).map((r) => r.status), ['actioned', 'actioned'])
  const [entry] = await db.select().from(moderationActions)
  assert.deepEqual([entry!.action, entry!.actorId, entry!.note], ['remove_community_photo', sam, 'not ok'])
  assert.equal(entry!.communityId, (await db.select().from(communities).where(eq(communities.slug, 'lagos')))[0]!.id)
  const told = await db.select().from(notifications)
  assert.deepEqual(told.map((n) => [n.kind, n.detail]), [['report_resolved', 'actioned'], ['report_resolved', 'actioned']])
  assert.ok(told.every((n) => n.communityId === entry!.communityId))
})

test('a photo report about a photo already replaced cannot remove the new one, but can be dismissed', async () => {
  await setPhoto('lagos', photo)
  await service.report(ada, { communitySlug: 'lagos' }, 'spam')
  const newer = randomUUID()
  await setPhoto('lagos', newer)
  const [item] = await service.queue(sam)
  await assert.rejects(service.resolve(sam, item!.id, 'remove_community_photo'), ModerationTargetError)
  assert.equal((await db.select().from(communities).where(eq(communities.slug, 'lagos')))[0]!.photoMediaId, newer)
  await service.resolve(sam, item!.id, 'dismiss')
  assert.equal(await openReports(), 0)
  assert.equal((await db.select().from(communities).where(eq(communities.slug, 'lagos')))[0]!.photoMediaId, newer)
})

// ---- Gists (docs/adr/0017) ------------------------------------------------------

const rooms = new FakeRoomService()
const gistsService = new GistsService(
  db,
  rooms,
  { maxCohosts: 2, maxSpeakers: 2, listenerCap: 10, livekitUrl: 'wss://livekit.test' },
  new MemoryRateLimiter(),
  { access: async () => ({ member: (memberId) => [ada, bayo, sam, lola].some((id) => id === memberId), anyone: true }) },
)
// With a way to end Gists, as the app has.
const withGists = new ModerationService(db, undefined, recordingAlerts, gistsService)
const as = (id: string, handle: string) => ({ id, handle })
const gistQueueItem = async (moderator: string) => (await withGists.queue(moderator)).find((item) => item.gist)

test('a Gist is reported by someone who has been in it, not its host, once, with who was there', async () => {
  const gist = (await gistsService.create(as(ada, 'ada'), { title: 'Jollof wars' })).id
  await gistsService.join(as(ada, 'ada'), gist)
  await gistsService.join(as(bayo, 'bayo'), gist)

  await assert.rejects(withGists.report(lola, { gistId: gist }, 'harassment'), /only report a Gist you have been in/)
  await assert.rejects(withGists.report(ada, { gistId: gist }, 'harassment'), /your own Gist/)
  await assert.rejects(withGists.report(bayo, { gistId: randomUUID() }, 'harassment'), /only report a Gist you have been in/)
  await withGists.report(bayo, { gistId: gist }, 'harassment', 'shouting abuse')
  await withGists.report(bayo, { gistId: gist }, 'harassment')
  assert.equal(await openReports(), 1)

  const item = await gistQueueItem(sam)
  assert.ok(item)
  assert.equal(item.details, 'shouting abuse')
  assert.equal(item.post, null)
  assert.equal(item.member, null)
  assert.deepEqual(
    { title: item.gist!.title, status: item.gist!.status, host: item.gist!.hostHandle, participants: item.gist!.participants },
    { title: 'Jollof wars', status: 'live', host: 'ada', participants: [{ handle: 'ada', role: 'host' }, { handle: 'bayo', role: 'listener' }] },
  )
  // A later report records who is there then: bayo has left, sam came in.
  await gistsService.leave(as(bayo, 'bayo'), gist)
  await gistsService.join(as(sam, 'sam'), gist)
  await withGists.report(sam, { gistId: gist }, 'other')
  const records = (await withGists.queue(sam)).filter((i) => i.gist).map((i) => i.gist!.participants.map((p) => p.handle))
  assert.deepEqual(records, [['ada', 'bayo'], ['ada', 'sam']])
})

test('a moderator ends a reported Gist: room gone, reports closed, logged, and the reporter told', async () => {
  const gist = (await gistsService.create(as(ada, 'ada'), { title: 'Jollof wars' })).id
  await gistsService.join(as(bayo, 'bayo'), gist)
  await withGists.report(bayo, { gistId: gist }, 'harassment')
  const item = await gistQueueItem(sam)
  // A Gist outside any community is for site moderators only.
  assert.equal(await gistQueueItem(lola), undefined)
  await assert.rejects(withGists.resolve(lola, item!.id, 'end_gist'), NotAModeratorError)

  await withGists.resolve(sam, item!.id, 'end_gist', 'abuse on the mic')
  assert.equal((await db.select({ status: gists.status }).from(gists).where(eq(gists.id, gist)))[0]!.status, 'ended')
  assert.ok(rooms.deleted.includes(gist), 'everyone is disconnected')
  assert.equal(await openReports(), 0)
  const told = await db.select().from(notifications).where(eq(notifications.recipientId, bayo))
  assert.deepEqual(told.map((n) => [n.kind, n.detail]), [['report_resolved', 'gist_actioned']])
  const [entry] = await withGists.log(sam)
  assert.deepEqual({ action: entry!.action, gist: entry!.gistTitle, note: entry!.note }, { action: 'end_gist', gist: 'Jollof wars', note: 'abuse on the mic' })
  await assert.rejects(withGists.resolve(sam, item!.id, 'end_gist'), /already resolved/)
})

test('a community Gist goes to that community’s moderators too; dismissing leaves it live and says so', async () => {
  const [lagos] = await db.select({ id: communities.id }).from(communities).where(eq(communities.slug, 'lagos'))
  await db.insert(communityMemberships).values([
    { communityId: lagos!.id, memberId: ada },
    { communityId: lagos!.id, memberId: bayo },
  ])
  const gist = (await gistsService.create(as(ada, 'ada'), { title: 'Lagos gist', communityId: lagos!.id })).id
  await gistsService.join(as(bayo, 'bayo'), gist)
  await withGists.report(bayo, { gistId: gist }, 'spam')
  const item = await gistQueueItem(lola)
  assert.equal(item?.gist?.communityName, 'Lagos')
  await assert.rejects(withGists.resolve(ada, item!.id, 'dismiss'), NotAModeratorError)

  await withGists.resolve(lola, item!.id, 'dismiss')
  assert.equal((await db.select({ status: gists.status }).from(gists).where(eq(gists.id, gist)))[0]!.status, 'live')
  const told = await db.select().from(notifications).where(eq(notifications.recipientId, bayo))
  assert.deepEqual(told.map((n) => n.detail), ['gist_dismissed'])
})

test('End the Gist is only for a report about a Gist, and a LiveKit failure leaves the report open', async () => {
  const post = await postsService.create(ada, 'a post')
  await withGists.report(bayo, { postId: post.id }, 'spam')
  const [postReport] = await withGists.queue(sam)
  await assert.rejects(withGists.resolve(sam, postReport!.id, 'end_gist'), /not about a Gist/)

  const gist = (await gistsService.create(as(ada, 'ada'), { title: 'Jollof wars' })).id
  await gistsService.join(as(bayo, 'bayo'), gist)
  await withGists.report(bayo, { gistId: gist }, 'harassment')
  const item = await gistQueueItem(sam)
  const failing = new ModerationService(db, undefined, recordingAlerts, {
    endNow: async () => {
      throw new Error('LiveKit is down')
    },
  })
  await assert.rejects(failing.resolve(sam, item!.id, 'end_gist'), /LiveKit is down/)
  assert.ok((await gistQueueItem(sam))?.id === item!.id, 'the report is still open to try again')
})

test('a reply in a Gist is reported, queued with its text, and removed like any post', async () => {
  const gist = (await gistsService.create(as(ada, 'ada'), { title: 'Jollof wars' })).id
  const { id: reply } = await postsService.create(bayo, 'buy my coin', { gist })

  await service.report(lola, { postId: reply }, 'scam', 'crypto scam')
  await assert.rejects(service.report(bayo, { postId: reply }, 'spam'), /your own post/)
  const [item] = await service.queue(sam)
  assert.deepEqual(item!.post, { id: reply, text: 'buy my coin', textWhenReported: null, images: [], hasVideo: false, gif: null, authorHandle: 'bayo', communityName: null, markable: true, moderatorLabel: null })

  await service.resolve(sam, item!.id, 'remove_post', 'scam')

  assert.equal((await postsService.gistReplies(ada, gist, 20, 'newest')).replies.length, 0)
  assert.equal(await openReports(), 0)
  const [reporter] = await db.select().from(notifications).where(eq(notifications.recipientId, lola))
  assert.equal(reporter!.kind, 'report_resolved')
  const [author] = await db.select().from(notifications).where(eq(notifications.recipientId, bayo))
  assert.deepEqual({ kind: author!.kind, post: author!.postId }, { kind: 'post_removed', post: reply })
})
