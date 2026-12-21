import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, beforeEach, test } from 'node:test'
import { memberOrgs, members, moderationActions, notifications, orgChanges, orgNames, orgs, orgSites, reports } from '@heynaija/db'
import { and, eq } from 'drizzle-orm'
import { CirclesService } from '../circles/circles.service.js'
import { ModerationService } from '../moderation/moderation.service.js'
import { PostsService } from '../posts/posts.service.js'
import { db, giveBirthDates, migrate, pool, reset } from '../test-db.js'
import { type ChangeView, SchoolChangesService } from './school-changes.js'
import { type EntryInput, type NewSchool, SchoolRefusedError, SchoolsService } from './schools.service.js'

// Find your set, step 3 (docs/adr/0052): members correct the list of schools,
// merge schools added twice, and undo; site moderators lock and undo at once.

const schools = new SchoolsService(db)
const changes = new SchoolChangesService(db)
const moderation = new ModerationService(db)
const names = ['ada', 'bayo', 'chi', 'dami', 'efe', 'femi', 'mod', 'kid'] as const
const id = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<(typeof names)[number], string>
const DAY = 24 * 60 * 60 * 1000

before(migrate)
beforeEach(async () => {
  await reset()
  await db.insert(members).values(names.map((handle) => ({ id: id[handle], handle, role: handle === 'mod' ? ('moderator' as const) : ('member' as const) })))
  await giveBirthDates(names.filter((n) => n !== 'kid').map((n) => id[n]))
  await giveBirthDates([id.kid], 16)
})
after(() => pool.end())

const sda = (over: Partial<NewSchool> = {}): NewSchool => ({
  kind: 'secondary_school',
  name: 'Seventh-day Adventist Secondary School',
  otherNames: [],
  place: { country: 'NG', state: 'osun', lga: 'ife-central', town: 'Eleyi', landmark: null },
  operating: 'open',
  closedYear: null,
  entry: { startYear: 2003, endYear: 2009, leftEarly: false, findable: 'years', onProfile: false },
  confirmNew: false,
  ...over,
})

const join = (who: string, slug: string, over: Partial<EntryInput> = {}) =>
  schools.setEntry(who, slug, { startYear: 2003, endYear: 2009, leftEarly: false, siteId: null, findable: 'years', onProfile: false, ...over }, async () => {})

async function refusal(promise: Promise<unknown>): Promise<string> {
  try {
    await promise
  } catch (err) {
    if (err instanceof SchoolRefusedError) return err.code
    throw err
  }
  assert.fail('expected a refusal')
}

/** The school's names that are not short forms, as its page lists them. */
const namesOf = async (viewer: string, slug: string) => (await schools.school(viewer, slug)).names.map((n) => n.name)

/** The id of the school's first name. */
const firstNameId = async (slug: string) => {
  const [row] = await db
    .select({ id: orgNames.id })
    .from(orgNames)
    .innerJoin(orgs, eq(orgs.id, orgNames.orgId))
    .where(and(eq(orgs.slug, slug), eq(orgNames.shortForm, false)))
    .orderBy(orgNames.createdAt)
  return row!.id
}

const rename = (who: string, slug: string, targetId: string, name: string, now?: Date) =>
  changes.propose(who, slug, { what: 'name', targetId, after: { name, shortForm: false, fromYear: null, toYear: null } }, now)

const closeIt = (who: string, slug: string, closedYear = 2011, now?: Date) =>
  changes.propose(who, slug, { what: 'details', after: { kind: 'secondary_school', openedYear: null, operating: 'closed', closedYear } }, now)

const statusOf = async (change: ChangeView) => (await db.select().from(orgChanges).where(eq(orgChanges.id, change.id)))[0]!

