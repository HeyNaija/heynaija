import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, beforeEach, test } from 'node:test'
import { communities, communityMemberships, follows, ideas, media, members, notifications, postHashtags, posts, postVersions, reports } from '@heynaija/db'
import { eq, sql } from 'drizzle-orm'
import { TextLinksError } from '../links/link-text.js'
import { ExportService } from '../export/export.service.js'
import { ModerationService } from '../moderation/moderation.service.js'
import { db, migrate, pool, reset } from '../test-db.js'
import { PostEditError, PostEditsService } from './post-edits.service.js'
import { PostsService } from './posts.service.js'

const service = new PostsService(db)
const edits = new PostEditsService(db, service)
const ada = randomUUID()
const bayo = randomUUID()
const chi = randomUUID()

before(migrate)
beforeEach(async () => {
  await reset()
  await db.insert(members).values([
    { id: ada, handle: 'ada' },
    { id: bayo, handle: 'bayo' },
    { id: chi, handle: 'chi' },
  ])
})
after(() => pool.end())

const words = (text: string, textLinks: { start: number; length: number; url: string }[] = []) => ({ text, textLinks })
const shown = async (id: string, viewer: string | null = ada) => (await service.post(viewer, id))!
const refused = (code: string) => (err: unknown) => err instanceof PostEditError && err.code === code
/** Moves a post, and anything it said before, back in time. */
const postedAgo = (id: string, ago: string) => db.execute(sql`update posts set created_at = now() - ${ago}::interval where id = ${id}`)
const told = async (postId: string) =>
  (await db.select({ to: notifications.recipientId, kind: notifications.kind }).from(notifications).where(eq(notifications.postId, postId)))

test('an edit changes the words, says when, and keeps what the post said, its likes and its replies', async () => {
  const { id } = await service.create(ada, 'Good mornin Lagos #Traffic')
  await service.like(bayo, id)
  await service.create(chi, 'Morning!', { replyTo: id })
  const before = await shown(id)
  assert.equal(before.editedAt, null)

  await edits.edit(ada, id, words('Good morning Lagos #Commute'))

  const now = await shown(id, bayo)
  assert.equal(now.text, 'Good morning Lagos #Commute')
  assert.ok(now.editedAt instanceof Date && now.editedAt >= now.createdAt)
  assert.deepEqual(now.createdAt, before.createdAt)
  assert.deepEqual([now.likeCount, now.replyCount, now.viewerLiked], [1, 1, true])
  assert.deepEqual(now.hashtags, [{ tag: 'commute', start: 19, length: 8 }])
  // It leaves the topic it no longer names.
  assert.deepEqual((await db.select({ tag: postHashtags.tag }).from(postHashtags)).map((h) => h.tag), ['commute'])

  const versions = (await edits.versions(null, id))!
  assert.deepEqual(versions.map((v) => v.text), ['Good morning Lagos #Commute', 'Good mornin Lagos #Traffic'])
  assert.deepEqual(versions.map((v) => v.publishedAt), [now.editedAt, now.createdAt])
  assert.deepEqual(versions[1]!.hashtags, [{ tag: 'traffic', start: 18, length: 8 }])
})

test('a post that was never edited has one version', async () => {
  const { id } = await service.create(ada, 'As it was')
  assert.deepEqual((await edits.versions(bayo, id))!.map((v) => v.text), ['As it was'])
})

test('it can be edited for 60 minutes, and its author alone is told how long is left', async () => {
  const { id } = await service.create(ada, 'First')
  const mine = await shown(id)
  assert.equal(mine.viewerEdit!.left, 5)
  assert.equal(mine.viewerEdit!.until.getTime() - mine.createdAt.getTime(), 60 * 60_000)
  assert.equal((await shown(id, bayo)).viewerEdit, null)
  assert.equal((await shown(id, null)).viewerEdit, null)

  await postedAgo(id, '59 minutes')
  await edits.edit(ada, id, words('Second'))
  // An edit does not start the hour again.
  await postedAgo(id, '61 minutes')
  assert.equal((await shown(id)).viewerEdit, null)
  await assert.rejects(edits.edit(ada, id, words('Third')), refused('edit_time_over'))
  assert.equal((await shown(id)).text, 'Second')
})

