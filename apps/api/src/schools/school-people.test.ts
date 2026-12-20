import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, beforeEach, test } from 'node:test'
import { blocks, memberOrgs, members, mutes, notifications, orgs, reports } from '@heynaija/db'
import { and, eq } from 'drizzle-orm'
import { linesFor } from '../email/digest.js'
import { MembersService } from '../members/members.service.js'
import { NotificationsService } from '../notifications/notifications.service.js'
import { db, giveBirthDates, migrate, pool, reset } from '../test-db.js'
import { type PeopleList, SchoolPeopleService, schoolTie, UNKNOWN_REPORT_AT } from './school-people.js'
import { tieOf, tieWords } from './school-ties.js'
import { type EntryInput, type NewSchool, SchoolRefusedError, SchoolsService } from './schools.service.js'

// Find your set, step 2 (docs/adr/0051): who from your school you can see, and
// "I don't know this person".

const schools = new SchoolsService(db)
const people = new SchoolPeopleService(db)
const names = ['ada', 'bayo', 'chi', 'dami', 'efe', 'femi', 'gbenga', 'hauwa', 'kid', 'nobody'] as const
const id = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<(typeof names)[number], string>

before(migrate)
beforeEach(async () => {
  await reset()
  await db.insert(members).values(names.map((handle) => ({ id: id[handle], handle })))
  await giveBirthDates(names.filter((n) => n !== 'kid' && n !== 'nobody').map((n) => id[n]))
  await giveBirthDates([id.kid], 16)
})
after(() => pool.end())

const sda = (findable: EntryInput['findable'] = 'years'): NewSchool => ({
  kind: 'secondary_school',
  name: 'Seventh-day Adventist Secondary School',
  otherNames: [],
  place: { country: 'NG', state: 'osun', lga: 'ife-central', town: 'Eleyi', landmark: null },
  operating: 'open',
  closedYear: null,
  entry: { startYear: 2003, endYear: 2009, leftEarly: false, findable, onProfile: false },
  confirmNew: false,
})

const join = (who: string, slug: string, years: [number, number], findable: EntryInput['findable'] = 'years', leftEarly = false) =>
  schools.setEntry(who, slug, { startYear: years[0], endYear: years[1], leftEarly, siteId: null, findable, onProfile: false }, async () => {})

/** The handles in one list, as `viewer` sees it. */
const list = async (viewer: string, slug: string, which: PeopleList) =>
  (await people.people(viewer, slug, which, 50)).members.map((m) => m.handle).sort()

async function refusal(promise: Promise<unknown>): Promise<string> {
  try {
    await promise
  } catch (err) {
    if (err instanceof SchoolRefusedError) return err.code
    throw err
  }
  assert.fail('expected a refusal')
}

/**
 * Ada (2003–2009) added the school. Bayo is in her set, Chi around her years,
 * Dami years later and open to the whole school, Efe in her set but Only me.
 */
async function aSchool() {
  const { slug } = await schools.create(id.ada, sda())
  await join(id.bayo, slug, [2004, 2009])
  await join(id.chi, slug, [2005, 2010])
  await join(id.dami, slug, [2012, 2017], 'org')
  await join(id.efe, slug, [2003, 2009], 'only_me')
  return slug
}

test('you see your set and your years, and they see you: never someone who chose Only me', async () => {
  const slug = await aSchool()
  assert.deepEqual(await list(id.ada, slug, 'set'), ['bayo'])
  assert.deepEqual(await list(id.ada, slug, 'years'), ['chi'])
  // Dami lets anyone from the school see them, but Ada lets in only her years: neither sees the other.
  assert.deepEqual(await list(id.ada, slug, 'school'), [])
  assert.deepEqual(await list(id.dami, slug, 'school'), [])
  // Both ways: Bayo and Chi see Ada.
  assert.deepEqual(await list(id.bayo, slug, 'set'), ['ada'])
  assert.deepEqual(await list(id.chi, slug, 'years'), ['ada', 'bayo'])

  // Ada opens up to the whole school: now she and Dami see each other.
  await join(id.ada, slug, [2003, 2009], 'org')
  assert.deepEqual(await list(id.ada, slug, 'school'), ['dami'])
  assert.deepEqual(await list(id.dami, slug, 'school'), ['ada'])

  // Only me sees nobody, and nobody sees them; a member without the school sees nobody either.
  assert.equal(await refusal(people.people(id.efe, slug, 'set', 20)), 'only_me')
  assert.equal(await refusal(people.people(id.femi, slug, 'set', 20)), 'not_yours')
  assert.equal(await refusal(people.people(id.kid, slug, 'set', 20)), 'adults_only')
  assert.equal(await refusal(people.people(id.ada, 'no-such-school', 'set', 20)), 'not_found')

  // The first page says how many there are in the whole list.
  const page = await people.people(id.ada, slug, 'set', 20)
  assert.equal(page.total, 1)
  assert.deepEqual(
    page.members.map(({ handle, startYear, endYear, leftEarly, followsYou, viewerFollows, isSelf }) => ({
      handle,
      startYear,
      endYear,
      leftEarly,
      followsYou,
      viewerFollows,
      isSelf,
    })),
    [{ handle: 'bayo', startYear: 2004, endYear: 2009, leftEarly: false, followsYou: false, viewerFollows: false, isSelf: false }],
  )
})

