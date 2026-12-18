import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, beforeEach, test } from 'node:test'
import { blocks, communities, communityMemberships, gistMembers, gistReminders, gists, members, notifications } from '@heynaija/db'
import { eq } from 'drizzle-orm'
import { MemoryRateLimiter } from '../rate-limit.js'
import { NotificationsService } from '../notifications/notifications.service.js'
import { db, giveBirthDates, migrate, pool, reset } from '../test-db.js'
import { FakeRoomService } from './fake-room-service.js'
import type { GistsGate } from './gists-enabled.guard.js'
import { GistError, GistsService, type GistsConfig, SCHEDULE } from './gists.service.js'

// Scheduled Gists (docs/adr/0017): Later on Start a Gist, Remind me, Start now,
// Change time, Cancel Gist, the Coming up list and the job that ends a no-show.

const people = ['ada', 'bayo', 'chi', 'dayo', 'outsider'] as const
type P = (typeof people)[number]
const id = Object.fromEntries(people.map((p) => [p, randomUUID()])) as Record<P, string>
const as = (p: P) => ({ id: id[p], handle: p })

const config: GistsConfig = { maxCohosts: 2, maxSpeakers: 2, listenerCap: 5, livekitUrl: 'wss://livekit.test' }
// The gists flag: on for everyone but the outsider.
const gate: Pick<GistsGate, 'access'> = { access: async () => ({ member: (memberId) => memberId !== id.outsider, anyone: true }) }

let rooms: FakeRoomService
let service: GistsService
// The gistScheduling flag, per member.
let scheduling: (memberId: string | null | undefined) => boolean

const now = new Date('2027-01-08T17:00:00.000Z')
const minutes = (n: number) => new Date(now.getTime() + n * 60_000)

const codeOf = async (promise: Promise<unknown>): Promise<string> => {
  try {
    await promise
  } catch (err: unknown) {
    assert.ok(err instanceof GistError, String(err))
    return err.code
  }
  return 'ok'
}

const schedule = (p: P, at: Date, more: { communityId?: string } = {}) =>
  service.create(as(p), { title: `${p}'s Gist`, scheduledFor: at, ...more }, now)

const remindersOf = async (gistId: string) =>
  (await db.select().from(notifications).where(eq(notifications.gistId, gistId))).map((n) => ({
    to: people.find((p) => id[p] === n.recipientId),
    kind: n.kind,
    detail: n.detail,
    emailed: n.emailSettledAt === null,
  }))

before(migrate)
beforeEach(async () => {
  await reset()
  await db.insert(members).values(people.map((p) => ({ id: id[p], handle: p })))
  await giveBirthDates(people.map((p) => id[p]))
  rooms = new FakeRoomService()
  scheduling = () => true
  service = new GistsService(db, rooms, config, new MemoryRateLimiter(), gate, { isEnabled: async (_key, memberId) => scheduling(memberId) })
})
after(() => pool.end())

test('a scheduled Gist has no room, shows its time, and cannot be joined until it starts', async () => {
  const gist = await schedule('ada', minutes(60))
  assert.equal(gist.status, 'scheduled')
  assert.equal(gist.scheduledFor, minutes(60).toISOString())
  assert.equal(gist.startedAt, null)
  assert.equal(gist.reminderCount, 0, 'the host sees how many asked to be reminded')
  assert.equal(rooms.rooms.size, 0)

  const seen = await service.get(as('bayo'), gist.id)
  assert.equal(seen.status, 'scheduled')
  assert.equal(seen.reminderCount, null, 'only the host and co-hosts are told the count')
  assert.equal(seen.viewer.reminded, false)

  try {
    await service.join(as('bayo'), gist.id)
    assert.fail('joined a Gist that has not started')
  } catch (err) {
    assert.ok(err instanceof GistError)
    assert.equal(err.code, 'not_started')
    assert.equal(err.details?.startsAt, minutes(60).toISOString())
  }
})

