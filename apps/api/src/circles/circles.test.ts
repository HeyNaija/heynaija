import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, beforeEach, test } from 'node:test'
import { blocks, follows, memberOrgs, members, mutes, notifications, posts, profileBells } from '@heynaija/db'
import { and, eq } from 'drizzle-orm'
import { linesFor } from '../email/digest.js'
import { ExportService } from '../export/export.service.js'
import { MembersService } from '../members/members.service.js'
import { ModerationService, ModerationTargetError } from '../moderation/moderation.service.js'
import { NotificationsService } from '../notifications/notifications.service.js'
import { ParentNotFoundError, PostsService, QuotedPostNotFoundError } from '../posts/posts.service.js'
import { SitemapService } from '../sitemap/sitemap.service.js'
import { db, giveBirthDates, migrate, pool, reset } from '../test-db.js'
import { CircleRefusedError } from './circle-errors.js'
import { CirclesService } from './circles.service.js'
import { aSchoolWithASet, circleOf, enter } from './test-circles.js'

// Circles (docs/adr/0053): a private place for each set and each whole school. A
// circle's posts reach only the people in it now and their author. Every way a post
// can be read or acted on is tried here with a circle's post beside a public one,
// for someone in the circle, someone outside it who follows the author, and someone
// signed out; a new read path belongs in this file.

const names = ['ada', 'bayo', 'chi', 'dami', 'efe', 'femi', 'kid'] as const
const id = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<(typeof names)[number], string>
const SECRET = 'circle-words-xyz'
const postsService = () => new PostsService(db)
const circles = () => new CirclesService(db, postsService())

before(migrate)
beforeEach(async () => {
  await reset()
  await db.insert(members).values(names.map((handle) => ({ id: id[handle], handle })))
  await giveBirthDates(names.filter((n) => n !== 'kid').map((n) => id[n]))
  await giveBirthDates([id.kid], 16)
})
after(() => pool.end())

const ids = (list: { id: string }[]) => list.map((p) => p.id)

async function refusal(promise: Promise<unknown>): Promise<string> {
  try {
    await promise
  } catch (err) {
    if (err instanceof CircleRefusedError) return err.code
    throw err
  }
  assert.fail('expected a refusal')
}

/**
 * Ada and Bayo are in the school's 2009 set, findable by their years; Femi is too,
 * findable by anyone from the school. Dami finished in 2009 but chose Only me; Efe
 * left early, findable by anyone from the school. Chi is not at the school, and
 * follows Ada. Returns the school and its set's circle.
 */
async function aSet() {
  const school = await aSchoolWithASet(db, [id.ada, id.bayo])
  await enter(db, id.femi, school.orgId, { findable: 'org' })
  await enter(db, id.dami, school.orgId, { findable: 'only_me' })
  await enter(db, id.efe, school.orgId, { startYear: 2004, endYear: 2006, leftEarly: true, findable: 'org' })
  await db.insert(follows).values({ followerId: id.chi, followeeId: id.ada })
  return school
}

/** A post by Ada in the circle and a public one beside it, both found by "needle" and #topic. */
async function aCirclePost(circle: string) {
  const inCircle = await postsService().create(id.ada, `${SECRET} needle #topic`, { circle })
  const plain = await postsService().create(id.ada, 'plain needle #topic')
  return { inCircle: inCircle.id, plain: plain.id }
}