test('who is who shows in the lists of whoever can see you there, and only as you left it', async () => {
  const slug = await aSchool()
  await schools.setEntry(
    id.bayo,
    slug,
    { startYear: 2004, endYear: 2009, leftEarly: false, siteId: null, findable: 'years', onProfile: false, knownAs: 'Bayo Ade', classOrCourse: 'SS3A' },
    async () => {},
  )
  const shown = async (viewer: string, which: PeopleList) =>
    (await people.people(viewer, slug, which, 50)).members.map(({ handle, knownAs, classOrCourse }) => [handle, knownAs, classOrCourse]).sort()
  assert.deepEqual(await shown(id.ada, 'set'), [['bayo', 'Bayo Ade', 'SS3A']])
  assert.deepEqual(await shown(id.chi, 'years'), [['ada', null, null], ['bayo', 'Bayo Ade', 'SS3A']].sort())
  // Efe chose Only me and sees no list at all; Dami, outside Bayo's years, does not see him.
  assert.equal(await refusal(people.people(id.efe, slug, 'set', 20)), 'only_me')
  assert.deepEqual(await shown(id.dami, 'school'), [])
})

test('someone who left early is around your years, never in a set', async () => {
  const slug = await aSchool()
  await join(id.femi, slug, [2003, 2007], 'years', true)
  assert.deepEqual(await list(id.ada, slug, 'set'), ['bayo'])
  assert.deepEqual(await list(id.ada, slug, 'years'), ['chi', 'femi'])
  assert.deepEqual(await list(id.femi, slug, 'set'), [])
  assert.deepEqual(await list(id.femi, slug, 'years'), ['ada', 'bayo', 'chi'])
})

test('a set you pick is your set: left early, repeated, or with no years in common (docs/adr/0051)', async () => {
  const slug = await aSchool()
  const [org] = await db.select({ id: orgs.id }).from(orgs).where(eq(orgs.slug, slug))
  // Femi left in 2007 and was in the 2009 class; Gbenga repeated and finished in 2010.
  await schools.setEntry(id.femi, slug, { startYear: 2003, endYear: 2007, leftEarly: true, siteId: null, findable: 'years', onProfile: false, setYear: 2009 }, async () => {})
  await schools.setEntry(id.gbenga, slug, { startYear: 2003, endYear: 2010, leftEarly: false, siteId: null, findable: 'years', onProfile: false, setYear: 2009 }, async () => {})
  assert.deepEqual(await list(id.ada, slug, 'set'), ['bayo', 'femi', 'gbenga'])
  assert.deepEqual(await list(id.ada, slug, 'years'), ['chi'])
  assert.deepEqual(await list(id.femi, slug, 'set'), ['ada', 'bayo', 'gbenga'])
  // Chi finished in 2010 too, but Gbenga's set is 2009: he is around Chi's years.
  assert.deepEqual(await list(id.chi, slug, 'set'), [])
  assert.deepEqual(await list(id.chi, slug, 'years'), ['ada', 'bayo', 'femi', 'gbenga'])
  assert.equal(await schoolTie(db, id.femi, id.ada), `set:${org!.id}:2009`)
  // Hauwa left in her first year, 2003, and picked 2009; Efe joined for 2009 alone.
  // Their years never met, but a set is together: with My years they see each other.
  await schools.setEntry(id.hauwa, slug, { startYear: 2003, endYear: 2003, leftEarly: true, siteId: null, findable: 'years', onProfile: false, setYear: 2009 }, async () => {})
  await join(id.efe, slug, [2009, 2009])
  assert.ok((await list(id.hauwa, slug, 'set')).includes('efe'))
  assert.ok((await list(id.efe, slug, 'set')).includes('hauwa'))
  assert.ok(!(await list(id.efe, slug, 'school')).includes('hauwa'))
  // Picking none again: back around the years she shared, and in no set.
  await schools.setEntry(id.femi, slug, { startYear: 2003, endYear: 2007, leftEarly: true, siteId: null, findable: 'years', onProfile: false, setYear: null }, async () => {})
  assert.deepEqual(await list(id.femi, slug, 'set'), [])
  assert.ok((await list(id.ada, slug, 'years')).includes('femi'))
})