test('scheduling keeps to its limits: 10 minutes to 30 days ahead, 3 waiting per host, and the flag', async () => {
  assert.equal(await codeOf(schedule('ada', minutes(5))), 'invalid')
  assert.equal(await codeOf(schedule('ada', new Date(now.getTime() + SCHEDULE.maxAheadMs + 60_000))), 'invalid')
  assert.equal(await codeOf(schedule('ada', minutes(10))), 'ok')
  assert.equal(await codeOf(schedule('ada', minutes(120))), 'ok')
  assert.equal(await codeOf(schedule('ada', new Date(now.getTime() + SCHEDULE.maxAheadMs))), 'ok')
  assert.equal(await codeOf(schedule('ada', minutes(240))), 'too_many_scheduled')
  // Two at once cannot slip past the limit together.
  const both = await Promise.all([schedule('bayo', minutes(30)), schedule('bayo', minutes(40)), schedule('bayo', minutes(50)), schedule('bayo', minutes(60))].map(codeOf))
  assert.deepEqual([...both].sort(), ['ok', 'ok', 'ok', 'too_many_scheduled'])

  scheduling = (memberId) => memberId !== id.chi
  assert.equal(await codeOf(schedule('chi', minutes(60))), 'invalid')
  assert.equal(await codeOf(service.create(as('chi'), { title: 'Now' }, now)), 'ok', 'going live at once needs no scheduling flag')
  // Someone who may not use Gists learns nothing, and someone under 18 may only listen.
  assert.equal(await codeOf(schedule('outsider', minutes(60))), 'not_found')
})

test('Remind me: on and off, only before it starts, never for the host', async () => {
  const gist = await schedule('ada', minutes(60))
  await service.setReminder(as('bayo'), gist.id, true)
  await service.setReminder(as('bayo'), gist.id, true)
  assert.equal((await service.get(as('bayo'), gist.id)).viewer.reminded, true)
  assert.equal((await service.get(as('ada'), gist.id)).reminderCount, 1)
  await service.setReminder(as('bayo'), gist.id, false)
  assert.equal((await service.get(as('bayo'), gist.id)).viewer.reminded, false)

  assert.equal(await codeOf(service.setReminder(as('ada'), gist.id, true)), 'invalid')
  assert.equal(await codeOf(service.setReminder(as('outsider'), gist.id, true)), 'not_found')

  await service.start(as('ada'), gist.id, minutes(55))
  assert.equal(await codeOf(service.setReminder(as('chi'), gist.id, true)), 'invalid')
  assert.equal(await codeOf(service.setReminder(as('chi'), gist.id, false)), 'ok', 'taking one away always works')
})

test('the host starts it from 15 minutes before; everyone waiting is told, by app and push only', async () => {
  const gist = await schedule('ada', minutes(60))
  await service.setReminder(as('bayo'), gist.id, true)
  await service.setReminder(as('chi'), gist.id, true)

  assert.equal(await codeOf(service.start(as('bayo'), gist.id, minutes(50))), 'forbidden')
  assert.equal(await codeOf(service.start(as('ada'), gist.id, minutes(44))), 'too_early')
  assert.deepEqual(await remindersOf(gist.id), [])

  const started = await service.start(as('ada'), gist.id, minutes(46))
  assert.equal(started.status, 'live')
  assert.equal(started.startedAt, minutes(46).toISOString())
  assert.ok(rooms.rooms.has(gist.id), 'its room is made')
  const told = (await remindersOf(gist.id)).sort((a, b) => String(a.to).localeCompare(String(b.to)))
  assert.deepEqual(told, [
    { to: 'bayo', kind: 'gist_reminder', detail: 'started', emailed: false },
    { to: 'chi', kind: 'gist_reminder', detail: 'started', emailed: false },
  ])

  // Starting again does nothing more, and anyone may now join.
  await service.start(as('ada'), gist.id, minutes(47))
  assert.equal((await remindersOf(gist.id)).length, 2)
  assert.equal((await service.join(as('bayo'), gist.id)).role, 'listener')
})