test('it can be edited five times, and saving it unchanged uses none of them', async () => {
  const { id } = await service.create(ada, 'v0')
  for (let n = 1; n <= 5; n++) {
    await edits.edit(ada, id, words(`v${n}`))
    await edits.edit(ada, id, words(`v${n}`))
    assert.equal((await shown(id)).viewerEdit?.left ?? 0, 5 - n)
  }
  await assert.rejects(edits.edit(ada, id, words('v6')), refused('edits_used'))
  assert.deepEqual((await edits.versions(null, id))!.map((v) => v.text), ['v5', 'v4', 'v3', 'v2', 'v1', 'v0'])
})

test('two edits sent at once are both kept, one after the other', async () => {
  const { id } = await service.create(ada, 'start')
  await Promise.all([edits.edit(ada, id, words('left')), edits.edit(ada, id, words('right'))])
  const texts = (await edits.versions(null, id))!.map((v) => v.text)
  assert.equal(texts.length, 3)
  assert.equal(texts[2], 'start')
  assert.deepEqual([...texts.slice(0, 2)].sort(), ['left', 'right'])
})

test("nobody can edit someone else's post, one that is gone, or one a moderator took down", async () => {
  const { id } = await service.create(ada, 'mine')
  assert.equal(await edits.edit(bayo, id, words('hers')), null)
  assert.equal(await edits.edit(ada, randomUUID(), words('nothing')), null)
  await db.update(posts).set({ removedAt: new Date() }).where(eq(posts.id, id))
  assert.equal(await edits.edit(ada, id, words('back?')), null)
  await db.update(posts).set({ removedAt: null }).where(eq(posts.id, id))
  await service.remove(ada, id)
  assert.equal(await edits.edit(ada, id, words('back?')), null)
  assert.equal(await edits.versions(ada, id), null)
})

test('replies, polls and ideas cannot be edited', async () => {
  const { id } = await service.create(ada, 'Which one?', { poll: { multiple: false, options: ['Jollof', 'Fried'], expiresIn: '7_days' } })
  const reply = await service.create(ada, 'Jollof, clearly', { replyTo: id })
  const idea = await service.create(ada, 'Edit posts, please')
  await db.insert(ideas).values({ postId: idea.id, kind: 'idea', title: 'Edit posts' })
  for (const post of [id, reply.id, idea.id]) {
    assert.equal((await shown(post)).viewerEdit, null)
    await assert.rejects(edits.edit(ada, post, words('Something else')), refused('not_editable'))
  }
})

test('quotes and posts in a community can be edited, and a quote shows that the post it quotes was', async () => {
  const [community] = await db.insert(communities).values({ slug: 'lagos', name: 'Lagos', description: '' }).returning()
  await db.insert(communityMemberships).values({ communityId: community!.id, memberId: ada })
  const { id } = await service.create(ada, 'I love it', { communitySlug: 'lagos' })
  const quote = await service.create(bayo, 'So do I', { quote: id })
  await edits.edit(ada, id, words('I hate it'))
  await edits.edit(bayo, quote.id, words('I did'))

  const seen = await shown(quote.id, chi)
  assert.equal(seen.text, 'I did')
  assert.ok(seen.quote && !seen.quote.unavailable)
  assert.equal(seen.quote.text, 'I hate it')
  assert.ok(seen.quote.editedAt instanceof Date)
  assert.equal((await shown(id, chi)).community!.slug, 'lagos')
})

test('an edit cannot leave a post with nothing in it, but one with a picture needs no words', async () => {
  const { id } = await service.create(ada, 'Only words')
  await assert.rejects(edits.edit(ada, id, words('')), refused('post_empty'))
  const [image] = await db.insert(media).values({ ownerId: ada, kind: 'post_image', status: 'ready', contentType: 'image/jpeg', bytes: 1, width: 10, height: 10 }).returning()
  const pictured = await service.create(ada, 'My lunch', { images: [{ id: image!.id, alt: 'Rice' }] })
  await edits.edit(ada, pictured.id, words(''))
  const now = await shown(pictured.id)
  assert.equal(now.text, '')
  assert.deepEqual(now.images.map((i) => i.alt), ['Rice'])
})