test('your circles: your set’s while you finished there and chose My years or Anyone; the all-years one with Anyone', async () => {
  const school = await aSet()
  const mine = async (who: string) => (await circles().mine(who)).map((c) => `${c.kind}${c.year ? ` ${c.year}` : ''}: ${c.name}`)
  const name = 'Seventh-day Adventist Secondary School'
  assert.deepEqual(await mine(id.ada), [`set 2009: ${name} · 2009 set`])
  assert.deepEqual(await mine(id.femi), [`set 2009: ${name} · 2009 set`, `all_years: ${name} · all years`])
  // Left early: in no set, so the all-years circle only (the owner's decision 7).
  assert.deepEqual(await mine(id.efe), [`all_years: ${name} · all years`])
  assert.deepEqual(await mine(id.dami), [], 'Only me puts you in no circle')
  assert.deepEqual(await mine(id.chi), [])
  const [set] = await circles().mine(id.ada)
  assert.equal(set!.id, school.circle)
  assert.equal(set!.members, 3, 'Ada, Bayo and Femi')
  assert.deepEqual(set!.school.slug, school.slug)
  assert.equal(set!.joined, true)
  assert.equal(set!.inFollowing, true)
  // Under 18: none, as in all of Find your set.
  await enter(db, id.kid, school.orgId)
  assert.equal(await refusal(circles().mine(id.kid)), 'adults_only')
  // Someone outside it learns nothing about it, not even that it is there.
  assert.equal(await refusal(circles().circle(id.chi, school.circle)), 'not_in_circle')
  assert.equal(await refusal(circles().circle(id.chi, randomUUID())), 'not_in_circle')
  assert.equal(await refusal(circles().postsOf(id.dami, school.circle, 20)), 'not_in_circle')
})

test('only someone in the circle posts there; replies and story updates stay in it; it never quotes or is quoted, reposted or pinned', async () => {
  const { circle } = await aSet()
  const s = postsService()
  assert.equal(await refusal(s.create(id.chi, 'let me in', { circle })), 'not_in_circle')
  assert.equal(await refusal(s.create(id.dami, 'only me', { circle })), 'not_in_circle')
  assert.equal(await refusal(s.create(id.kid, 'too young', { circle })), 'not_in_circle')
  const { id: post } = await s.create(id.ada, `${SECRET} reunion?`, { circle })
  const { id: reply } = await s.create(id.bayo, 'yes o', { replyTo: post })
  const { id: update } = await s.create(id.ada, 'it is on', { storyOf: post })
  const circleOfPost = async (postId: string) => (await db.select({ c: posts.circleId }).from(posts).where(eq(posts.id, postId)))[0]!.c
  assert.equal(await circleOfPost(reply), circle)
  assert.equal(await circleOfPost(update), circle)
  // Outside it, the post is not there to reply to or quote.
  await assert.rejects(s.create(id.chi, 'hi', { replyTo: post }), ParentNotFoundError)
  await assert.rejects(s.create(id.chi, 'look', { quote: post }), QuotedPostNotFoundError)
  // Inside it, it still never leaves.
  assert.equal(await refusal(s.create(id.bayo, 'look', { quote: post })), 'circle_quote')
  const { id: plain } = await s.create(id.chi, 'public')
  assert.equal(await refusal(s.create(id.ada, 'see this', { circle, quote: plain })), 'circle_quote')
  assert.equal(await refusal(s.repost(id.bayo, post)), 'circle_repost')
  assert.equal(await s.repost(id.chi, post), false)
  assert.equal(await s.pinToProfile(id.ada, post), false)
  // A circle the conversation is not in is refused, never posted somewhere else.
  assert.equal(await refusal(s.create(id.chi, 'my own story', { storyOf: plain, circle })), 'circle_mismatch')
  assert.equal(await refusal(s.create(id.bayo, 'to chi', { replyTo: plain, circle })), 'circle_mismatch')
  const other = await aSchoolWithASet(db, [id.bayo], 'Government College Ibadan')
  assert.equal(await refusal(s.create(id.bayo, 'wrong room', { replyTo: post, circle: other.circle })), 'circle_mismatch')
  // Someone who left the circle can no longer reply there: to them, it is not there.
  await circles().leave(id.bayo, circle)
  await assert.rejects(s.create(id.bayo, 'still here?', { replyTo: post }), ParentNotFoundError)
})