test('a member alone at a school changes it at once; once others are there, a change waits for one of them', async () => {
  const { slug } = await schools.create(id.ada, sda())
  const added = await changes.propose(id.ada, slug, {
    what: 'name',
    targetId: null,
    after: { name: 'Adventist Grammar School', shortForm: false, fromYear: 1970, toYear: 1985 },
  })
  assert.equal(added.status, 'live')
  assert.deepEqual((await namesOf(id.ada, slug)).sort(), ['Adventist Grammar School', 'Seventh-day Adventist Secondary School'])

  await join(id.bayo, slug)
  const waiting = await rename(id.ada, slug, await firstNameId(slug), 'Seventh-day Adventist High School')
  assert.equal(waiting.status, 'waiting')
  assert.equal(waiting.yes, 1)
  assert.equal(waiting.no, 0)
  assert.ok(waiting.livesAt && waiting.lapsesAt)
  assert.equal(waiting.canAnswer, false, 'the member who suggested it has said yes already')
  assert.equal(await refusal(changes.answer(id.ada, waiting.id, true)), 'yours')
  // Bayo sees it as a question, and his yes makes it live.
  assert.deepEqual((await changes.questions(id.bayo)).map((c) => c.id), [waiting.id])
  assert.deepEqual(await changes.questions(id.ada), [])
  const decided = await changes.answer(id.bayo, waiting.id, true)
  assert.equal(decided.status, 'live')
  assert.ok((await namesOf(id.ada, slug)).includes('Seventh-day Adventist High School'))
  assert.deepEqual(await changes.questions(id.bayo), [])
})

test('a "no" holds a change until the yeses are more; with no answer at all it goes live after 3 days', async () => {
  const { slug } = await schools.create(id.ada, sda())
  for (const who of [id.bayo, id.chi, id.dami]) await join(who, slug)
  const start = new Date()
  const change = await closeIt(id.ada, slug, 2011, start)
  assert.equal((await changes.answer(id.bayo, change.id, false)).status, 'waiting')
  // Three days pass: someone said no, so time does not decide it.
  assert.deepEqual(await changes.settleDue(new Date(start.getTime() + 4 * DAY)), { live: 0, lapsed: 0 })
  const live = await changes.answer(id.chi, change.id, true)
  assert.equal(live.status, 'live')
  const page = await schools.school(id.ada, slug)
  assert.equal(page.operating, 'closed')
  assert.equal(page.closedYear, 2011)

  // Nobody answers: still waiting after 2 days, live after 3.
  const quiet = await changes.propose(id.ada, slug, { what: 'details', after: { kind: 'secondary_school', openedYear: 1962, operating: 'closed', closedYear: 2011 } }, start)
  assert.equal(quiet.status, 'waiting')
  await changes.settleDue(new Date(start.getTime() + 2 * DAY))
  assert.equal((await statusOf(quiet)).status, 'waiting')
  assert.deepEqual(await changes.settleDue(new Date(start.getTime() + 3 * DAY + 60_000)), { live: 1, lapsed: 0 })
  assert.equal((await schools.school(id.ada, slug)).openedYear, 1962)
})

test('a change still waiting after 14 days lapses: refused when the noes were as many, expired otherwise', async () => {
  const { slug } = await schools.create(id.ada, sda())
  await join(id.bayo, slug)
  const start = new Date()
  const refused = await closeIt(id.ada, slug, 2011, start)
  await changes.answer(id.bayo, refused.id, false)
  await changes.settleDue(new Date(start.getTime() + 15 * DAY))
  const row = await statusOf(refused)
  assert.equal(row.status, 'lapsed')
  assert.equal(row.lapseReason, 'refused')
  assert.equal((await schools.school(id.ada, slug)).operating, 'open')
})

test('a merge one side agreed to, with a "no" there, and too few answers on the other, expires after 14 days', async () => {
  const start = new Date()
  const { stays, goes } = await twoSchools()
  const merge = await changes.proposeMerge(id.efe, goes, stays, start)
  for (const [who, yes] of [[id.ada, true], [id.chi, true], [id.bayo, false]] as const) await changes.answer(who, merge.id, yes)
  await changes.settleDue(new Date(start.getTime() + 8 * DAY))
  assert.equal((await statusOf(merge)).status, 'waiting')
  await changes.settleDue(new Date(start.getTime() + 15 * DAY))
  const expired = await statusOf(merge)
  assert.equal(expired.status, 'lapsed')
  assert.equal(expired.lapseReason, 'expired')
  assert.equal((await schools.school(id.ada, goes)).mergedInto, null)
})

