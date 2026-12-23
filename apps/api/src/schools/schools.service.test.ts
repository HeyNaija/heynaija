import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, beforeEach, test } from 'node:test'
import { memberOrgs, members, orgNames, orgSites, orgs } from '@heynaija/db'
import { and, eq } from 'drizzle-orm'
import { db, giveBirthDates, migrate, pool, reset } from '../test-db.js'
import {
  type EntryInput,
  lagosYear,
  MAX_NEW_SCHOOLS,
  MAX_SCHOOLS,
  type NewSchool,
  otherSetRefusal,
  PossibleDuplicatesError,
  SchoolRefusedError,
  SchoolsService,
  setRefusal,
} from './schools.service.js'

// Find your set, step 1 (docs/adr/0050): the list of schools members add
// themselves, search by place, year and name, and each member's own schools.

const service = new SchoolsService(db)
const ada = randomUUID()
const bayo = randomUUID()
const chi = randomUUID()
const dami = randomUUID()
const efe = randomUUID()
const kid = randomUUID()
const nobody = randomUUID() // no date of birth on record

before(migrate)
beforeEach(async () => {
  await reset()
  await db.insert(members).values(
    [ada, bayo, chi, dami, efe, kid, nobody].map((id, i) => ({ id, handle: ['ada', 'bayo', 'chi', 'dami', 'efe', 'kid', 'nobody'][i]! })),
  )
  await giveBirthDates([ada, bayo, chi, dami, efe])
  await giveBirthDates([kid], 16)
})
after(() => pool.end())

const entry = (over: Partial<EntryInput> = {}): EntryInput => ({
  startYear: 2003,
  endYear: 2009,
  leftEarly: false,
  siteId: null,
  findable: 'only_me',
  onProfile: false,
  ...over,
})

const sda = (over: Partial<NewSchool> = {}): NewSchool => ({
  kind: 'secondary_school',
  name: 'Seventh-day Adventist Secondary School',
  otherNames: [],
  place: { country: 'NG', state: 'osun', lga: 'ife-central', town: 'Eleyi', landmark: null },
  operating: 'open',
  closedYear: null,
  entry: { startYear: 2003, endYear: 2009, leftEarly: false, findable: 'only_me', onProfile: false },
  confirmNew: false,
  ...over,
})

/** The refusal's code, from a promise that must be refused. */
async function refusal(promise: Promise<unknown>): Promise<string> {
  try {
    await promise
  } catch (err) {
    if (err instanceof SchoolRefusedError) return err.code
    if (err instanceof PossibleDuplicatesError) return 'possible_duplicates'
    throw err
  }
  assert.fail('expected a refusal')
}

/** Adds `who` to the school at `slug` with these years, the limit on years not counted. */
const join = (who: string, slug: string, over: Partial<EntryInput> = {}) => service.setEntry(who, slug, entry(over), async () => {})

test('only adults may add, search or read schools, whatever the flag says', async () => {
  const { slug } = await service.create(ada, sda())
  for (const who of [kid, nobody]) {
    assert.equal(await refusal(service.create(who, sda({ confirmNew: true }))), 'adults_only')
    assert.equal(await refusal(service.search(who, { country: 'NG', state: 'osun' })), 'adults_only')
    assert.equal(await refusal(service.school(who, slug)), 'adults_only')
    assert.equal(await refusal(service.mine(who)), 'adults_only')
    assert.equal(await refusal(join(who, slug)), 'adults_only')
  }
})

