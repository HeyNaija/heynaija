import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, beforeEach, test } from 'node:test'
import { members, posts } from '@heynaija/db'
import { eq } from 'drizzle-orm'
import { db, giveBirthDates, migrate, pool, reset } from '../test-db.js'
import { PostsService } from './posts.service.js'

// A moderator's label (docs/adr/0049) travels with the post wherever it is read,
// to everyone who can read it, signed out too. It hides nothing, but a labelled
// post is never recommended: not in Trending, not in Discover.

const ada = randomUUID() // posts the figures
const bayo = randomUUID() // a reader
const kid = randomUUID() // 15: the label hides nothing, so it shows to minors too
const service = () => new PostsService(db)
const ids = (list: { id: string }[]) => list.map((p) => p.id)

const TITLE = 'Unverified result: check INEC’s IReV'
const label = (id: string) => db.update(posts).set({ moderatorLabel: 'unverified_result' }).where(eq(posts.id, id))

before(migrate)
beforeEach(async () => {
  await reset()
  await db.insert(members).values([
    { id: ada, handle: 'ada' },
    { id: bayo, handle: 'bayo' },
    { id: kid, handle: 'kid' },
  ])
  await giveBirthDates([ada, bayo])
  await giveBirthDates([kid], 15)
})
after(() => pool.end())

test('a labelled post carries the label and its words for every reader; an unlabelled one carries null', async () => {
  const figures = await service().create(ada, 'PU 004 Surulere: 212, 187, 40')
  const plain = await service().create(ada, 'good morning')
  await label(figures.id)

  for (const viewer of [null, bayo, kid, ada]) {
    const post = (await service().post(viewer, figures.id))!
    assert.equal(post.text, 'PU 004 Surulere: 212, 187, 40', 'it hides nothing')
    assert.deepEqual(post.moderatorLabel, {
      kind: 'unverified_result',
      title: TITLE,
      text: 'HeyNaija’s moderators have not checked these figures. Only INEC declares results.',
      link: { text: 'Look up the result forms on IReV', url: 'https://inecelectionresults.ng/', site: 'inecelectionresults.ng' },
    })
    assert.equal((await service().post(viewer, plain.id))!.moderatorLabel, null)
  }
  // In lists too: the author's profile and the latest feed.
  const [listed] = (await service().byAuthor(null, ada, 20)).posts.filter((p) => p.id === figures.id)
  assert.equal(listed?.moderatorLabel?.title, TITLE)
  const inFeed = (await service().feed(null, 20)).posts.find((p) => p.id === figures.id)
  assert.equal(inFeed?.moderatorLabel?.kind, 'unverified_result')
})

test('a labelled reply carries it in its thread, and a quoted post carries it inside the quote', async () => {
  const root = await service().create(bayo, 'any results from Surulere?')
  const reply = await service().create(ada, 'PU 004: 212, 187, 40', { replyTo: root.id })
  const quote = await service().create(bayo, 'is this right?', { quote: reply.id })
  await label(reply.id)

  const thread = (await service().thread(null, root.id))!
  const shown = thread.replies.find((r) => r.id === reply.id)
  assert.ok(shown && !('unavailable' in shown && shown.unavailable))
  assert.equal((shown as { moderatorLabel: { title: string } | null }).moderatorLabel?.title, TITLE)

  const quoting = (await service().post(null, quote.id))!
  assert.equal(quoting.moderatorLabel, null, 'the quote post itself is not labelled')
  assert.ok(quoting.quote && !quoting.quote.unavailable)
  assert.equal(quoting.quote.moderatorLabel?.title, TITLE)
})

test('labelled posts never trend and are never recommended in Discover, even when labelled after the ranking', async () => {
  const plain = await service().create(ada, 'plain')
  const early = await service().create(ada, 'labelled before ranking')
  const late = await service().create(ada, 'labelled after ranking')
  for (const id of [plain.id, early.id, late.id]) await service().create(bayo, 'reply', { replyTo: id })
  await label(early.id)

  const trending = service()
  assert.deepEqual(new Set(ids(await trending.trending(bayo, 10))), new Set([plain.id, late.id]))
  // Discover is ranked as of the start of a minute: the next one has these posts.
  const discovering = service()
  discovering.discoverRankings.now = () => Date.now() + 60_000
  const first = ids((await discovering.discover(bayo, 20)).posts)
  assert.ok(first.includes(plain.id) && first.includes(late.id) && !first.includes(early.id))

  // Labelled once the minute was ranked and Trending was read: gone from both at once.
  await label(late.id)
  assert.deepEqual(ids(await trending.trending(bayo, 10)), [plain.id])
  const again = ids((await discovering.discover(bayo, 20)).posts)
  assert.ok(again.includes(plain.id) && !again.includes(late.id))

  // Still on the author's profile and in the latest feed: the label keeps it out of recommendations only.
  assert.ok(ids((await service().byAuthor(bayo, ada, 20)).posts).includes(late.id))
  assert.ok(ids((await service().feed(bayo, 20)).posts).includes(late.id))
})