test('someone in two sets is in both sets’ lists, and the follow line names the set they share (docs/adr/0051)', async () => {
  const slug = await aSchool()
  const [org] = await db.select({ id: orgs.id }).from(orgs).where(eq(orgs.slug, slug))
  // Gbenga started with the 2009 class (Ada and Bayo), repeated, and finished with 2010's (Chi).
  await schools.setEntry(id.gbenga, slug, { startYear: 2003, endYear: 2010, leftEarly: false, siteId: null, findable: 'years', onProfile: false, otherSetYear: 2009 }, async () => {})
  assert.deepEqual(await list(id.gbenga, slug, 'set'), ['ada', 'bayo', 'chi'])
  assert.deepEqual(await list(id.gbenga, slug, 'years'), [])
  assert.deepEqual(await list(id.ada, slug, 'set'), ['bayo', 'gbenga'])
  assert.deepEqual(await list(id.chi, slug, 'set'), ['gbenga'])
  assert.deepEqual(await list(id.chi, slug, 'years'), ['ada', 'bayo'])
  assert.equal(await schoolTie(db, id.gbenga, id.ada), `set:${org!.id}:2009`)
  assert.equal(await schoolTie(db, id.gbenga, id.chi), `set:${org!.id}:2010`)
  assert.equal(await schoolTie(db, id.ada, id.gbenga), `set:${org!.id}:2009`, 'the set they share, not his own first one')
})

test('minors, suspended members and blocks either way are left out; your mutes leave people out of your lists only', async () => {
  const slug = await aSchool()
  const [org] = await db.select({ id: orgs.id }).from(orgs).where(eq(orgs.slug, slug))
  // A minor cannot add a school; one whose age was corrected after is never listed.
  await db.insert(memberOrgs).values({ memberId: id.kid, orgId: org!.id, startYear: 2004, endYear: 2009, findable: 'org' })
  await join(id.gbenga, slug, [2004, 2009])
  await db.update(members).set({ active: false }).where(eq(members.id, id.gbenga))
  assert.deepEqual(await list(id.ada, slug, 'set'), ['bayo'])

  await db.insert(blocks).values({ blockerId: id.bayo, blockedId: id.ada })
  assert.deepEqual(await list(id.ada, slug, 'set'), [])
  assert.deepEqual(await list(id.bayo, slug, 'set'), [])

  await db.insert(mutes).values({ muterId: id.ada, mutedId: id.chi })
  assert.deepEqual(await list(id.ada, slug, 'years'), [])
  assert.deepEqual(await list(id.chi, slug, 'years'), ['ada', 'bayo'])
})

test('a list comes a page at a time, newest added first', async () => {
  const slug = await aSchool()
  await join(id.femi, slug, [2004, 2009])
  await join(id.gbenga, slug, [2003, 2009])
  const first = await people.people(id.ada, slug, 'set', 2)
  assert.deepEqual(first.members.map((m) => m.handle), ['gbenga', 'femi'])
  assert.equal(first.total, 3)
  assert.ok(first.cursor)
  const second = await people.people(id.ada, slug, 'set', 2, first.cursor)
  assert.deepEqual(second.members.map((m) => m.handle), ['bayo'])
  assert.equal(second.total, null)
  assert.equal(second.cursor, null)
})

test("\"I don't know this person\" hides them from your lists at that school only, and can be undone", async () => {
  const slug = await aSchool()
  await people.hide(id.ada, slug, 'bayo')
  await people.hide(id.ada, slug, 'bayo') // twice is once
  assert.deepEqual(await list(id.ada, slug, 'set'), [])
  // Bayo still sees Ada, and is not told.
  assert.deepEqual(await list(id.bayo, slug, 'set'), ['ada'])
  assert.equal((await schools.school(id.ada, slug)).mine?.hidden, 1)

  // Only people you can see now: not someone who chose Only me, nor a stranger.
  assert.equal(await refusal(people.hide(id.ada, slug, 'efe')), 'person_not_found')
  assert.equal(await refusal(people.hide(id.ada, slug, 'femi')), 'person_not_found')
  // Only me hides nobody.
  assert.equal(await refusal(people.hide(id.efe, slug, 'ada')), 'only_me')

  await people.unhide(id.ada, slug, 'bayo')
  assert.deepEqual(await list(id.ada, slug, 'set'), ['bayo'])
  await people.hide(id.ada, slug, 'bayo')
  await people.hide(id.ada, slug, 'chi')
  await people.unhide(id.ada, slug, null)
  assert.equal((await schools.school(id.ada, slug)).mine?.hidden, 0)
  assert.deepEqual(await list(id.ada, slug, 'years'), ['chi'])
})