test('a new school is added with your years, private to you, and is on your list', async () => {
  const { slug } = await service.create(ada, sda({ otherNames: ['SDA Eleyi'] }))
  assert.equal(slug, 'seventh-day-adventist-secondary-school-eleyi')
  const [mine] = await service.mine(ada)
  assert.equal(mine!.name, 'Seventh-day Adventist Secondary School')
  assert.deepEqual(
    { town: mine!.place!.town, state: mine!.place!.stateName, lga: mine!.place!.lgaName },
    { town: 'Eleyi', state: 'Osun', lga: 'Ife Central' },
  )
  assert.deepEqual(mine!.entry, { ...entry(), knownAs: null, classOrCourse: null, setYear: null, otherSetYear: null })
  assert.equal(mine!.set, 0)
  const page = await service.school(ada, slug)
  assert.deepEqual(page.shortForms.map((n) => n.name), ['SDA Eleyi'])
  assert.equal(page.mine!.findable, 'only_me')
})

test('a school that may already be here is offered first; saying it is different adds it under its own address', async () => {
  const { slug } = await service.create(ada, sda())
  // Short forms written out: "SDA Sec Sch" reads as Seventh-day Adventist Secondary School.
  let offered: PossibleDuplicatesError | null = null
  try {
    await service.create(bayo, sda({ name: 'SDA Sec Sch', entry: { ...sda().entry, endYear: 2010, startYear: 2004 } }))
  } catch (err) {
    if (err instanceof PossibleDuplicatesError) offered = err
    else throw err
  }
  assert.deepEqual(offered?.matches.map((m) => m.slug), [slug])
  assert.equal(offered!.matches[0]!.mine, false)
  // Bayo says his is a different school: it is added, with an address of its own.
  const second = await service.create(bayo, sda({ confirmNew: true }))
  assert.equal(second.slug, `${slug}-2`)
})

test('the same LGA and a telling word in common is offered; another state is not', async () => {
  await service.create(ada, sda())
  assert.equal(await refusal(service.create(bayo, sda({ name: 'Adventist Grammar School' }))), 'possible_duplicates')
  const elsewhere = sda({ name: 'Adventist Grammar School', place: { country: 'NG', state: 'ogun', lga: null, town: 'Ilishan', landmark: null } })
  assert.ok((await service.create(bayo, elsewhere)).slug)
})

test('search finds a school by place, year and a misspelt name, with the name and place it had that year', async () => {
  const { slug } = await service.create(ada, sda())
  const [org] = await db.select().from(orgs).where(eq(orgs.slug, slug))
  // Renamed in 1976 (it had another name before) and moved in 2004.
  await db.update(orgNames).set({ fromYear: 1976 }).where(eq(orgNames.orgId, org!.id))
  await db.insert(orgNames).values({ orgId: org!.id, name: 'Eleyi Grammar School', searchName: 'eleyi grammar school', toYear: 1975 })
  await db.update(orgSites).set({ toYear: 2003 }).where(eq(orgSites.orgId, org!.id))
  await db.insert(orgSites).values({ orgId: org!.id, country: 'NG', state: 'osun', lga: 'ife-central', town: 'New Eleyi', fromYear: 2004 })

  const found = await service.search(bayo, { country: 'NG', state: 'osun', year: 2009, q: 'adventis' })
  assert.deepEqual(found.map((s) => [s.slug, s.name, s.place?.town]), [[slug, 'Seventh-day Adventist Secondary School', 'New Eleyi']])
  const old = await service.search(bayo, { country: 'NG', state: 'osun', year: 1970, q: 'eleyi grammar' })
  assert.deepEqual(old.map((s) => [s.name, s.place?.town]), [['Eleyi Grammar School', 'Eleyi']])
  // By place alone; by a short form; not in another state.
  assert.equal((await service.search(bayo, { country: 'NG', state: 'osun', lga: 'ife-central' })).length, 1)
  assert.equal((await service.search(bayo, { country: 'NG', q: 'SDA Sec Sch' })).length, 1)
  assert.equal((await service.search(bayo, { country: 'NG', state: 'lagos', q: 'adventist' })).length, 0)
  // Somewhere wider than a state needs a name.
  assert.equal(await refusal(service.search(bayo, { country: 'NG' })), 'search_too_wide')
})