test('links behind words are checked, kept with each version, and give the card a new address', async () => {
  const text = 'Read this today'
  const link = { start: 5, length: 4, url: 'https://example.com/one' }
  const { id, linkUrl } = await service.create(ada, text, { textLinks: [link] })
  assert.equal(linkUrl, 'https://example.com/one')

  // The same words and the same links: nothing changed.
  assert.deepEqual(await edits.edit(ada, id, words(text, [link])), { newLink: null })
  assert.equal((await shown(id)).editedAt, null)
  // Only the address behind the words changed: an edit all the same.
  assert.deepEqual(await edits.edit(ada, id, words(text, [{ ...link, url: 'https://example.com/two' }])), { newLink: 'https://example.com/two' })
  const [now, first] = (await edits.versions(null, id))!
  assert.deepEqual([now!.links[0]!.url, first!.links[0]!.url], ['https://example.com/two', 'https://example.com/one'])
  await assert.rejects(edits.edit(ada, id, words('Hello @bayo', [{ start: 6, length: 5, url: 'https://example.com' }])), TextLinksError)
  assert.deepEqual(await edits.edit(ada, id, words('No links now')), { newLink: null })
  assert.equal((await shown(id)).linkPreview, null)
})

test('members an edit names for the first time are told once; the author’s followers are not told again', async () => {
  await db.insert(follows).values({ followerId: chi, followeeId: ada })
  const { id } = await service.create(ada, 'Hello @bayo')
  await service.bellsRung()
  assert.deepEqual(await told(id), [{ to: bayo, kind: 'mention' }])
  await edits.edit(ada, id, words('Hello'))
  assert.deepEqual((await shown(id)).mentions, [])
  await edits.edit(ada, id, words('Hello @bayo and @chi'))
  await edits.edit(ada, id, words('Hello again @bayo and @chi'))
  assert.deepEqual((await told(id)).map((n) => `${n.kind} ${n.to}`).sort(), [`mention ${bayo}`, `mention ${chi}`].sort())
  assert.deepEqual((await shown(id)).mentions.map((m) => m.handle), ['bayo', 'chi'])
})

test('one post tells at most ten members that it names them, over all its edits', async () => {
  const many = Array.from({ length: 14 }, (_, i) => ({ id: randomUUID(), handle: `friend${i}` }))
  await db.insert(members).values(many)
  const naming = (from: number, to: number) => many.slice(from, to).map((m) => `@${m.handle}`).join(' ')
  const { id } = await service.create(ada, naming(0, 6))
  await edits.edit(ada, id, words(naming(0, 14)))
  assert.equal((await told(id)).length, 10)
})

test('a report shows what the post said when it was reported, if it was edited after', async () => {
  const moderation = new ModerationService(db)
  await db.update(members).set({ role: 'moderator' }).where(eq(members.id, chi))
  const { id } = await service.create(ada, 'one')
  await edits.edit(ada, id, words('two'))
  await db.insert(reports).values({ reporterId: bayo, postId: id, memberId: ada, reason: 'spam', details: '' })
  const queue = async () => (await moderation.queue(chi))[0]!.post!
  assert.deepEqual([(await queue()).text, (await queue()).textWhenReported], ['two', null])
  await edits.edit(ada, id, words('three'))
  await edits.edit(ada, id, words('four'))
  assert.deepEqual([(await queue()).text, (await queue()).textWhenReported], ['four', 'two'])
})

test('a member’s download has what their posts said before', async () => {
  const { id } = await service.create(ada, 'before')
  await edits.edit(ada, id, words('after'))
  const data = (await new ExportService(db).export(ada, null))!
  const post = data.posts.find((p) => p.id === id)!
  assert.equal(post.text, 'after')
  assert.ok(post.editedAt)
  assert.deepEqual(post.earlierVersions.map((v) => v.text), ['before'])
  assert.equal((await db.select().from(postVersions)).length, 1)
})