test('one change at a time waits for each name, place and the details; one made stale meanwhile lapses', async () => {
  const { slug } = await schools.create(id.ada, sda())
  await join(id.bayo, slug)
  const nameId = await firstNameId(slug)
  await rename(id.ada, slug, nameId, 'SDA High School Eleyi')
  assert.equal(await refusal(rename(id.bayo, slug, nameId, 'Adventist College')), 'waiting')
  // The details are a different thing, so a change to them can wait at the same time.
  const details = await closeIt(id.bayo, slug)
  assert.equal(details.status, 'waiting')
  // The details change in the meantime (as an old release or a moderator might): the change no longer fits.
  await db.update(orgs).set({ openedYear: 1950 }).where(eq(orgs.slug, slug))
  const stale = await changes.answer(id.ada, details.id, true)
  assert.equal(stale.status, 'lapsed')
  assert.equal(stale.lapseReason, 'outdated')
})

test('what a change may not do', async () => {
  const { slug } = await schools.create(id.ada, sda({ otherNames: ['SDA Eleyi'] }))
  const nameId = await firstNameId(slug)
  const [site] = await db.select({ id: orgSites.id }).from(orgSites).innerJoin(orgs, eq(orgs.id, orgSites.orgId)).where(eq(orgs.slug, slug))
  // A school keeps a name that is not a short form, and a place.
  assert.equal(await refusal(changes.propose(id.ada, slug, { what: 'name', targetId: nameId, after: null })), 'last_name')
  assert.equal(
    await refusal(changes.propose(id.ada, slug, { what: 'name', targetId: nameId, after: { name: 'SDA', shortForm: true, fromYear: null, toYear: null } })),
    'last_name',
  )
  assert.equal(await refusal(changes.propose(id.ada, slug, { what: 'site', targetId: site!.id, after: null })), 'last_site')
  // A place a member chose cannot be removed, even once there is another.
  await changes.propose(id.ada, slug, {
    what: 'site',
    targetId: null,
    after: { country: 'NG', state: 'osun', lga: 'ife-central', town: 'New site', landmark: null, fromYear: 2004, toYear: null },
  })
  await join(id.bayo, slug, { siteId: site!.id })
  assert.equal(await refusal(changes.propose(id.ada, slug, { what: 'site', targetId: site!.id, after: null })), 'site_in_use')
  // A name it has already, a blocked word, nothing changed, years out of order.
  assert.equal(
    await refusal(changes.propose(id.ada, slug, { what: 'name', targetId: null, after: { name: 'sda eleyi', shortForm: true, fromYear: null, toYear: null } })),
    'same_name',
  )
  assert.equal(await refusal(rename(id.ada, slug, nameId, 'Werey Secondary School')), 'name')
  assert.equal(await refusal(rename(id.ada, slug, nameId, 'Seventh-day Adventist Secondary School')), 'no_change')
  assert.equal(
    await refusal(changes.propose(id.ada, slug, { what: 'name', targetId: null, after: { name: 'Adventist Grammar', shortForm: false, fromYear: 1990, toYear: 1980 } })),
    'years',
  )
  // Only members of the school, and only adults.
  assert.equal(await refusal(rename(id.chi, slug, nameId, 'Adventist College')), 'not_yours')
  assert.equal(await refusal(rename(id.kid, slug, nameId, 'Adventist College')), 'adults_only')
})

test('a short form can have two letters, like UI; a full name needs three', async () => {
  const { slug } = await schools.create(
    id.ada,
    sda({ kind: 'university', name: 'University of Ibadan', otherNames: ['UI'], place: { country: 'NG', state: 'oyo', lga: null, town: 'Ibadan', landmark: null } }),
  )
  assert.deepEqual((await schools.school(id.ada, slug)).shortForms.map((n) => n.name), ['UI'])
  const nameId = await firstNameId(slug)
  assert.equal(await refusal(rename(id.ada, slug, nameId, 'UI')), 'name')
  const added = await changes.propose(id.ada, slug, { what: 'name', targetId: null, after: { name: 'U.I.', shortForm: true, fromYear: null, toYear: null } })
  assert.equal(added.status, 'live')
  assert.equal(
    await refusal(changes.propose(id.ada, slug, { what: 'name', targetId: null, after: { name: 'U', shortForm: true, fromYear: null, toYear: null } })),
    'name',
  )
})