test('its author keeps their post once out of the circle, but hears nothing more from inside it', async () => {
  const { circle } = await aSet()
  const s = postsService()
  const { id: post } = await s.create(id.ada, `${SECRET} jollof or rice?`, {
    circle,
    poll: { multiple: false, options: ['Jollof', 'Rice'], expiresIn: 'never' },
  })
  const [jollof] = (await s.post(id.bayo, post))!.poll!.options
  await s.votePoll(id.bayo, post, [jollof!.id])
  assert.deepEqual((await s.pollVoters(id.ada, post, 20))!.voters.map((v) => v.member.handle), ['bayo'])
  await circles().leave(id.ada, circle)
  await s.like(id.femi, post)
  assert.ok(await s.post(id.ada, post), 'still hers to see and delete')
  assert.equal(await s.pollVoters(id.ada, post, 20), null, 'who voted names who is in it')
  assert.deepEqual((await new NotificationsService(db).list(id.ada, 20)).notifications, [], 'not the like, nor anything before')
  // A moderator's decision about it still reaches her.
  await db.insert(notifications).values({ recipientId: id.ada, kind: 'post_removed', postId: post })
  assert.deepEqual((await new NotificationsService(db).list(id.ada, 20)).notifications.map((n) => n.kind), ['post_removed'])
})

test('a circle’s post reaches only the people in it and its author: every list, page and search', async () => {
  const { circle } = await aSet()
  const { inCircle, plain } = await aCirclePost(circle)
  await db.insert(follows).values([{ followerId: id.bayo, followeeId: id.ada }])
  for (const [who, viewer] of [['signed out', null], ['a follower outside it', id.chi], ['Only me at the school', id.dami], ['left early', id.efe]] as const) {
    const s = postsService()
    const lists = {
      latest: (await s.feed(viewer, 20)).posts,
      profile: (await s.byAuthor(viewer, id.ada, 20)).posts,
      replies: (await s.byAuthor(viewer, id.ada, 20, undefined, 'replies')).posts,
      hashtag: (await s.withHashtag(viewer, 'topic', 20)).posts,
      search: await s.search(viewer, 'needle', 20),
      ...(viewer ? { following: (await s.followingFeed(viewer, 20)).posts, bookmarks: (await s.bookmarked(viewer, 20)).posts } : {}),
    }
    for (const [name, list] of Object.entries(lists)) {
      // Only Chi follows Ada, so only his Following has her public post.
      const shows = !['replies', 'bookmarks'].includes(name) && (name !== 'following' || viewer === id.chi)
      if (shows) assert.ok(ids(list).includes(plain), `${who}: ${name} has the public post`)
      assert.ok(!ids(list).includes(inCircle), `${who}: ${name} leaves the circle’s out`)
      assert.ok(!JSON.stringify(list).includes(SECRET), `${who}: ${name} sends none of its words`)
    }
    assert.equal(await s.post(viewer, inCircle), null, `${who}: the post itself`)
    assert.equal(await s.thread(viewer, inCircle), null, `${who}: its page`)
    assert.equal(await s.replies(viewer, inCircle), null, `${who}: its replies`)
    if (viewer) assert.equal(await s.like(viewer, inCircle), false, `${who}: cannot like it`)
    if (viewer) assert.equal(await s.bookmark(viewer, inCircle), false, `${who}: cannot save it`)
  }
  // Inside it: Bayo follows Ada; Femi does not, so it is there because of the circle.
  const s = postsService()
  const bayoFollowing = (await s.followingFeed(id.bayo, 20)).posts
  assert.deepEqual(ids(bayoFollowing), [plain, inCircle])
  const femiFollowing = (await s.followingFeed(id.femi, 20)).posts
  assert.deepEqual(femiFollowing.map((p) => [p.id, p.reason]), [[inCircle, 'circle']])
  const seen = await s.post(id.femi, inCircle)
  assert.deepEqual(seen!.circle, { id: circle, name: 'Seventh-day Adventist Secondary School · 2009 set', school: seen!.circle!.school })
  assert.equal((await s.post(id.femi, plain))!.circle, null)
  assert.ok(ids((await s.byAuthor(id.bayo, id.ada, 20)).posts).includes(inCircle), 'the author’s profile, for someone in it')
  assert.ok(ids(await s.search(id.bayo, 'needle', 20)).includes(inCircle))
  assert.ok(ids((await s.withHashtag(id.bayo, 'topic', 20)).posts).includes(inCircle))
  // Never in Latest, even inside it.
  assert.deepEqual(ids((await s.feed(id.bayo, 20)).posts), [plain])
  // The circle's own page.
  assert.deepEqual(ids((await circles().postsOf(id.bayo, circle, 20)).posts), [inCircle])
  // Liking, saving and voting are for the people in it.
  assert.equal(await s.like(id.bayo, inCircle), true)
  assert.equal(await s.bookmark(id.bayo, inCircle), true)
})

