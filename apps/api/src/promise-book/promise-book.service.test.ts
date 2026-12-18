import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, beforeEach, test } from 'node:test'
import { members, moderationActions, notifications, posts, profileBadges, storyFollows } from '@heynaija/db'
import { asc, eq } from 'drizzle-orm'
import type { AppEnv } from '../env.js'
import { FeatureFlags, type Snapshot } from '../flags/feature-flags.js'
import type { FlagOverride } from '../flags/registry.js'
import { RESERVED_HANDLES } from '../members/automated.js'
import { ModerationService, NotAModeratorError } from '../moderation/moderation.service.js'
import { PostsService, StoryNotFoundError } from '../posts/posts.service.js'
import { db, giveBirthDates, migrate, pool, reset } from '../test-db.js'
import { PROMISE_BOOK_BIO, PROMISE_BOOK_FALLBACK_HANDLE, PROMISE_BOOK_HANDLE, PROMISE_BOOK_ID } from './promise-book-ids.js'
import { ensurePromiseBook } from './promise-book-setup.js'
import { PromiseBookClosedError, PromiseBookService } from './promise-book.service.js'

const moderation = new ModerationService(db)
const postsService = new PostsService(db)

/** The flag as a test wants it: its default for `env`, or an override. */
let override: FlagOverride | undefined
const flagsFor = (env: AppEnv) =>
  new FeatureFlags(db, env, { ttlMs: 0, load: async (): Promise<Snapshot> => new Map(override ? [['promiseBook', override]] : []) })
const bookIn = (env: AppEnv) => new PromiseBookService(db, postsService, moderation, flagsFor(env), env)
const book = bookIn('development')

const sam = randomUUID() // site moderator
const lola = randomUUID() // moderator of one community only
const ada = randomUUID() // ordinary member

before(migrate)
beforeEach(async () => {
  await reset()
  override = undefined
  await db.insert(members).values([
    { id: sam, handle: 'sam' },
    { id: lola, handle: 'lola' },
    { id: ada, handle: 'ada' },
  ])
  await giveBirthDates([sam, lola, ada])
  await moderation.setSiteModerator('sam', true)
  await ensurePromiseBook(db)
})
after(() => pool.end())

const logged = async () =>
  (await db.select().from(moderationActions).orderBy(asc(moderationActions.createdAt))).map((a) => ({
    actor: a.actorId,
    action: a.action,
    postId: a.postId,
    note: a.note,
  }))

test('the account is made once, with the official badge, and its handles are reserved', async () => {
  await ensurePromiseBook(db)
  const [account] = await db.select().from(members).where(eq(members.id, PROMISE_BOOK_ID))
  assert.equal(account!.handle, PROMISE_BOOK_HANDLE)
  assert.equal(account!.displayName, 'Promise Book')
  assert.equal(account!.bio, PROMISE_BOOK_BIO)
  assert.ok(PROMISE_BOOK_BIO.length <= 160)
  assert.equal(account!.emailNotifications, false)
  assert.deepEqual(
    (await db.select({ kind: profileBadges.kind }).from(profileBadges).where(eq(profileBadges.memberId, PROMISE_BOOK_ID))).map((b) => b.kind),
    ['automated'],
  )
  assert.ok(RESERVED_HANDLES.includes(PROMISE_BOOK_HANDLE))
  assert.ok(RESERVED_HANDLES.includes(PROMISE_BOOK_FALLBACK_HANDLE))
})

test('someone who already had the handle keeps it, and the account takes the other', async () => {
  await reset()
  await db.insert(members).values({ id: ada, handle: PROMISE_BOOK_HANDLE })
  await ensurePromiseBook(db)
  const [account] = await db.select().from(members).where(eq(members.id, PROMISE_BOOK_ID))
  assert.equal(account!.handle, PROMISE_BOOK_FALLBACK_HANDLE)
  const [person] = await db.select().from(members).where(eq(members.id, ada))
  assert.equal(person!.handle, PROMISE_BOOK_HANDLE)
})

test('a site moderator posts an entry as the account, and it is logged under their name', async () => {
  const { id } = await book.newEntry(sam, 'Promise: 6,000 MW by 31 December 2009\n“Quote.”\nhttps://example.org/source')
  const [post] = await db.select().from(posts).where(eq(posts.id, id))
  assert.equal(post!.authorId, PROMISE_BOOK_ID)
  assert.equal(post!.replyAudience, 'everyone')
  assert.deepEqual(await logged(), [{ actor: sam, action: 'promise_book_entry', postId: id, note: '' }])

  const desk = await book.desk(sam)
  assert.equal(desk.entries.length, 1)
  assert.equal(desk.entries[0]!.firstLine, 'Promise: 6,000 MW by 31 December 2009')
  assert.equal(desk.entries[0]!.updates, 0)
  assert.equal(desk.entries[0]!.lastUpdateAt, null)
  assert.deepEqual(desk.replies, { open: 1, closed: 0 })
})

