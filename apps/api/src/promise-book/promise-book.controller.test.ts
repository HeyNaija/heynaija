import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, beforeEach, test } from 'node:test'
import { members } from '@heynaija/db'
import { HttpException } from '@nestjs/common'
import type { AuthedRequest } from '../auth/session.guard.js'
import type { AppEnv } from '../env.js'
import { FeatureFlags } from '../flags/feature-flags.js'
import type { LinksService } from '../links/links.service.js'
import { ModerationService } from '../moderation/moderation.service.js'
import { PostsService } from '../posts/posts.service.js'
import { db, migrate, pool, reset } from '../test-db.js'
import { PromiseBookController } from './promise-book.controller.js'
import { ensurePromiseBook } from './promise-book-setup.js'
import { PromiseBookService } from './promise-book.service.js'

const sam = randomUUID() // site moderator
const ada = randomUUID() // ordinary member

const moderation = new ModerationService(db)
const previews: string[] = []
const links = { request: async (url: string) => void previews.push(url) } as unknown as LinksService
const controllerIn = (env: AppEnv) => {
  const flags = new FeatureFlags(db, env)
  return new PromiseBookController(new PromiseBookService(db, new PostsService(db), moderation, flags, env), links, flags)
}
const controller = controllerIn('development')
const as = (id: string) => ({ member: { id } }) as AuthedRequest

before(migrate)
beforeEach(async () => {
  await reset()
  previews.length = 0
  await db.insert(members).values([
    { id: sam, handle: 'sam' },
    { id: ada, handle: 'ada' },
  ])
  await moderation.setSiteModerator('sam', true)
  await ensurePromiseBook(db)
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

test('a site moderator posts an entry and an update; the first link gets a card', async () => {
  const { id } = await controller.newEntry(as(sam), { text: '  Promise: power\nhttps://www.vanguardngr.com/2010/03/x/  ' })
  assert.deepEqual(previews, ['https://www.vanguardngr.com/2010/03/x/'])
  const { id: update } = await controller.addUpdate(as(sam), id, { text: 'An update' })
  assert.ok(update)
  const desk = await controller.desk(as(sam))
  assert.equal(desk.entries[0]!.firstLine, 'Promise: power')
  assert.equal(desk.entries[0]!.updates, 1)
})

test('refusals: not a moderator 403, closed 404, empty or too long 400, no such entry 400 or 404', async () => {
  assert.equal(await status(() => controller.desk(as(ada))), 403)
  assert.equal(await status(() => controller.newEntry(as(ada), { text: 'Promise' })), 403)
  assert.equal(await status(() => controller.replies(as(ada), { open: false })), 403)
  assert.equal(await status(() => controllerIn('production').desk(as(sam))), 404)
  assert.equal(await status(() => controllerIn('production').newEntry(as(sam), { text: 'Promise' })), 404)
  assert.equal(await status(() => controller.newEntry(as(sam), { text: '   ' })), 400)
  assert.equal(await status(() => controller.newEntry(as(sam), { text: 'a'.repeat(1001) })), 400)
  assert.equal(await status(() => controller.newEntry(as(sam), { text: 'é'.repeat(1000) })), 200)
  assert.equal(await status(() => controller.addUpdate(as(sam), 'not-a-uuid', { text: 'An update' })), 404)
  assert.equal(await status(() => controller.addUpdate(as(sam), randomUUID(), { text: 'An update' })), 400)
  assert.equal(await status(() => controller.replies(as(sam), { open: 'yes' })), 400)
})

test('the public line: open with drafts in development, closed with nothing in production', async () => {
  const { id } = await controller.newEntry(as(sam), { text: 'Promise: one' })
  const open = await controller.about()
  assert.equal(open.open, true)
  assert.equal(open.drafts, true)
  assert.deepEqual(open.entries.map((e) => e.id), [id])
  // What a visitor is told carries nothing for moderators only.
  assert.deepEqual(Object.keys(open.entries[0]!).sort(), ['id', 'lastUpdateAt', 'postedAt', 'updates'])
  assert.deepEqual(await controllerIn('production').about(), { open: false, drafts: false, entries: [] })
})

test('closing and opening replies says how many posts changed', async () => {
  await controller.newEntry(as(sam), { text: 'Promise: one' })
  assert.deepEqual(await controller.replies(as(sam), { open: false }), { changed: 1 })
  assert.deepEqual(await controller.replies(as(sam), { open: true }), { changed: 1 })
})