test('never in Discover, trending, the sitemap or someone else’s post count, for anyone', async () => {
  const { circle } = await aSet()
  const { inCircle, plain } = await aCirclePost(circle)
  for (const postId of [plain, inCircle]) {
    await postsService().create(id.bayo, 'reply', { replyTo: postId })
    await postsService().like(id.femi, postId)
  }
  assert.deepEqual(ids(await postsService().trending(id.bayo, 10)), [plain])
  for (const viewer of [id.bayo, id.ada, id.chi]) {
    const discovering = postsService()
    discovering.discoverRankings.now = () => Date.now() + 60_000
    const discovered = ids((await discovering.discover(viewer, 20)).posts)
    assert.ok(!discovered.includes(inCircle), 'not even its author’s own recent posts')
  }
  // Someone who posted only in circles is in no sitemap either.
  await postsService().create(id.femi, `${SECRET} only here`, { circle })
  const sitemap = new SitemapService(db)
  assert.deepEqual((await sitemap.posts(1))!.map((p) => p.id).sort(), [plain])
  assert.ok(!(await sitemap.profiles(1))!.map((p) => p.handle).includes('femi'))
  const count = async (viewer: string | null, handle: string) => (await new MembersService(db).profile(viewer, handle))!.postCount
  assert.equal(await count(id.ada, 'ada'), 2, 'your own count has them')
  assert.equal(await count(id.chi, 'ada'), 1)
  assert.equal(await count(id.bayo, 'ada'), 1, 'it would say they post in circles')
  assert.equal(await count(null, 'femi'), 0, 'she has posted only in a circle')
})

test('outside the circle a conversation through it is not there at all, not even as a placeholder', async () => {
  const { circle } = await aSet()
  const { id: post } = await postsService().create(id.ada, SECRET, { circle })
  const { id: reply } = await postsService().create(id.bayo, 'first', { replyTo: post })
  const { id: deeper } = await postsService().create(id.femi, 'second', { replyTo: reply })
  for (const viewer of [null, id.chi]) {
    assert.equal(await postsService().thread(viewer, deeper), null)
    assert.equal(await postsService().replies(viewer, reply), null)
    assert.equal(await postsService().post(viewer, reply), null)
  }
  const thread = await postsService().thread(id.bayo, deeper)
  assert.deepEqual(thread!.ancestors.map((p) => p.id), [post, reply])
})

test('leaving takes its posts away, saved ones too, until Join again; the Following switch is the member’s', async () => {
  const { circle } = await aSet()
  const { id: post } = await postsService().create(id.ada, SECRET, { circle })
  await postsService().bookmark(id.bayo, post)
  await circles().leave(id.bayo, circle)
  const [left] = await circles().mine(id.bayo)
  assert.equal(left!.joined, false)
  assert.equal(await postsService().post(id.bayo, post), null)
  assert.deepEqual(ids((await postsService().bookmarked(id.bayo, 20)).posts), [])
  assert.deepEqual(ids((await postsService().followingFeed(id.bayo, 20)).posts), [])
  assert.equal(await refusal(circles().postsOf(id.bayo, circle, 20)), 'left_circle')
  assert.equal(await refusal(circles().people(id.bayo, circle, 20)), 'left_circle')
  assert.equal((await circles().circle(id.ada, circle)).members, 2, 'Ada and Femi')
  await circles().join(id.bayo, circle)
  assert.deepEqual(ids((await postsService().bookmarked(id.bayo, 20)).posts), [post])

  // Show in my Following feed: off keeps the posts on the circle's page only.
  await circles().setInFollowing(id.bayo, circle, false)
  assert.deepEqual(ids((await postsService().followingFeed(id.bayo, 20)).posts), [])
  assert.deepEqual(ids((await circles().postsOf(id.bayo, circle, 20)).posts), [post])
  assert.equal((await circles().circle(id.bayo, circle)).inFollowing, false)
  await circles().setInFollowing(id.bayo, circle, true)
  assert.deepEqual(ids((await postsService().followingFeed(id.bayo, 20)).posts), [post])
  // Its author sees what they wrote, whether or not they are still in it.
  await circles().leave(id.ada, circle)
  assert.ok(await postsService().post(id.ada, post))
})