test('a host already live elsewhere cannot start another, and a failed room leaves it scheduled with nobody told', async () => {
  const gist = await schedule('ada', minutes(30))
  await service.setReminder(as('bayo'), gist.id, true)
  const live = await service.create(as('ada'), { title: 'Now' }, now)
  assert.equal(await codeOf(service.start(as('ada'), gist.id, minutes(20))), 'already_hosting')
  await service.end(as('ada'), live.id)

  rooms.failNext = 'createRoom'
  assert.equal(await codeOf(service.start(as('ada'), gist.id, minutes(20))), 'livekit_unavailable')
  assert.equal((await service.get(as('ada'), gist.id)).status, 'scheduled')
  assert.deepEqual(await remindersOf(gist.id), [])
  assert.equal((await service.start(as('ada'), gist.id, minutes(21))).status, 'live')
})

test('moving the time and cancelling tell everyone waiting; a cancelled Gist takes no more reminders', async () => {
  const gist = await schedule('ada', minutes(60))
  await service.setReminder(as('bayo'), gist.id, true)

  assert.equal(await codeOf(service.reschedule(as('bayo'), gist.id, minutes(90), now)), 'forbidden')
  assert.equal(await codeOf(service.reschedule(as('ada'), gist.id, minutes(5), now)), 'invalid')
  const moved = await service.reschedule(as('ada'), gist.id, minutes(90), now)
  assert.equal(moved.scheduledFor, minutes(90).toISOString())
  // The same time again moves nothing and tells nobody.
  await service.reschedule(as('ada'), gist.id, minutes(90), now)
  await service.reschedule(as('ada'), gist.id, minutes(120), now)
  assert.deepEqual((await remindersOf(gist.id)).map((n) => n.detail), ['moved', 'moved'])

  await service.cancel(as('ada'), gist.id, now)
  await service.cancel(as('ada'), gist.id, now)
  assert.equal((await service.get(as('bayo'), gist.id)).status, 'ended')
  assert.deepEqual((await remindersOf(gist.id)).map((n) => n.detail).sort(), ['cancelled', 'moved', 'moved'])
  assert.equal(await codeOf(service.setReminder(as('chi'), gist.id, true)), 'gist_ended')
  assert.equal(await codeOf(service.start(as('ada'), gist.id, minutes(110))), 'gist_ended')

  // A live Gist is ended, not cancelled.
  const live = await service.create(as('bayo'), { title: 'Now' }, now)
  assert.equal(await codeOf(service.cancel(as('bayo'), live.id, now)), 'invalid')
})

test('a Gist its host never started ends an hour after its time, and those waiting are told', async () => {
  const gist = await schedule('ada', minutes(30))
  const later = await schedule('ada', minutes(200))
  await service.setReminder(as('bayo'), gist.id, true)

  await service.endMissed(minutes(89))
  assert.equal((await service.get(as('ada'), gist.id)).status, 'scheduled', 'the host may still start it until then')
  await service.endMissed(minutes(91))
  assert.equal((await service.get(as('ada'), gist.id)).status, 'ended')
  assert.equal((await service.get(as('ada'), later.id)).status, 'scheduled')
  assert.deepEqual(await remindersOf(gist.id), [{ to: 'bayo', kind: 'gist_reminder', detail: 'missed', emailed: false }])

  // The reconcile runs it once a minute.
  await service.reconcile(minutes(300))
  assert.equal((await service.get(as('ada'), later.id)).status, 'ended')
})

test('a moderator ending a reported scheduled Gist calls it off: no room to delete, those waiting told', async () => {
  const gist = await schedule('ada', minutes(30))
  await service.setReminder(as('bayo'), gist.id, true)
  await service.endNow(gist.id)
  assert.equal((await service.get(as('ada'), gist.id)).status, 'ended')
  assert.deepEqual(rooms.deleted, [])
  assert.deepEqual((await remindersOf(gist.id)).map((n) => n.detail), ['cancelled'])
})