test('the words that name a school decide a search, not the ones most names share', async () => {
  const at = (state: string, town: string) => ({ country: 'NG', state, lga: null, town, landmark: null })
  const add = async (name: string, place: ReturnType<typeof at>, who = ada) =>
    (await service.create(who, sda({ name, otherNames: [], place, confirmNew: true }))).slug
  const queens = await add("Queen's College", at('lagos', 'Yaba'))
  const kings = await add("King's College", at('lagos', 'Lagos Island'))
  const nsukka = await add('University of Nigeria, Nsukka', at('enugu', 'Nsukka'))
  const lagos = await add('University of Lagos', at('lagos', 'Akoka'), bayo)
  await add('Muhyideen College of Education', at('kwara', 'Ilorin'), bayo)
  const enugu = await add('Federal Government College, Enugu', at('enugu', 'Enugu'), bayo)
  const find = async (q: string) => (await service.search(chi, { country: 'NG', q })).map((s) => s.slug)

  // "College" is in most names, so it finds nothing by itself; a misspelt name still finds its school.
  assert.deepEqual(await find('Queens College'), [queens])
  assert.deepEqual(await find('Quens Colege'), [queens])
  assert.deepEqual(await find('University of Nsuka'), [nsukka])
  // A word that is in the school's place and not its name counts: King's College comes before a school with Lagos in its name.
  assert.deepEqual(await find('Kings College Lagos'), [kings, lagos])
  assert.equal((await find('FGC Enugu'))[0], enugu)
  // Only words that names share: whole names are compared, closest first.
  assert.equal((await find('Federal Government College'))[0], enugu)
})

test('a school closed before the year asked about is not found for that year', async () => {
  await service.create(ada, sda({ operating: 'closed', closedYear: 2011, entry: { ...sda().entry } }))
  assert.equal((await service.search(bayo, { country: 'NG', state: 'osun', year: 2010, q: 'adventist' })).length, 1)
  assert.equal((await service.search(bayo, { country: 'NG', state: 'osun', year: 2015, q: 'adventist' })).length, 0)
})

test('counts say "a few" for one or two, the number from three, and leave out you, suspended members and minors', async () => {
  const { slug } = await service.create(ada, sda())
  const peopleFor = async (who: string) => (await service.search(who, { country: 'NG', state: 'osun', year: 2008 }))[0]!.people
  assert.equal(await peopleFor(ada), 0)
  await join(bayo, slug, { startYear: 2004, endYear: 2010 })
  assert.equal(await peopleFor(ada), 'a_few')
  await join(chi, slug, { startYear: 2002, endYear: 2008 })
  await join(dami, slug, { startYear: 2003, endYear: 2009 })
  assert.equal(await peopleFor(ada), 3)
  // Someone else asking does not count themselves either.
  assert.equal(await peopleFor(efe), 4)
  await db.update(members).set({ active: false }).where(eq(members.id, dami))
  assert.equal(await peopleFor(efe), 3)
  // A member whose age is corrected to under 18 drops out of every count.
  await db.insert(memberOrgs).values({ memberId: kid, orgId: (await db.select().from(orgs))[0]!.id, startYear: 2003, endYear: 2009 })
  assert.equal(await peopleFor(efe), 3)

  const [mine] = await service.mine(ada)
  // Ada finished in 2009: Dami did too, but is suspended. Her years 2003-2009 overlap Bayo's and Chi's.
  assert.equal(mine!.set, 0)
  assert.equal(mine!.years, 'a_few')
})

test('around your years leaves out your set, as its list does', async () => {
  const { slug } = await service.create(ada, sda())
  await join(bayo, slug, { startYear: 2004, endYear: 2010 })
  await join(chi, slug, { startYear: 2003, endYear: 2009 })
  await join(dami, slug, { startYear: 2003, endYear: 2009 })
  await join(efe, slug, { startYear: 2002, endYear: 2009, leftEarly: true })
  // Ada finished in 2009, with Chi and Dami: her set. Bayo finished in 2010, and Efe
  // left in 2009 without finishing, so both are around her years, not in her set.
  const [ada9] = await service.mine(ada)
  assert.equal(ada9!.set, 'a_few')
  assert.equal(ada9!.years, 'a_few')
  // Someone who left early is in no set: everyone whose years overlap theirs is around their years.
  const [efe9] = await service.mine(efe)
  assert.equal(efe9!.set, null)
  assert.equal(efe9!.years, 4)
})