test('a blocked word is refused when a school is added, too', async () => {
  assert.equal(await refusal(schools.create(id.ada, sda({ name: 'Mumu Secondary School' }))), 'name')
  // A whole word only: a town that contains one is fine.
  const { slug } = await schools.create(id.ada, sda({ name: 'Ewu Grammar School', place: { country: 'NG', state: 'edo', lga: null, town: 'Ewu', landmark: null } }))
  assert.ok(slug)
  // A real place is never blocked, whatever else the word means: Olodo is a part of Ibadan.
  const olodo = await schools.create(id.ada, sda({ name: 'Muritadha College of Education, Olodo', place: { country: 'NG', state: 'oyo', lga: null, town: 'Olodo, Ibadan', landmark: null } }))
  assert.ok(olodo.slug)
})

test('undo puts back what a change replaced, and only the latest change can be undone', async () => {
  const { slug } = await schools.create(id.ada, sda())
  const nameId = await firstNameId(slug)
  const first = await rename(id.ada, slug, nameId, 'SDA High School', new Date(Date.now() - 2000))
  const second = await rename(id.ada, slug, nameId, 'Adventist College', new Date(Date.now() - 1000))
  assert.equal(first.status, 'live')
  assert.equal(second.status, 'live')
  const history = await changes.history(id.ada, slug)
  assert.deepEqual(history.changes.map((c) => [c.id, c.canUndo]), [[second.id, true], [first.id, false]])
  assert.equal(await refusal(changes.proposeUndo(id.ada, first.id)), 'outdated')
  const undo = await changes.proposeUndo(id.ada, second.id)
  assert.equal(undo.status, 'live')
  assert.equal(undo.undoes, second.id)
  assert.deepEqual(await namesOf(id.ada, slug), ['SDA High School'])
  assert.equal((await statusOf(second)).status, 'undone')
  // Undoing the undo is a change like any other.
  assert.equal((await changes.proposeUndo(id.ada, undo.id)).status, 'live')
  assert.deepEqual(await namesOf(id.ada, slug), ['Adventist College'])

  // Undoing an added name takes it away; undoing that brings it back with the same id.
  const added = await changes.propose(id.ada, slug, { what: 'name', targetId: null, after: { name: 'Eleyi Grammar', shortForm: true, fromYear: null, toYear: null } })
  const taken = await changes.proposeUndo(id.ada, added.id)
  assert.equal(taken.status, 'live')
  assert.equal((await schools.school(id.ada, slug)).shortForms.length, 0)
  await changes.proposeUndo(id.ada, taken.id)
  assert.deepEqual((await schools.school(id.ada, slug)).shortForms.map((n) => n.name), ['Eleyi Grammar'])
})

test('the member who suggested a change can withdraw it while it waits', async () => {
  const { slug } = await schools.create(id.ada, sda())
  await join(id.bayo, slug)
  const change = await closeIt(id.ada, slug)
  assert.equal(change.canWithdraw, true)
  assert.equal(await refusal(changes.withdraw(id.bayo, change.id)), 'not_yours')
  assert.equal((await changes.withdraw(id.ada, change.id)).status, 'withdrawn')
  assert.equal(await refusal(changes.answer(id.bayo, change.id, true)), 'decided')
})

test('history names nobody, except to site moderators', async () => {
  const { slug } = await schools.create(id.ada, sda())
  await join(id.bayo, slug)
  const change = await closeIt(id.ada, slug)
  await changes.answer(id.bayo, change.id, false)
  const seen = (await changes.history(id.bayo, slug)).changes[0]!
  assert.equal(seen.proposedBy, null)
  assert.equal(seen.yours, false)
  assert.equal(seen.yourAnswer, false)
  assert.deepEqual([seen.yes, seen.no], [1, 1])
  const mine = (await changes.history(id.ada, slug)).changes[0]!
  assert.equal(mine.yours, true)
  // Chi has not added the school: he can read its history but not answer.
  const outsider = await changes.history(id.chi, slug)
  assert.equal(outsider.member, false)
  assert.equal(outsider.changes[0]!.canAnswer, false)
  assert.equal(await refusal(changes.answer(id.chi, change.id, true)), 'not_yours')
  const moderated = await changes.history(id.mod, slug)
  assert.equal(moderated.moderator, true)
  assert.equal(moderated.changes[0]!.proposedBy, 'ada')
})