test('erasing a host ends their scheduled Gists quietly', async () => {
  const gist = await schedule('ada', minutes(30))
  await service.setReminder(as('bayo'), gist.id, true)
  await service.endHostedBy(id.ada)
  assert.equal((await db.select().from(gists).where(eq(gists.id, gist.id)))[0]?.status, 'ended')
  assert.deepEqual(await remindersOf(gist.id), [])
})

test('Coming up: soonest first, within a week, only what the member may open, with their own reminder', async () => {
  const [club] = await db.insert(communities).values({ slug: 'club', name: 'Club', description: '' }).returning()
  await db.insert(communityMemberships).values({ communityId: club!.id, memberId: id.ada })

  const late = await schedule('ada', minutes(300))
  const soon = await schedule('bayo', minutes(20))
  await schedule('chi', new Date(now.getTime() + 8 * 24 * 3600_000))
  const inClub = await schedule('ada', minutes(100), { communityId: club!.id })
  const live = await service.create(as('dayo'), { title: 'Now' }, now)
  await service.setReminder(as('chi'), late.id, true)

  const forChi = await service.upcoming(as('chi'), now)
  assert.deepEqual(forChi.map((g) => g.id), [soon.id, late.id], 'not next week, not a community chi is not in, not live')
  assert.deepEqual(forChi.map((g) => g.reminded), [false, true])
  assert.equal(forChi[0]!.scheduledFor, minutes(20).toISOString())
  assert.equal(forChi[0]!.host.handle, 'bayo')

  assert.deepEqual((await service.upcoming(as('ada'), now)).map((g) => g.id), [soon.id, inClub.id, late.id])
  assert.equal(await codeOf(service.upcoming(as('outsider'), now)), 'not_found')

  // A block with the host takes it off the list, as it does from Live now.
  await db.insert(blocks).values({ blockerId: id.chi, blockedId: id.bayo })
  assert.deepEqual((await service.upcoming(as('chi'), now)).map((g) => g.id), [late.id])
  // Once it starts it is on Live now, not here; and a no-show stays an hour.
  await service.start(as('bayo'), soon.id, minutes(10))
  assert.deepEqual((await service.upcoming(as('ada'), minutes(10))).map((g) => g.id), [inClub.id, late.id])
  assert.deepEqual((await service.upcoming(as('ada'), minutes(155))).map((g) => g.id), [inClub.id, late.id])
  assert.deepEqual((await service.upcoming(as('ada'), minutes(161))).map((g) => g.id), [late.id])
  assert.ok(live)
})

test('a reminder shows in Notifications with its Gist, and not to someone who can no longer open it', async () => {
  const gist = await schedule('ada', minutes(30))
  await service.setReminder(as('bayo'), gist.id, true)
  await service.setReminder(as('chi'), gist.id, true)
  await service.start(as('ada'), gist.id, minutes(20))

  const notes = new NotificationsService(db, gate)
  const [mine] = (await notes.list(id.bayo, 10)).notifications
  assert.equal(mine?.kind, 'gist_reminder')
  assert.equal(mine?.detail, 'started')
  assert.equal(mine?.actor?.handle, 'ada')
  assert.deepEqual(mine?.gist, { id: gist.id, title: "ada's Gist", status: 'live', scheduledFor: minutes(30).toISOString() })

  // A block with the host: not shown.
  await db.insert(blocks).values({ blockerId: id.ada, blockedId: id.chi })
  assert.equal((await notes.list(id.chi, 10)).notifications.length, 0)
  assert.equal(await notes.unreadCount(id.chi), 0)
  assert.equal(await notes.unreadCount(id.bayo), 1)

  // Deleting the Gist, as erasing its host does, takes its reminders and notifications with it.
  await db.delete(gistMembers).where(eq(gistMembers.gistId, gist.id))
  await db.delete(gists).where(eq(gists.id, gist.id))
  assert.equal((await db.select().from(gistReminders)).length, 0)
  assert.equal((await db.select().from(notifications).where(eq(notifications.kind, 'gist_reminder'))).length, 0)
})