test('a set you pick counts as your set in your schools and on a school’s page (docs/adr/0051)', async () => {
  const { slug } = await service.create(ada, sda())
  await join(chi, slug, { startYear: 2003, endYear: 2009 })
  // Bayo repeated and finished in 2010; Efe left in 2007. Both picked the 2009 set.
  await join(bayo, slug, { startYear: 2004, endYear: 2010, setYear: 2009 })
  await join(efe, slug, { startYear: 2003, endYear: 2007, leftEarly: true, setYear: 2009 })
  await join(dami, slug, { startYear: 2005, endYear: 2011 })
  const [ada9] = await service.mine(ada)
  assert.equal(ada9!.set, 3, 'Chi, Bayo and Efe')
  assert.equal(ada9!.years, 'a_few', 'Dami alone')
  const [efe9] = await service.mine(efe)
  assert.equal(efe9!.entry.setYear, 2009)
  assert.equal(efe9!.set, 3, 'Ada, Chi and Bayo')
  const page = await service.school(dami, slug)
  assert.deepEqual(page.sets, [{ year: 2009, people: 4 }])
  assert.equal(page.mine?.setYear, null)
})

test('a picked set is checked, kept when a save leaves it out, and counts as a change of years', async () => {
  const { slug } = await service.create(ada, sda({ entry: { ...sda().entry, setYear: 2009 } }))
  const setOf = async (who: string) => (await db.select().from(memberOrgs).where(eq(memberOrgs.memberId, who)))[0]!.setYear
  // The year you finished is your set already: kept as no pick.
  assert.equal(await setOf(ada), null)
  const left = { startYear: 2003, endYear: 2007, leftEarly: true }
  // Within two years of finishing; from two years before leaving to six after; never before starting.
  for (const [over, why] of [
    [{ setYear: 2012 }, 'three years after finishing'],
    [{ setYear: 2002 }, 'before starting'],
    [{ ...left, setYear: 2014 }, 'seven years after leaving'],
    [{ ...left, setYear: 2004 }, 'three years before leaving'],
  ] as const) {
    assert.equal(await refusal(join(bayo, slug, over)), 'set', why)
  }
  // A secondary school's set must have finished, as the school must have for you.
  const thisYear = lagosYear()
  assert.equal(await refusal(join(bayo, slug, { startYear: thisYear - 3, endYear: thisYear - 1, leftEarly: true, setYear: thisYear + 1 })), 'set')
  let counted = 0
  const count = async () => void counted++
  await service.setEntry(bayo, slug, entry({ ...left, setYear: 2009 }), count)
  assert.equal(await setOf(bayo), 2009)
  // An app that does not know your set sends only the years: it stays, and nothing is counted.
  await service.setEntry(bayo, slug, entry({ ...left, findable: 'years' }), count)
  assert.equal(await setOf(bayo), 2009)
  assert.equal(counted, 1)
  // Picking another set counts as changing your years.
  await service.setEntry(bayo, slug, entry({ ...left, setYear: 2010 }), count)
  assert.equal(counted, 2)
  // New years it no longer fits drop it, unless it is sent.
  await service.setEntry(bayo, slug, entry({ startYear: 1996, endYear: 2001, leftEarly: true }), count)
  assert.equal(await setOf(bayo), null)
  assert.equal(await refusal(join(bayo, slug, { startYear: 1996, endYear: 2001, leftEarly: true, setYear: 2010 })), 'set')
  // Null clears it.
  await join(bayo, slug, { ...left, setYear: 2009 })
  await join(bayo, slug, { ...left, setYear: null })
  assert.equal(await setOf(bayo), null)
})