test('a site moderator locks a school, which stops changes and lapses what waits, and undoes at once', async () => {
  const { slug } = await schools.create(id.ada, sda())
  const nameId = await firstNameId(slug)
  const made = await rename(id.ada, slug, nameId, 'Adventist Academy Eleyi')
  assert.equal(made.status, 'live')
  await join(id.bayo, slug)
  const waiting = await closeIt(id.ada, slug)

  assert.equal(await refusal(changes.lock(id.ada, slug, '')), 'not_moderator')
  await changes.lock(id.mod, slug, 'Edit war')
  assert.equal((await statusOf(waiting)).lapseReason, 'locked')
  assert.equal((await schools.school(id.ada, slug)).locked, true)
  assert.equal(await refusal(closeIt(id.bayo, slug)), 'locked')
  assert.equal(await refusal(changes.proposeUndo(id.bayo, made.id)), 'locked')
  // Members can still add it to their list.
  await join(id.chi, slug)

  // Undo now works on a locked school, at once, and is logged.
  assert.equal(await refusal(changes.undoNow(id.ada, made.id, '')), 'not_moderator')
  const undone = await changes.undoNow(id.mod, made.id, 'Vandalism')
  assert.equal(undone.status, 'live')
  assert.equal(undone.byModerator, true)
  assert.deepEqual(await namesOf(id.ada, slug), ['Seventh-day Adventist Secondary School'])
  await changes.unlock(id.mod, slug, '')
  assert.equal((await schools.school(id.ada, slug)).locked, false)
  const logged = await db.select({ action: moderationActions.action }).from(moderationActions)
  assert.deepEqual(logged.map((a) => a.action).sort(), ['lock_school', 'undo_school_change', 'unlock_school'])
  const log = await moderation.log(id.mod)
  assert.ok(log.every((entry) => entry.schoolSlug === slug && entry.schoolName === 'Seventh-day Adventist Secondary School'))
})

/** Ada, Bayo and Chi at the SDA school in Eleyi; Dami and Efe at the same school, added again as "SDA Sec Sch Ileyi". */
async function twoSchools() {
  const { slug: stays } = await schools.create(id.ada, sda())
  for (const who of [id.bayo, id.chi]) await join(who, stays)
  const { slug: goes } = await schools.create(
    id.dami,
    sda({
      name: 'SDA Sec Sch Ileyi',
      otherNames: ['Adventist School'],
      place: { country: 'NG', state: 'osun', lga: 'ife-central', town: 'Ileyi', landmark: 'by the market' },
      confirmNew: true,
    }),
  )
  await join(id.efe, goes)
  return { stays, goes }
}