test('changing your years or “Who can find you here” moves you out at once; Only me shuts you out', async () => {
  const school = await aSet()
  const { id: post } = await postsService().create(id.ada, SECRET, { circle: school.circle })
  await db.update(memberOrgs).set({ endYear: 2010 }).where(and(eq(memberOrgs.memberId, id.bayo), eq(memberOrgs.orgId, school.orgId)))
  assert.equal(await postsService().post(id.bayo, post), null)
  assert.deepEqual((await circles().mine(id.bayo)).map((c) => c.year), [2010])
  await db.update(memberOrgs).set({ findable: 'only_me' }).where(and(eq(memberOrgs.memberId, id.femi), eq(memberOrgs.orgId, school.orgId)))
  assert.equal(await postsService().post(id.femi, post), null)
  assert.deepEqual(await circles().mine(id.femi), [])
})

test('a set you picked puts you in its circle: left early, or after repeating a class (docs/adr/0051)', async () => {
  const school = await aSet()
  const { id: post } = await postsService().create(id.ada, SECRET, { circle: school.circle })
  // Efe left early in 2006; once she picks the 2009 set she was in, she is in its circle.
  assert.equal(await postsService().post(id.efe, post), null)
  await db.update(memberOrgs).set({ setYear: 2009 }).where(and(eq(memberOrgs.memberId, id.efe), eq(memberOrgs.orgId, school.orgId)))
  assert.ok(await postsService().post(id.efe, post))
  assert.deepEqual((await circles().mine(id.efe)).map((c) => c.year), [2009, null])
  assert.ok((await circles().people(id.ada, school.circle, 50)).members.some((m) => m.handle === 'efe'))
  // Bayo repeated and finished in 2010; with the 2009 set picked he stays in its circle, not 2010's.
  await db.update(memberOrgs).set({ endYear: 2010, setYear: 2009 }).where(and(eq(memberOrgs.memberId, id.bayo), eq(memberOrgs.orgId, school.orgId)))
  assert.ok(await postsService().post(id.bayo, post))
  assert.deepEqual((await circles().mine(id.bayo)).map((c) => c.year), [2009])
  // In two sets, he is in both circles; with My years alone, not in the all-years one.
  await db.update(memberOrgs).set({ setYear: null, otherSetYear: 2009 }).where(and(eq(memberOrgs.memberId, id.bayo), eq(memberOrgs.orgId, school.orgId)))
  assert.ok(await postsService().post(id.bayo, post))
  assert.deepEqual((await circles().mine(id.bayo)).map((c) => c.year), [2010, 2009])
  assert.ok((await circles().people(id.ada, school.circle, 50)).members.some((m) => m.handle === 'bayo'))
})

test('People: everyone else in the circle with who is who, less anyone blocked either way and your own mutes', async () => {
  const { circle, orgId } = await aSet()
  await db.update(memberOrgs).set({ knownAs: 'Bayo Lagos', classOrCourse: 'SS3 Science' }).where(and(eq(memberOrgs.memberId, id.bayo), eq(memberOrgs.orgId, orgId)))
  const page = await circles().people(id.ada, circle, 20)
  assert.deepEqual(page.members.map((m) => m.handle).sort(), ['bayo', 'femi'])
  assert.equal(page.total, 2)
  const bayo = page.members.find((m) => m.handle === 'bayo')!
  assert.deepEqual([bayo.knownAs, bayo.classOrCourse, bayo.endYear], ['Bayo Lagos', 'SS3 Science', 2009])
  await db.insert(blocks).values({ blockerId: id.femi, blockedId: id.ada })
  await db.insert(mutes).values({ muterId: id.ada, mutedId: id.bayo })
  assert.deepEqual((await circles().people(id.ada, circle, 20)).members, [])
  assert.deepEqual((await circles().people(id.bayo, circle, 20)).members.map((m) => m.handle).sort(), ['ada', 'femi'])
  assert.equal((await circles().circle(id.ada, circle)).members, 2, 'Ada and Bayo: not Femi, who blocked her')
  assert.equal(await refusal(circles().people(id.chi, circle, 20)), 'not_in_circle')
})