test('someone in two sets is in both: in each set’s count, and once among everyone (docs/adr/0051)', async () => {
  const { slug } = await service.create(ada, sda())
  await join(chi, slug, { startYear: 2003, endYear: 2009 })
  await join(dami, slug, { startYear: 2004, endYear: 2010 })
  await join(efe, slug, { startYear: 2004, endYear: 2010 })
  // Bayo started with the 2009 class, repeated, and finished with 2010's: he is in both sets.
  await join(bayo, slug, { startYear: 2003, endYear: 2010, otherSetYear: 2009 })
  const [bayo9] = await service.mine(bayo)
  assert.deepEqual([bayo9!.entry.setYear, bayo9!.entry.otherSetYear], [null, 2009])
  assert.equal(bayo9!.set, 4, 'Ada and Chi from 2009, Dami and Efe from 2010')
  assert.equal(bayo9!.years, 0, 'everyone his years met is in one of his sets')
  const [ada9] = await service.mine(ada)
  assert.equal(ada9!.set, 'a_few', 'Chi and Bayo')
  assert.equal(ada9!.years, 'a_few', 'Dami and Efe')
  const page = await service.school(ada, slug)
  assert.deepEqual(page.sets, [{ year: 2010, people: 3 }], 'Dami, Efe and Bayo; 2009 has two besides Ada')
  assert.equal(page.people, 4, 'Bayo once')
  assert.deepEqual([page.mine?.setYear, page.mine?.otherSetYear], [null, null])
})

test('a second set is checked, kept when a save leaves it out, and counts as a change of years', async () => {
  const { slug } = await service.create(ada, sda())
  const setsOf = async (who: string) => {
    const [row] = await db.select().from(memberOrgs).where(eq(memberOrgs.memberId, who))
    return [row!.setYear, row!.otherSetYear]
  }
  const repeated = { startYear: 2003, endYear: 2010 }
  const left = { startYear: 2003, endYear: 2007, leftEarly: true }
  // At most two years from your set, fitting your years as any set must, and only with a set.
  for (const [over, why] of [
    [{ ...repeated, otherSetYear: 2007 }, 'three years from the 2010 set'],
    [{ ...repeated, otherSetYear: 2002 }, 'before starting'],
    [{ ...left, otherSetYear: 2008 }, 'left early with no set'],
    [{ ...left, setYear: 2009, otherSetYear: 2012 }, 'three years from the 2009 set'],
  ] as const) {
    assert.equal(await refusal(join(bayo, slug, over)), 'other_set', why)
  }
  // The words name the other set, so the form says which field is wrong.
  const finished = { startYear: 2003, endYear: 2010, leftEarly: false }
  assert.equal(otherSetRefusal('secondary_school', finished, 2010, 2007)?.message, 'Pick your other set within 2 years of the year you finished.')
  assert.equal(otherSetRefusal('secondary_school', finished, 2009, 2002)?.message, 'Your other set cannot have finished before the year you started.')
  assert.equal(otherSetRefusal('secondary_school', finished, 2009, 2012)?.message, 'Your two sets can be at most 2 years apart.')
  assert.equal(otherSetRefusal('secondary_school', finished, null, 2009)?.message, 'Give your set first, then your other set.')
  assert.equal(otherSetRefusal('secondary_school', finished, 2010, 2009), null)
  // Your set again is no second set.
  await join(bayo, slug, { ...repeated, otherSetYear: 2010 })
  assert.deepEqual(await setsOf(bayo), [null, null])
  let counted = 0
  const count = async () => void counted++
  await service.setEntry(bayo, slug, entry({ ...repeated, otherSetYear: 2009 }), count)
  assert.deepEqual(await setsOf(bayo), [null, 2009])
  assert.equal(counted, 1)
  // An app that does not know it sends only the years: it stays, and nothing is counted.
  await service.setEntry(bayo, slug, entry({ ...repeated, findable: 'years' }), count)
  assert.deepEqual(await setsOf(bayo), [null, 2009])
  assert.equal(counted, 1)
  // A new set it is too far from drops it, and that counts as a change.
  await service.setEntry(bayo, slug, entry({ startYear: 2003, endYear: 2012 }), count)
  assert.deepEqual(await setsOf(bayo), [null, null])
  assert.equal(counted, 2)
  // Someone who left early can be in two sets once they pick one; picking none drops both.
  await join(efe, slug, { ...left, setYear: 2009, otherSetYear: 2010 })
  assert.deepEqual(await setsOf(efe), [2009, 2010])
  await join(efe, slug, { ...left, setYear: null })
  assert.deepEqual(await setsOf(efe), [null, null])
  // Null clears it.
  await join(chi, slug, { ...repeated, otherSetYear: 2011 })
  assert.deepEqual(await setsOf(chi), [null, 2011])
  await join(chi, slug, { ...repeated, otherSetYear: null })
  assert.deepEqual(await setsOf(chi), [null, null])
})

