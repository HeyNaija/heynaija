import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, beforeEach, test } from 'node:test'
import { communities, members, reports, STANDARD_COMMUNITY_RULES } from '@heynaija/db'
import { HttpException } from '@nestjs/common'
import { eq } from 'drizzle-orm'
import type { AuthedRequest } from '../auth/session.guard.js'
import { FeatureFlags } from '../flags/feature-flags.js'
import { PostsService } from '../posts/posts.service.js'
import { MemoryRateLimiter } from '../rate-limit.js'
import { db, giveBirthDates, migrate, pool, reset } from '../test-db.js'
import { ModerationController } from './moderation.controller.js'
import { ModerationService } from './moderation.service.js'

const sam = randomUUID() // site moderator
const ada = randomUUID() // ordinary member

const moderation = new ModerationService(db)
const controller = new ModerationController(moderation, new MemoryRateLimiter(), new FeatureFlags(db, 'production'))
const as = (id: string) => ({ member: { id } }) as AuthedRequest

before(migrate)
beforeEach(async () => {
  await reset()
  await db.insert(members).values([
    { id: sam, handle: 'sam' },
    { id: ada, handle: 'ada' },
  ])
  await moderation.setSiteModerator('sam', true)
})
after(() => pool.end())

const status = async (run: () => Promise<unknown>) => {
  try {
    await run()
    return 200
  } catch (err) {
    assert.ok(err instanceof HttpException, String(err))
    return err.getStatus()
  }
}

const body = {
  slug: 'unn-physics-anime',
  name: 'UNN Physics Anime Club',
  description: 'Anime nights and trivia for UNN Physics students.',
  rules: '',
  moderator: '',
  note: '',
}
const stored = async (slug: string) => (await db.select().from(communities).where(eq(communities.slug, slug)))[0]

test('creating a community: one line each for the name and description, one rule a line, no moderator when the field is empty', async () => {
  assert.deepEqual(
    await controller.createCommunity(as(sam), {
      ...body,
      name: '  UNN   Physics\nAnime Club ',
      description: 'Anime nights\tand trivia\nfor UNN Physics students.',
      rules: ' No spoilers.\r\n\r\n\r\nBe kind.  \n',
    }),
    { slug: 'unn-physics-anime' },
  )
  const made = await stored('unn-physics-anime')
  assert.deepEqual([made?.name, made?.description, made?.rules], [
    'UNN Physics Anime Club',
    'Anime nights and trivia for UNN Physics students.',
    'No spoilers.\nBe kind.',
  ])

  // Rules and moderator may be left out altogether: the standard rules, and nobody yet.
  const { rules: _r, moderator: _m, note: _n, ...bare } = body
  await controller.createCommunity(as(sam), { ...bare, slug: 'unn-anime-2', name: 'UNN Anime Two' })
  assert.equal((await stored('unn-anime-2'))?.rules, STANDARD_COMMUNITY_RULES)
})

test('creating a community: site moderators only, and bad input is a 400 that makes nothing', async () => {
  assert.equal(await status(() => controller.createCommunity(as(ada), body)), 403)
  for (const bad of [
    { slug: 'UNN Physics' },
    { slug: 'ab' },
    { slug: 'a'.repeat(41) },
    { name: 'ab' },
    { name: 'x'.repeat(51) },
    { description: 'too short' },
    { rules: 'x'.repeat(2001) },
    { moderator: 'not a handle' },
    { moderator: 'nobody' },
    { note: 'x'.repeat(501) },
  ]) {
    assert.equal(await status(() => controller.createCommunity(as(sam), { ...body, ...bad })), 400, JSON.stringify(bad))
  }
  assert.equal((await db.select().from(communities)).length, 0)

  // An @ or capitals are the web app's to tidy; the API takes the handle as stored.
  assert.equal(await status(() => controller.createCommunity(as(sam), { ...body, moderator: '@Ada' })), 400)
  assert.equal(await status(() => controller.createCommunity(as(sam), { ...body, moderator: 'ada' })), 200)
})

test('a post or an account can be reported for false election information; a reason the API does not know is a 400', async () => {
  await giveBirthDates([sam, ada])
  const post = await new PostsService(db).create(sam, 'INEC has moved polling day to Sunday')
  assert.equal(await status(() => controller.report(as(ada), { postId: post.id, reason: 'false_election_info' })), 200)
  assert.equal(await status(() => controller.report(as(sam), { handle: 'ada', reason: 'false_election_info', details: 'says INEC moved the vote' })), 200)
  assert.equal(await status(() => controller.report(as(ada), { postId: post.id, reason: 'fake_news' })), 400)
  const filed = await db.select({ reason: reports.reason }).from(reports)
  assert.deepEqual(filed.map((r) => r.reason), ['false_election_info', 'false_election_info'])
})

test('featuring communities: site moderators only; a bad list is a 400 that changes nothing', async () => {
  await db.insert(communities).values([
    { slug: 'naija-today', name: 'Naija Today', description: '' },
    { slug: 'lagos', name: 'Lagos', description: '' },
  ])
  assert.equal(await status(() => controller.setFeaturedCommunities(as(ada), { slugs: ['naija-today'] })), 403)
  for (const bad of [{}, { slugs: 'naija-today' }, { slugs: ['Naija Today'] }, { slugs: ['a', 'b', 'c', 'd', 'e', 'f'] }, { slugs: ['nowhere'] }]) {
    assert.equal(await status(() => controller.setFeaturedCommunities(as(sam), bad)), 400, JSON.stringify(bad))
  }
  assert.ok((await db.select().from(communities)).every((c) => c.featuredRank === null))

  assert.equal(await status(() => controller.setFeaturedCommunities(as(sam), { slugs: ['naija-today', 'lagos'] })), 200)
  assert.deepEqual([(await stored('naija-today'))?.featuredRank, (await stored('lagos'))?.featuredRank], [1, 2])
})