test('a merge needs 2 yeses on each side; the school with more members stays, and gets the other’s names and places', async () => {
  const { stays, goes } = await twoSchools()
  const merge = await changes.proposeMerge(id.efe, goes, stays)
  assert.equal(merge.status, 'waiting')
  assert.equal(merge.merge!.from.slug, goes)
  assert.equal(merge.merge!.into.slug, stays)
  assert.deepEqual(merge.merge!.sides.map((s) => [s.slug, s.yes, s.needed]), [[goes, 1, 2], [stays, 0, 2]])
  // Members of both schools are asked.
  for (const who of [id.ada, id.dami]) assert.deepEqual((await changes.questions(who)).map((c) => c.id), [merge.id])
  assert.equal(await refusal(changes.proposeMerge(id.ada, stays, goes)), 'waiting')
  await changes.answer(id.dami, merge.id, true)
  assert.equal((await changes.answer(id.ada, merge.id, true)).status, 'waiting')
  assert.equal((await changes.answer(id.bayo, merge.id, true)).status, 'live')

  const page = await schools.school(id.ada, stays)
  const shortForms = page.shortForms.map((n) => n.name)
  assert.ok(shortForms.includes('SDA Sec Sch Ileyi'), 'a name with no years comes as a short form')
  assert.ok(shortForms.includes('Adventist School'))
  assert.deepEqual(page.places.map((p) => p.town).sort(), ['Eleyi', 'Ileyi'])
  assert.equal(page.name, 'Seventh-day Adventist Secondary School')
  // Dami and Efe moved over, marked with where they came from.
  const moved = await db.select().from(memberOrgs).where(eq(memberOrgs.mergedFrom, (await db.select().from(orgs).where(eq(orgs.slug, goes)))[0]!.id))
  assert.deepEqual(moved.map((m) => m.memberId).sort(), [id.dami, id.efe].sort())
  assert.deepEqual((await schools.school(id.dami, stays)).mine?.mergedFrom?.slug, goes)
  // The other school's address leads to the one it joined; search and adding it leave it out.
  assert.equal((await schools.school(id.ada, goes)).mergedInto, stays)
  assert.deepEqual((await schools.search(id.femi, { country: 'NG', state: 'osun' })).map((s) => s.slug), [stays])
  assert.equal(await refusal(join(id.femi, goes)), 'merged')
  assert.equal(await refusal(rename(id.dami, goes, await firstNameId(goes), 'Anything')), 'merged')
})

test('a member who had both keeps their entry at the school that stays', async () => {
  const { stays, goes } = await twoSchools()
  await join(id.ada, goes, { startYear: 2004, endYear: 2010 })
  const merge = await changes.proposeMerge(id.efe, goes, stays)
  // Ada answers for the first of her two schools; Bayo and Chi make two at the school that stays.
  for (const who of [id.dami, id.ada, id.bayo, id.chi]) await changes.answer(who, merge.id, true)
  assert.equal((await statusOf(merge)).status, 'live')
  const entries = await db.select().from(memberOrgs).where(eq(memberOrgs.memberId, id.ada))
  assert.equal(entries.length, 1)
  assert.equal(entries[0]!.endYear, 2009)
  assert.equal(entries[0]!.mergedFrom, null)
})

test('who is who moves with a member in a merge, and fills in what they had left empty at the school that stays', async () => {
  const { stays, goes } = await twoSchools()
  // Ada has both: who she was at the school that goes fills in her empty class at the one that stays.
  await join(id.ada, stays, { knownAs: 'Ada Nwosu' })
  await join(id.ada, goes, { startYear: 2004, endYear: 2010, knownAs: 'Adanna', classOrCourse: 'SS3B' })
  // Dami moves over with hers.
  await join(id.dami, goes, { knownAs: 'Dee' })
  const merge = await changes.proposeMerge(id.efe, goes, stays)
  for (const who of [id.dami, id.ada, id.bayo, id.chi]) await changes.answer(who, merge.id, true)
  assert.equal((await statusOf(merge)).status, 'live')
  const [ada] = await db.select().from(memberOrgs).where(eq(memberOrgs.memberId, id.ada))
  assert.deepEqual([ada!.knownAs, ada!.classOrCourse], ['Ada Nwosu', 'SS3B'])
  const [dami] = await db.select().from(memberOrgs).where(eq(memberOrgs.memberId, id.dami))
  assert.deepEqual([dami!.knownAs, dami!.classOrCourse], ['Dee', null])
})

test('with no "no" on either side, a merge goes through after 7 days; a "no" stops that', async () => {
  const { stays, goes } = await twoSchools()
  const start = new Date()
  const merge = await changes.proposeMerge(id.efe, goes, stays, start)
  await changes.settleDue(new Date(start.getTime() + 4 * DAY))
  assert.equal((await statusOf(merge)).status, 'waiting')
  assert.deepEqual(await changes.settleDue(new Date(start.getTime() + 7 * DAY + 60_000)), { live: 1, lapsed: 0 })

  const { slug: third } = await schools.create(id.femi, sda({ name: 'Adventist Day School', confirmNew: true, place: { country: 'NG', state: 'osun', lga: null, town: 'Ife', landmark: null } }))
  const second = await changes.proposeMerge(id.femi, third, stays, start)
  await changes.answer(id.chi, second.id, false)
  await changes.settleDue(new Date(start.getTime() + 8 * DAY))
  assert.equal((await statusOf(second)).status, 'waiting')
  await changes.settleDue(new Date(start.getTime() + 15 * DAY))
  assert.equal((await statusOf(second)).status, 'lapsed')
})