test('a school’s page lists sets of three or more finishers only, newest first', async () => {
  const { slug } = await service.create(ada, sda())
  for (const who of [bayo, chi, dami]) await join(who, slug, { startYear: 2004, endYear: 2010 })
  await join(efe, slug, { startYear: 2005, endYear: 2011, leftEarly: true })
  const page = await service.school(efe, slug)
  assert.deepEqual(page.sets, [{ year: 2010, people: 3 }])
  assert.equal(page.people, 4)
  assert.deepEqual(
    page.places.map((p) => p.town),
    ['Eleyi'],
  )
})

test('a secondary school can be added only once finished; a university can be a year you will finish', async () => {
  const next = lagosYear() + 1
  assert.equal(
    await refusal(service.create(ada, sda({ entry: { ...sda().entry, startYear: next - 5, endYear: next } }))),
    'not_finished',
  )
  const primary = sda({ kind: 'primary_school', name: 'SDA Nursery and Primary School', entry: { ...sda().entry, startYear: next - 8, endYear: next } })
  assert.equal(await refusal(service.create(ada, primary)), 'not_finished')
  const uni = sda({
    kind: 'university',
    name: 'Obafemi Awolowo University',
    place: { country: 'NG', state: 'osun', lga: 'ife-central', town: 'Ile-Ife', landmark: null },
    entry: { ...sda().entry, startYear: next - 3, endYear: next },
  })
  assert.ok((await service.create(ada, uni)).slug)
  assert.equal(await refusal(service.create(bayo, sda({ entry: { ...sda().entry, startYear: 2010, endYear: 2003 } }))), 'years')
  assert.equal(await refusal(service.create(bayo, sda({ entry: { ...sda().entry, startYear: 1980, endYear: 2009 } }))), 'years')
})

test('a nursery and primary school is added, found by its short name, and offered beside the secondary school', async () => {
  const { slug } = await service.create(ada, sda())
  const primary = sda({ kind: 'primary_school', name: 'SDA Nursery and Primary School', entry: { ...sda().entry, startYear: 1994, endYear: 2003 } })
  // The same name in the same town, so it asks first: someone may have added it as the wrong kind.
  assert.equal(await refusal(service.create(ada, primary)), 'possible_duplicates')
  const added = await service.create(ada, { ...primary, confirmNew: true })
  assert.notEqual(added.slug, slug)
  assert.equal((await service.school(ada, added.slug)).kind, 'primary_school')
  const found = await service.search(ada, { country: 'NG', state: 'osun', q: 'SDA Pry Sch' })
  assert.equal(found[0]!.slug, added.slug)
  assert.equal(found[0]!.kind, 'primary_school')
  assert.equal(
    setRefusal('primary_school', { startYear: 2015, endYear: lagosYear(), leftEarly: false, setYear: lagosYear() + 1 })?.message,
    'You can pick a set at a nursery or primary school once it has finished.',
  )
})