test(`${UNKNOWN_REPORT_AT} members who do not know someone send one report to site moderators, naming none of them`, async () => {
  const slug = await aSchool()
  await join(id.femi, slug, [2004, 2009])
  await join(id.gbenga, slug, [2004, 2009])
  const aboutBayo = () => db.select().from(reports).where(eq(reports.memberId, id.bayo))
  await people.hide(id.ada, slug, 'bayo')
  await people.hide(id.femi, slug, 'bayo')
  assert.equal((await aboutBayo()).length, 0)
  await people.hide(id.gbenga, slug, 'bayo')
  const [report, ...more] = await aboutBayo()
  assert.equal(more.length, 0)
  assert.equal(report!.reporterId, null)
  assert.equal(report!.reason, 'other')
  assert.equal(report!.status, 'open')
  assert.match(report!.details, /3 members who went to Seventh-day Adventist Secondary School said they do not know this person/)
  assert.match(report!.details, new RegExp(`/schools/${slug}`))
  // A fourth adds nothing: one report per person and school.
  await join(id.hauwa, slug, [2004, 2009])
  await people.hide(id.hauwa, slug, 'bayo')
  assert.equal((await aboutBayo()).length, 1)
})

test('a follow says which school two members share, while they see each other there and it is still the reader’s', async () => {
  const slug = await aSchool()
  const [org] = await db.select({ id: orgs.id }).from(orgs).where(eq(orgs.slug, slug))
  assert.equal(await schoolTie(db, id.bayo, id.ada), `set:${org!.id}:2009`)
  assert.equal(await schoolTie(db, id.chi, id.ada), `years:${org!.id}`)
  assert.equal(await schoolTie(db, id.dami, id.ada), null)
  await join(id.ada, slug, [2003, 2009], 'org')
  assert.equal(await schoolTie(db, id.dami, id.ada), `school:${org!.id}`)
  // Only me, or hidden by the one followed: nothing said.
  assert.equal(await schoolTie(db, id.efe, id.ada), null)
  await people.hide(id.ada, slug, 'bayo')
  assert.equal(await schoolTie(db, id.bayo, id.ada), null)

  // The notification: with the flag on for the one followed, the school and the set.
  const on = { isEnabled: async () => true }
  const off = { isEnabled: async () => false }
  await new MembersService(db, undefined, on).follow(id.chi, 'ada')
  const seen = await new NotificationsService(db, null, on).list(id.ada, 20)
  const [follow] = seen.notifications
  assert.equal(follow!.kind, 'follow')
  assert.equal(follow!.detail, null)
  assert.deepEqual(follow!.school, { slug, name: 'Seventh-day Adventist Secondary School', tie: 'years', year: null })
  // With the flag off for the reader, nothing about schools.
  const hidden = await new NotificationsService(db, null, off).list(id.ada, 20)
  assert.equal(hidden.notifications[0]!.school, null)
  // Once the school is no longer hers, the notification no longer names it.
  await db.delete(memberOrgs).where(and(eq(memberOrgs.memberId, id.ada), eq(memberOrgs.orgId, org!.id)))
  const gone = await new NotificationsService(db, null, on).list(id.ada, 20)
  assert.equal(gone.notifications[0]!.kind, 'follow')
  assert.equal(gone.notifications[0]!.school, null)
  // With the flag off for the one followed, nothing is kept.
  await new MembersService(db, undefined, off).follow(id.ada, 'chi')
  const [kept] = await db.select().from(notifications).where(and(eq(notifications.recipientId, id.chi), eq(notifications.kind, 'follow')))
  assert.equal(kept!.detail, null)
})

test('the push and the email name a single follower from your set', () => {
  const orgId = randomUUID()
  assert.deepEqual(tieOf(`set:${orgId}:2009`), { tie: 'set', orgId, year: 2009 })
  assert.equal(tieOf(`set:${orgId}`), null)
  assert.equal(tieOf(`years:${orgId}:2009`), null)
  assert.equal(tieOf('started'), null)
  assert.equal(tieWords(`years:${orgId}`), ', from your school,')
  const follow = (actor: string, detail: string | null) => ({ kind: 'follow' as const, actor, postId: null, excerpt: null, community: null, detail })
  assert.equal(linesFor([follow('bayo', `set:${orgId}:2009`)], '')[0]!.headline, '@bayo, from your 2009 set, followed you')
  assert.equal(linesFor([follow('bayo', null)], '')[0]!.headline, '@bayo followed you')
  assert.equal(linesFor([follow('bayo', `set:${orgId}:2009`), follow('chi', null)], '')[0]!.headline, '@bayo and @chi followed you')
})