test('"This isn\'t my school" takes one member back, and the other school is on the list again', async () => {
  const { stays, goes } = await twoSchools()
  const merge = await changes.proposeMerge(id.efe, goes, stays)
  for (const who of [id.dami, id.ada, id.bayo]) await changes.answer(who, merge.id, true)
  assert.equal(await refusal(changes.notMine(id.ada, stays)), 'not_merged')
  assert.deepEqual(await changes.notMine(id.dami, stays), { slug: goes })
  const back = await schools.school(id.dami, goes)
  assert.equal(back.mergedInto, null)
  assert.equal(back.mine?.endYear, 2009)
  assert.equal(back.mine?.mergedFrom, null)
  assert.deepEqual(back.places.map((p) => p.town), ['Ileyi'])
  // Efe stayed at the school he was moved to.
  assert.equal((await schools.school(id.efe, stays)).mine?.mergedFrom?.slug, goes)
  assert.deepEqual((await schools.search(id.femi, { country: 'NG', state: 'osun', q: 'Ileyi' })).map((s) => s.slug).sort(), [goes, stays].sort())
})

test('undoing a merge moves everyone back and takes the copied names and places away', async () => {
  const { stays, goes } = await twoSchools()
  const merge = await changes.proposeMerge(id.efe, goes, stays)
  for (const who of [id.dami, id.ada, id.bayo]) await changes.answer(who, merge.id, true)
  const history = await changes.history(id.ada, stays)
  assert.equal(history.changes[0]!.id, merge.id)
  assert.equal(history.changes[0]!.canUndo, true)
  const undo = await changes.proposeUndo(id.chi, merge.id)
  assert.equal(undo.status, 'waiting')
  // Everyone is at the school that stayed now, so they all answer there.
  assert.equal((await changes.answer(id.dami, undo.id, true)).status, 'live')
  assert.equal((await schools.school(id.ada, goes)).mergedInto, null)
  const page = await schools.school(id.ada, stays)
  assert.deepEqual(page.shortForms, [])
  assert.deepEqual(page.places.map((p) => p.town), ['Eleyi'])
  for (const who of [id.dami, id.efe]) assert.equal((await schools.school(who, goes)).mine?.endYear, 2009)
  assert.equal((await statusOf(merge as ChangeView)).status, 'undone')
})

test('Report this school reaches site moderators, who close it as handled; the reporter is told as for a safety concern', async () => {
  const { slug } = await schools.create(id.ada, sda())
  await changes.report(id.bayo, slug, 'hate', 'A rude name')
  assert.equal(await refusal(changes.report(id.bayo, slug, 'spam', '')), 'already_reported')
  const [item] = await moderation.queue(id.mod)
  assert.equal(item!.concern, false)
  assert.deepEqual(item!.school, { slug, name: 'Seventh-day Adventist Secondary School', locked: false })
  await assert.rejects(moderation.resolve(id.mod, item!.id, 'suspend_member'))
  await moderation.resolve(id.mod, item!.id, 'handled', 'Renamed it back')
  const [told] = await db.select().from(notifications).where(eq(notifications.recipientId, id.bayo))
  assert.equal(told!.kind, 'report_resolved')
  assert.equal(told!.detail, 'concern_actioned')
  const [closed] = await db.select().from(reports)
  assert.equal(closed!.status, 'actioned')
  // Closed, it leaves the queue.
  assert.deepEqual(await moderation.queue(id.mod), [])
})