test('names, towns and places are checked', async () => {
  assert.equal(await refusal(service.create(ada, sda({ name: 'www.myschool.com' }))), 'name')
  assert.equal(await refusal(service.create(ada, sda({ name: 'AB' }))), 'name')
  assert.equal(await refusal(service.create(ada, sda({ name: 'Best School 🎉' }))), 'name')
  assert.equal(await refusal(service.create(ada, sda({ place: { ...sda().place, state: 'atlantis' } }))), 'state')
  assert.equal(await refusal(service.create(ada, sda({ place: { ...sda().place, lga: 'eti-osa' } }))), 'lga')
  assert.equal(await refusal(service.create(ada, sda({ place: { country: 'ZZ', state: null, lga: null, town: 'Nowhere', landmark: null } }))), 'country')
  // Abroad: a country and a city, no state.
  const abroad = await service.create(ada, sda({ name: 'Achimota School', place: { country: 'GH', state: 'lagos', lga: null, town: 'Accra', landmark: null } }))
  const [site] = await db.select().from(orgSites)
  assert.deepEqual([site!.country, site!.state, site!.town], ['GH', null, 'Accra'])
  assert.ok(abroad.slug.startsWith('achimota-school-accra'))
})

/** A school put straight into the list, as another member might have added it. */
async function listed(slug: string): Promise<string> {
  const [org] = await db.insert(orgs).values({ slug, kind: 'secondary_school' }).returning({ id: orgs.id })
  await db.insert(orgNames).values({ orgId: org!.id, name: slug, searchName: slug.replace(/-/g, ' ') })
  await db.insert(orgSites).values({ orgId: org!.id, country: 'NG', state: 'lagos', town: 'Yaba' })
  return slug
}

test('at most three new schools in thirty days, and six schools on a list', async () => {
  const names = ['Alpha', 'Bravo', 'Charlie', 'Delta']
  for (let i = 0; i < MAX_NEW_SCHOOLS; i++) await service.create(ada, sda({ name: `${names[i]} College`, confirmNew: true }))
  assert.equal(await refusal(service.create(ada, sda({ name: `${names[3]} College`, confirmNew: true }))), 'too_many_new_schools')
  // Thirty days later she may add another.
  await db.update(orgs).set({ createdAt: new Date(Date.now() - 31 * 24 * 60 * 60 * 1000) }).where(eq(orgs.createdBy, ada))
  assert.ok((await service.create(ada, sda({ name: `${names[3]} College`, confirmNew: true }))).slug)

  const slugs = await Promise.all(['one', 'two', 'three', 'four', 'five', 'six', 'seven'].map((n) => listed(`school-${n}`)))
  for (const slug of slugs.slice(0, MAX_SCHOOLS)) await join(bayo, slug)
  assert.equal(await refusal(join(bayo, slugs[MAX_SCHOOLS]!)), 'too_many_schools')
  assert.equal(await refusal(service.create(bayo, sda({ confirmNew: true }))), 'too_many_schools')
  // Changing one already on the list is still fine.
  await join(bayo, slugs[0]!, { findable: 'org' })
  assert.equal((await service.mine(bayo)).length, MAX_SCHOOLS)
})

test('adding a school and changing your years count against the limit; your other choices do not', async () => {
  const { slug } = await service.create(ada, sda())
  let counted = 0
  const count = async () => void counted++
  assert.deepEqual(await service.setEntry(bayo, slug, entry({ startYear: 2004, endYear: 2010 }), count), { added: true })
  assert.equal(counted, 1)
  await service.setEntry(bayo, slug, entry({ startYear: 2004, endYear: 2010, findable: 'years', onProfile: true }), count)
  assert.equal(counted, 1)
  await service.setEntry(bayo, slug, entry({ startYear: 2004, endYear: 2011, findable: 'years' }), count)
  assert.equal(counted, 2)
  const [row] = await db.select().from(memberOrgs).where(eq(memberOrgs.memberId, bayo))
  assert.deepEqual([row!.endYear, row!.findable, row!.onProfile], [2011, 'years', false])
  // A refusal from the limit leaves the years as they were.
  const refuse = async () => {
    throw new SchoolRefusedError('years_changed_too_often', 'too often', 429)
  }
  assert.equal(await refusal(service.setEntry(bayo, slug, entry({ startYear: 2004, endYear: 2012 }), refuse)), 'years_changed_too_often')
  assert.equal((await db.select().from(memberOrgs).where(eq(memberOrgs.memberId, bayo)))[0]!.endYear, 2011)
})