test('an update goes on the entry, its followers are told, and the public line gives its date', async () => {
  const { id: entry } = await book.newEntry(sam, 'Promise: an entry')
  await db.insert(storyFollows).values({ storyId: entry, memberId: ada })
  const { id: update } = await book.addUpdate(sam, entry, 'Vanguard reported in March 2010 that…')
  const [row] = await db.select().from(posts).where(eq(posts.id, update))
  assert.equal(row!.storyId, entry)
  assert.equal(row!.authorId, PROMISE_BOOK_ID)
  const told = await db.select().from(notifications).where(eq(notifications.recipientId, ada))
  assert.deepEqual(told.map((n) => [n.kind, n.postId]), [['story_update', update]])
  assert.deepEqual((await logged()).map((l) => [l.action, l.postId]), [['promise_book_entry', entry], ['promise_book_update', update]])

  const about = await book.about()
  assert.equal(about.open, true)
  assert.equal(about.drafts, true)
  assert.equal(about.entries.length, 1)
  assert.equal(about.entries[0]!.id, entry)
  assert.equal(about.entries[0]!.updates, 1)
  assert.equal(about.entries[0]!.lastUpdateAt, row!.createdAt.toISOString())
  // An update is not an entry of its own.
  assert.ok(!about.entries.some((e) => e.id === update))
})

test('an update goes only on a Promise Book entry, never on a member’s post or on an update', async () => {
  const { id: theirs } = await postsService.create(ada, 'my own post')
  await assert.rejects(book.addUpdate(sam, theirs, 'Hijack'), StoryNotFoundError)
  const { id: entry } = await book.newEntry(sam, 'Promise: an entry')
  const { id: update } = await book.addUpdate(sam, entry, 'An update')
  await assert.rejects(book.addUpdate(sam, update, 'An update to an update'), StoryNotFoundError)
})

test('only site moderators may post, and only while the flag is on for them', async () => {
  for (const who of [ada, lola]) {
    await assert.rejects(book.newEntry(who, 'Promise: no'), NotAModeratorError)
    await assert.rejects(book.desk(who), NotAModeratorError)
    await assert.rejects(book.setReplies(who, false), NotAModeratorError)
  }
  // Production: off by default.
  await assert.rejects(bookIn('production').newEntry(sam, 'Promise: no'), PromiseBookClosedError)
  assert.equal((await db.select().from(posts)).length, 0)
  assert.equal((await logged()).length, 0)
})

test('on for a list of moderators, they can post but the public pages stay closed', async () => {
  override = { enabled: null, allow: new Set([sam]) }
  const prod = bookIn('production')
  const { id } = await prod.newEntry(sam, 'Promise: posted before the pages open')
  assert.ok(id)
  assert.deepEqual(await prod.about(), { open: false, drafts: false, entries: [] })
  // On for everyone in production: open, and only checked pages may show.
  override = { enabled: true, allow: new Set() }
  const about = await prod.about()
  assert.equal(about.open, true)
  assert.equal(about.drafts, false)
  assert.deepEqual(about.entries.map((e) => e.id), [id])
})

test('closing replies closes every Promise Book post at once, new ones too, and opening them reopens all', async () => {
  const { id: one } = await book.newEntry(sam, 'Promise: one')
  const { id: two } = await book.newEntry(sam, 'Promise: two')
  const { id: update } = await book.addUpdate(sam, one, 'An update')
  const { id: theirs } = await postsService.create(ada, 'a member’s own post')

  assert.deepEqual(await book.setReplies(sam, false), { changed: 3 })
  const audience = async (id: string) => (await db.select({ a: posts.replyAudience }).from(posts).where(eq(posts.id, id)))[0]!.a
  for (const id of [one, two, update]) assert.equal(await audience(id), 'mentioned')
  assert.equal(await audience(theirs), 'everyone')
  assert.deepEqual((await book.desk(sam)).replies, { open: 0, closed: 3 })

  // Nobody can reply while closed: the entries mention nobody.
  await assert.rejects(postsService.create(ada, 'a reply', { replyTo: one }))
  // An update and a new entry made meanwhile are closed too.
  const { id: late } = await book.addUpdate(sam, two, 'A correction')
  const { id: three } = await book.newEntry(sam, 'Promise: three')
  assert.equal(await audience(late), 'mentioned')
  assert.equal(await audience(three), 'mentioned')
  // Closing again changes nothing.
  assert.deepEqual(await book.setReplies(sam, false), { changed: 0 })

  assert.deepEqual(await book.setReplies(sam, true), { changed: 5 })
  for (const id of [one, two, update, late, three]) assert.equal(await audience(id), 'everyone')
  await postsService.create(ada, 'a reply', { replyTo: one })

  const log = (await logged()).filter((l) => l.action.endsWith('_replies'))
  assert.deepEqual(log.map((l) => [l.actor, l.action, l.note]), [
    [sam, 'promise_book_close_replies', '3 posts'],
    [sam, 'promise_book_close_replies', '0 posts'],
    [sam, 'promise_book_open_replies', '5 posts'],
  ])
})

test('an entry taken down by a moderator leaves the public list', async () => {
  const { id } = await book.newEntry(sam, 'Promise: taken down')
  await db.update(posts).set({ removedAt: new Date() }).where(eq(posts.id, id))
  assert.deepEqual((await book.about()).entries, [])
  assert.deepEqual((await book.desk(sam)).entries, [])
})