/** Ada's and Dami's 2009 sets' circles at each school, each with a post in it. */
async function twoCircles() {
  const { stays, goes } = await twoSchools()
  const circles = new CirclesService(db, new PostsService(db))
  const [staysSet] = await circles.mine(id.ada)
  const [goesSet] = await circles.mine(id.dami)
  const posts = new PostsService(db)
  const fromStays = (await posts.create(id.ada, 'Eleyi 2009, where are you?', { circle: staysSet!.id })).id
  const fromGoes = (await posts.create(id.dami, 'Ileyi 2009 sounding off', { circle: goesSet!.id })).id
  assert.equal(await posts.post(id.ada, fromGoes), null, 'two schools, two circles')
  return { stays, goes, circles, posts, staysSet: staysSet!.id, goesSet: goesSet!.id, fromStays, fromGoes }
}

const circlePostIds = async (circles: CirclesService, viewer: string, circle: string) =>
  (await circles.postsOf(viewer, circle, 20)).posts.map((p) => p.id).sort()

test('a merge makes the two schools’ circles one, with both sets of posts; undoing it parts them again (docs/adr/0053)', async () => {
  const { stays, goes, circles, posts, staysSet, goesSet, fromStays, fromGoes } = await twoCircles()
  await circles.setInFollowing(id.dami, goesSet, false)
  const merge = await changes.proposeMerge(id.efe, goes, stays)
  for (const who of [id.dami, id.ada, id.bayo]) await changes.answer(who, merge.id, true)
  // One circle, at the school that stays, for everyone from both.
  for (const who of [id.ada, id.dami, id.efe]) assert.deepEqual((await circles.mine(who)).map((c) => c.id), [staysSet])
  assert.equal((await circles.circle(id.ada, staysSet)).members, 5)
  assert.deepEqual(await circlePostIds(circles, id.ada, staysSet), [fromStays, fromGoes].sort())
  assert.ok(await posts.post(id.ada, fromGoes))
  // The old circle's address leads to the one it became; Dami's choice there came with her.
  assert.equal((await circles.circle(id.dami, goesSet)).id, staysSet)
  assert.equal((await circles.circle(id.dami, staysSet)).inFollowing, false)
  // A post written now goes into the circle that stays.
  const { id: after } = await posts.create(id.efe, 'merged!', { circle: goesSet })
  assert.deepEqual(await circlePostIds(circles, id.bayo, staysSet), [fromStays, fromGoes, after].sort())

  // Efe leaves while they are one; undoing the merge does not let him back in.
  await circles.leave(id.efe, goesSet)

  const undo = await changes.proposeUndo(id.chi, merge.id)
  await changes.answer(id.dami, undo.id, true)
  assert.equal((await statusOf(undo)).status, 'live')
  assert.deepEqual((await circles.mine(id.dami)).map((c) => c.id), [goesSet])
  assert.deepEqual((await circles.mine(id.efe)).map((c) => [c.id, c.joined, c.lastPostAt]), [[goesSet, false, null]])
  assert.equal(await posts.post(id.efe, fromGoes), null)
  assert.equal((await circles.circle(id.dami, goesSet)).inFollowing, false, 'Dami’s choice came back with her')
  assert.deepEqual(await circlePostIds(circles, id.dami, goesSet), [fromGoes])
  assert.equal(await posts.post(id.ada, fromGoes), null)
  assert.equal(await posts.post(id.dami, fromStays), null)
})

test('“This isn’t my school” takes the member back to their school’s own circle (docs/adr/0053)', async () => {
  const { stays, goes, circles, posts, staysSet, goesSet, fromStays, fromGoes } = await twoCircles()
  const merge = await changes.proposeMerge(id.efe, goes, stays)
  for (const who of [id.dami, id.ada, id.bayo]) await changes.answer(who, merge.id, true)
  await changes.notMine(id.dami, stays)
  assert.deepEqual((await circles.mine(id.dami)).map((c) => c.id), [goesSet])
  assert.deepEqual(await circlePostIds(circles, id.dami, goesSet), [fromGoes])
  assert.equal(await posts.post(id.dami, fromStays), null)
  // Efe stayed, so he is in the circle at the school that stays, and no longer reads Dami's.
  assert.deepEqual((await circles.mine(id.efe)).map((c) => c.id), [staysSet])
  assert.equal(await posts.post(id.efe, fromGoes), null)
})