test('who is who is checked, kept when a save leaves it out, and emptied when sent blank', async () => {
  const { slug } = await service.create(ada, sda({ entry: { ...sda().entry, knownAs: ' Ada  Nwosu ', classOrCourse: 'SS3B, Blue House' } }))
  const whoIsWho = async () => {
    const [mine] = await service.mine(ada)
    return [mine!.entry.knownAs, mine!.entry.classOrCourse]
  }
  assert.deepEqual(await whoIsWho(), ['Ada Nwosu', 'SS3B, Blue House'])
  assert.deepEqual([(await service.school(ada, slug)).mine?.knownAs, (await service.school(ada, slug)).mine?.classOrCourse], ['Ada Nwosu', 'SS3B, Blue House'])
  // An app that does not know these fields sends only the years and choices: they stay.
  await join(ada, slug, { findable: 'years' })
  assert.deepEqual(await whoIsWho(), ['Ada Nwosu', 'SS3B, Blue House'])
  await join(ada, slug, { knownAs: 'Chi-Chi' })
  assert.deepEqual(await whoIsWho(), ['Chi-Chi', 'SS3B, Blue House'])
  await join(ada, slug, { knownAs: '  ', classOrCourse: null })
  assert.deepEqual(await whoIsWho(), [null, null])
  // Checked like a school's name: length, characters, no addresses, no blocked words.
  for (const knownAs of ['A', 'x'.repeat(61), 'www.example.com', 'Ada 😀', 'Mumu']) {
    assert.equal(await refusal(join(ada, slug, { knownAs })), 'knownAs', knownAs)
  }
  assert.equal(await refusal(join(ada, slug, { classOrCourse: 'y'.repeat(61) })), 'classOrCourse')
  // A short class is fine.
  await join(ada, slug, { classOrCourse: '3B' })
  assert.deepEqual(await whoIsWho(), [null, '3B'])
  // Given while adding a school that is already here, it is kept too.
  await join(bayo, slug, { knownAs: 'Bayo Ade' })
  assert.deepEqual([(await service.mine(bayo))[0]!.entry.knownAs, (await service.mine(bayo))[0]!.entry.classOrCourse], ['Bayo Ade', null])
})

test('a place you choose must be one of the school’s; removing takes it off your list only', async () => {
  const { slug } = await service.create(ada, sda())
  const other = await service.create(bayo, sda({ name: 'Ife Girls High School', confirmNew: true }))
  const [elsewhere] = await db
    .select({ id: orgSites.id })
    .from(orgSites)
    .innerJoin(orgs, eq(orgs.id, orgSites.orgId))
    .where(eq(orgs.slug, other.slug))
  assert.equal(await refusal(join(chi, slug, { siteId: elsewhere!.id })), 'site')

  await join(chi, slug)
  assert.equal(await service.remove(chi, slug), true)
  assert.equal(await service.remove(chi, slug), false)
  assert.deepEqual(await service.mine(chi), [])
  // The school stays for Ada.
  const [org] = await db.select().from(orgs).where(eq(orgs.slug, slug))
  assert.equal((await db.select().from(memberOrgs).where(and(eq(memberOrgs.orgId, org!.id), eq(memberOrgs.memberId, ada)))).length, 1)
  assert.equal(await refusal(service.school(ada, 'no-such-school')), 'not_found')
})