test('only the people in it are told: mentions and replies; no bells ring; push and email name the circle, never its words', async () => {
  const { circle } = await aSet()
  await db.insert(follows).values({ followerId: id.bayo, followeeId: id.ada })
  await db.insert(profileBells).values([{ memberId: id.chi, authorId: id.ada }, { memberId: id.bayo, authorId: id.ada }])
  const s = postsService()
  const { id: post } = await s.create(id.ada, `${SECRET} @bayo @chi`, { circle })
  await s.bellsRung()
  const { id: reply } = await s.create(id.femi, 'count me in', { replyTo: post })
  const told = async (who: string) => await db.select({ kind: notifications.kind }).from(notifications).where(eq(notifications.recipientId, who))
  assert.deepEqual(await told(id.chi), [], 'named, but outside it; and a follower’s bell does not ring')
  assert.deepEqual((await told(id.bayo)).map((n) => n.kind), ['mention'])
  assert.deepEqual((await told(id.ada)).map((n) => n.kind), ['reply'])
  const [mention] = (await new NotificationsService(db).list(id.bayo, 20)).notifications
  assert.equal(mention!.post!.circle!.id, circle)
  // In the email's (and push's) words: who and where, with no quote.
  const [line] = linesFor([{ kind: 'reply', actor: 'femi', postId: reply, excerpt: null, community: null, circle: 'SDA · 2009 set' }], '')
  assert.deepEqual([line!.headline, line!.quote], ['@femi replied to your post in SDA · 2009 set', null])
  const [quoted] = linesFor([{ kind: 'mention', actor: 'ada', postId: post, excerpt: SECRET, community: null, circle: 'SDA · 2009 set' }], '')
  assert.equal(quoted!.quote, null, 'not even if a caller passed its words')
  // Out of the circle, out of what you are told about it.
  await circles().leave(id.bayo, circle)
  assert.deepEqual((await new NotificationsService(db).list(id.bayo, 20)).notifications, [])
})

test('a report on a circle’s post comes only from someone who can see it', async () => {
  const { circle } = await aSet()
  const { id: post } = await postsService().create(id.ada, SECRET, { circle })
  const moderation = new ModerationService(db)
  await assert.rejects(moderation.report(id.chi, { postId: post }, 'spam'), ModerationTargetError)
  await moderation.report(id.bayo, { postId: post }, 'spam')
})

test('the export names the circle of each of your posts, and your choices about your circles', async () => {
  const { circle } = await aSet()
  await postsService().create(id.ada, SECRET, { circle })
  await circles().setInFollowing(id.ada, circle, false)
  const data = (await new ExportService(db).export(id.ada, null))!
  assert.deepEqual(data.posts.map((p) => p.circle), ['Seventh-day Adventist Secondary School · 2009 set'])
  assert.deepEqual(data.circleChoices.map((c) => [c.circle, c.inFollowing, c.leftAt]), [['Seventh-day Adventist Secondary School · 2009 set', false, null]])
})

test('the all-years circle is everyone who chose Anyone from this school, left early or not', async () => {
  const school = await aSet()
  const allYears = await circleOf(db, school.orgId, 'all_years')
  assert.equal(await refusal(postsService().create(id.ada, 'hello all', { circle: allYears })), 'not_in_circle')
  const { id: post } = await postsService().create(id.efe, 'hello all', { circle: allYears })
  assert.ok(await postsService().post(id.femi, post))
  assert.equal(await postsService().post(id.ada, post), null)
})
