import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, beforeEach, test } from 'node:test'
import { members, orgNames, orgSites, orgs } from '@heynaija/db'
import { eq } from 'drizzle-orm'
import { db, giveBirthDates, migrate, pool, reset } from '../test-db.js'
import { checkSeedLists, type SeedEntry, type SeedList, seedSchools } from './school-seed.js'
import { readLongLists, SEED_LISTS } from './seed/index.js'
import { type NewSchool, PossibleDuplicatesError, SchoolRefusedError, SchoolsService } from './schools.service.js'

// Seeding the list of schools (docs/adr/0054): public lists imported once, then
// corrected by members like any school they added.

const service = new SchoolsService(db)
const ada = randomUUID()

before(migrate)
beforeEach(async () => {
  await reset()
  await db.insert(members).values({ id: ada, handle: 'ada' })
  await giveBirthDates([ada])
})
after(() => pool.end())

const ui: SeedEntry = {
  key: 'university-of-ibadan',
  name: 'University of Ibadan',
  ownership: 'federal',
  state: 'Oyo',
  town: 'Ibadan',
  opened: 1948,
  shortForms: ['UI'],
  formerNames: [{ name: 'University College, Ibadan', from: 1948, to: 1962 }],
}
const unn: SeedEntry = { key: 'university-of-nigeria', name: 'University of Nigeria', state: 'Enugu', town: 'Nsukka', opened: 1960, shortForms: ['UNN'] }
// A list that cannot say whether a school still runs says so.
const quiet: SeedEntry = { key: 'quiet-polytechnic', name: 'Quiet Polytechnic', state: 'Ondo', town: 'Akure', operating: 'unknown' }
const universities = (...schools: SeedEntry[]): SeedList => ({
  list: 'universities',
  kind: 'university',
  sources: [{ url: 'https://www.nuc.edu.ng/', what: 'NUC', checked: '2026-12-21' }],
  schools,
})

const memberSchool = (over: Partial<NewSchool> = {}): NewSchool => ({
  kind: 'university',
  name: 'University of Ibadan',
  otherNames: [],
  place: { country: 'NG', state: 'oyo', lga: null, town: 'Ibadan', landmark: null },
  operating: 'open',
  closedYear: null,
  entry: { startYear: 2003, endYear: 2007, leftEarly: false, findable: 'only_me', onProfile: false },
  confirmNew: true,
  ...over,
})

test('every list that ships passes the checks, with no school twice', () => {
  const { schools, problems } = checkSeedLists([...SEED_LISTS, ...readLongLists()])
  assert.deepEqual(problems, [])
  assert.equal(new Set(schools.map((school) => school.seedKey)).size, schools.length)
  for (const list of [...SEED_LISTS, ...readLongLists()]) {
    assert.ok(list.sources.length > 0, `${list.list} says where it comes from`)
    assert.ok(list.schools.length > 0, `${list.list} has schools`)
  }
})

test('an entry is checked as a member’s new school would be', () => {
  const now = new Date('2026-12-21T12:00:00Z')
  const { problems } = checkSeedLists(
    [
      universities(
        ui,
        { ...unn, key: 'university-of-ibadan' },
        { key: 'Bad Key', name: 'Somewhere University', state: 'Lagos', town: 'Lagos' },
        { key: 'nowhere', name: 'Nowhere University', state: 'Abuja', town: 'Abuja' },
        { key: 'wrong-lga', name: 'Wrong LGA University', state: 'Oyo', lga: 'Nsukka', town: 'Ibadan' },
        { key: 'emoji', name: 'Star University ⭐', state: 'Lagos', town: 'Lagos' },
        { key: 'future', name: 'Future University', state: 'Lagos', town: 'Lagos', opened: 2031 },
        { key: 'twice', name: 'University  of Ibadan.', state: 'Oyo', town: 'Ibadan' },
        { key: 'converted', name: 'University College, Ibadan', state: 'Oyo', town: 'Ibadan' },
        { key: 'no-year', name: 'No Year University', state: 'Lagos', town: 'Lagos', formerNames: [{ name: 'No Year College' } as never] },
        { key: 'shut', name: 'Shut University', state: 'Lagos', town: 'Lagos', operating: 'closed' as never },
        { key: 'converted-late', name: 'Converted University of Education', state: 'Ondo', town: 'Ondo', opened: 2023, formerNames: [{ name: 'Converted College of Education', from: 1963, to: 2023 }] },
        { key: 'converted-unknown', name: 'Unknown Start University', state: 'Ondo', town: 'Ondo', opened: 2023, formerNames: [{ name: 'Unknown Start College', to: 2023 }] },
        { key: 'shorts', name: 'Many Names University', state: 'Lagos', town: 'Lagos', shortForms: ['MNU', 'MN', 'MANY', 'NAMES', 'MANYU', 'MNUNI'] },
        { key: 'backwards', name: 'Backwards University', state: 'Lagos', town: 'Lagos', formerNames: [{ name: 'Old Backwards College', from: 1990, to: 1980 }] },
      ),
      { list: 'universities', kind: 'nursery' as never, sources: [], schools: [] },
    ],
    now,
  )
  const about = (key: string) => problems.filter((problem) => problem.startsWith(`universities:${key}:`))
  assert.equal(about('university-of-ibadan').length, 1, 'a key used twice')
  assert.equal(about('Bad Key').length, 1)
  assert.match(about('nowhere')[0]!, /"Abuja" is not a state/)
  assert.match(about('wrong-lga')[0]!, /not an LGA of Oyo/)
  assert.match(about('emoji')[0]!, /letters, numbers, spaces/)
  assert.match(about('future')[0]!, /the year it opened \(2031\) must be from 1900 to 2026/)
  assert.match(about('twice')[0]!, /universities:university-of-ibadan has the name "university of ibadan" in the same state/)
  assert.match(about('converted')[0]!, /universities:university-of-ibadan has the name "university college ibadan" in the same state, now or before/)
  assert.match(about('shorts')[0]!, /at most 5 short forms/)
  assert.match(about('backwards')[0]!, /begins after it changed/)
  assert.match(about('no-year')[0]!, /give the year "No Year College" changed, or make it a short form/)
  assert.match(about('shut')[0]!, /"closed" is not open or unknown/)
  assert.match(about('converted-late')[0]!, /it opened after one of its earlier names was in use/)
  assert.match(about('converted-unknown')[0]!, /it opened after one of its earlier names was in use/)
  assert.ok(problems.includes('universities: a list needs a name of its own, in lower case with dashes'))
  assert.ok(problems.includes('universities: "nursery" is not a kind of school'))
  assert.ok(problems.includes('universities: say where the list comes from'))
})

test('the import adds each school once, with no one as its creator, and a run without apply writes nothing', async () => {
  const { schools, problems } = checkSeedLists([universities(ui, unn, quiet)])
  assert.deepEqual(problems, [])

  const dry = await seedSchools(db, schools, { apply: false })
  assert.deepEqual(dry.added.map((row) => [row.seedKey, row.slug]), [['universities:university-of-ibadan', null], ['universities:university-of-nigeria', null], ['universities:quiet-polytechnic', null]])
  assert.equal((await db.select().from(orgs)).length, 0)

  const first = await seedSchools(db, schools, { apply: true })
  assert.deepEqual(first.added.map((row) => row.slug), ['university-of-ibadan', 'university-of-nigeria-nsukka', 'quiet-polytechnic-akure'])
  const [quietOrg] = await db.select().from(orgs).where(eq(orgs.slug, 'quiet-polytechnic-akure'))
  assert.equal(quietOrg!.operating, 'unknown')
  const [org] = await db.select().from(orgs).where(eq(orgs.slug, 'university-of-ibadan'))
  assert.equal(org!.kind, 'university')
  assert.equal(org!.operating, 'open')
  assert.equal(org!.openedYear, 1948)
  assert.equal(org!.createdBy, null)
  assert.equal(org!.seedKey, 'universities:university-of-ibadan')
  const names = await db.select().from(orgNames).where(eq(orgNames.orgId, org!.id))
  assert.deepEqual(
    names.map((n) => [n.name, n.shortForm, n.fromYear, n.toYear, n.createdBy]).sort(),
    [
      ['UI', true, null, null, null],
      ['University College, Ibadan', false, 1948, 1962, null],
      ['University of Ibadan', false, 1962, null, null],
    ],
  )
  const [site] = await db.select().from(orgSites).where(eq(orgSites.orgId, org!.id))
  assert.deepEqual([site!.country, site!.state, site!.lga, site!.town, site!.createdBy], ['NG', 'oyo', null, 'Ibadan', null])

  // Members found it, by its short form and by the name it had in 1955.
  const found = await service.search(ada, { country: 'NG', state: 'oyo', q: 'UI' })
  assert.deepEqual(found.map((school) => school.slug), ['university-of-ibadan'])
  const then = await service.search(ada, { country: 'NG', state: 'oyo', year: 1955, q: 'University College Ibadan' })
  assert.equal(then[0]?.name, 'University College, Ibadan')

  // Again: nothing new, even after a member corrected the name.
  await db.update(orgNames).set({ name: 'University of Ibadan (UI)', searchName: 'university of ibadan ui' }).where(eq(orgNames.name, 'University of Ibadan'))
  const second = await seedSchools(db, schools, { apply: true })
  assert.deepEqual(second.added, [])
  assert.deepEqual(second.already.map((row) => row.slug), ['university-of-ibadan', 'university-of-nigeria-nsukka', 'quiet-polytechnic-akure'])
  assert.equal((await db.select().from(orgs)).length, 3)
})

test('a school members added under the same name in the same state becomes the entry; a close name is added and reported', async () => {
  await service.create(ada, memberSchool())
  await service.create(ada, memberSchool({ name: 'Univ. of Nigeria Nsuka', place: { country: 'NG', state: 'enugu', lga: null, town: 'Nsukka', landmark: null } }))
  // The same name in another state is another school.
  await service.create(ada, memberSchool({ name: 'University of Ibadan', place: { country: 'NG', state: 'lagos', lga: null, town: 'Ikeja', landmark: null } }))
  const { schools } = checkSeedLists([universities(ui, unn)])

  const report = await seedSchools(db, schools, { apply: true })
  assert.deepEqual(report.marked.map((row) => [row.seedKey, row.slug]), [['universities:university-of-ibadan', 'university-of-ibadan']])
  assert.deepEqual(report.added.map((row) => row.slug), ['university-of-nigeria-nsukka'])
  assert.deepEqual(report.close.map((row) => [row.seedKey, row.slug]), [['universities:university-of-nigeria', 'univ-of-nigeria-nsuka-nsukka']])

  const [mine] = await db.select().from(orgs).where(eq(orgs.slug, 'university-of-ibadan'))
  assert.equal(mine!.seedKey, 'universities:university-of-ibadan')
  assert.equal(mine!.createdBy, ada, 'the member’s school keeps everything they gave it')
  assert.equal((await db.select().from(orgNames).where(eq(orgNames.orgId, mine!.id))).length, 1)

  const again = await seedSchools(db, schools, { apply: true })
  assert.deepEqual([again.added, again.marked, again.close], [[], [], []])
})

// Long lists of primary and secondary schools (docs/adr/0057).
const primaries = (...schools: SeedEntry[]): SeedList => ({
  list: 'primary-schools',
  kind: 'primary_school',
  sources: [{ url: 'https://example.org/', what: 'A list of primary schools', checked: '2026-12-22' }],
  schools,
})
const central: SeedEntry = { key: '1', name: 'Central Primary School', state: 'Osun', lga: 'Ife Central', town: 'Eleyi' }
const memberPrimary = (over: Partial<NewSchool> = {}): NewSchool =>
  memberSchool({ kind: 'primary_school', name: 'Central Primary School', place: { country: 'NG', state: 'osun', lga: 'ife-central', town: 'eleyi', landmark: null }, ...over })

test('primary schools may share a name in a state, not in a town, and each needs its LGA', () => {
  const { schools, problems } = checkSeedLists([
    // A college of the same name in the same state is not the same school.
    universities({ key: 'central', name: 'Central Primary School', state: 'Osun', town: 'Eleyi' }),
    primaries(central, { ...central, key: '2', town: 'Moore' }, { ...central, key: '3', lga: 'Ede North' }, { ...central, key: '4', name: 'Central Pry. Sch' }, { ...central, key: '5', town: 'Ilare', lga: null }),
  ])
  assert.deepEqual(problems, [
    'primary-schools:4: primary-schools:1 has the name "central primary school" in the same town, now or before',
    'primary-schools:5: a primary school needs its LGA, because many share a name',
  ])
  assert.ok(schools.some((school) => school.seedKey === 'primary-schools:3'))
})

test('secondary schools may share a name too, but not that of a school in the state that gives no LGA', () => {
  const secondaries = (list: string, ...schools: SeedEntry[]): SeedList => ({ ...primaries(...schools), list, kind: 'secondary_school' })
  const grammar: SeedEntry = { key: '1', name: 'Community Grammar School', state: 'Osun', lga: 'Ife Central', town: 'Eleyi' }
  const { problems } = checkSeedLists([
    secondaries('unity-schools', { key: 'fgc-ikirun', name: 'Federal Government College, Ikirun', state: 'Osun', town: 'Ikirun' }),
    secondaries('secondary-schools', grammar, { ...grammar, key: '2', town: 'Moore' }, { ...grammar, key: '3', name: 'Community Grammar Sch' }, { ...grammar, key: '4', name: 'Federal Government College Ikirun', lga: 'Ifelodun', town: 'Ikirun' }),
    primaries({ ...grammar, key: '5' }),
  ])
  assert.deepEqual(problems, [
    'secondary-schools:3: secondary-schools:1 has the name "community grammar school" in the same town, now or before',
    'secondary-schools:4: unity-schools:fgc-ikirun has the name "federal government college ikirun" in the same state, now or before',
  ])
})

test('a primary school members added becomes the entry in its own town only', async () => {
  await service.create(ada, memberPrimary())
  const { schools } = checkSeedLists([primaries({ ...central, key: '2', town: 'Moore' }, central)])
  const report = await seedSchools(db, schools, { apply: true })
  assert.deepEqual(report.marked.map((row) => row.seedKey), ['primary-schools:1'])
  assert.deepEqual(report.added.map((row) => row.slug), ['central-primary-school-moore'])
  assert.deepEqual(report.close.map((row) => row.seedKey), ['primary-schools:2'])
})

test('a list longer than a batch is added whole, and search and "Is it one of these?" still tell schools apart', async () => {
  // 2,100 schools of one name: two in each town, in two LGAs, so half need an address of their own.
  const many = Array.from({ length: 2100 }, (_, i): SeedEntry => {
    const town = `Town ${'ABCDEFGHIJ'[Math.floor(i / 2) % 10]}${Math.floor(i / 20)}`
    return { key: `c${i}`, name: 'Community Primary School', state: 'Rivers', lga: i % 2 ? 'Emohua' : 'Etche', town }
  })
  const queens: SeedEntry = { key: 'q', name: 'Queens College Kano', state: 'Kano', lga: 'Fagge', town: 'Fagge' }
  const queensLagos: SeedList = { ...universities({ key: 'queens', name: "Queen's College", state: 'Lagos', town: 'Yaba' }), list: 'unity-schools', kind: 'secondary_school' }
  const { schools, problems } = checkSeedLists([primaries(central, queens, ...many), queensLagos])
  assert.deepEqual(problems, [])
  const report = await seedSchools(db, schools, { apply: true })
  assert.equal(report.added.length, 2103)
  assert.equal(new Set(report.added.map((row) => row.slug)).size, 2103)
  assert.ok(report.added.some((row) => row.slug === 'community-primary-school-town-a0-2'))
  // Again, as after a run that stopped: nothing twice.
  assert.equal((await seedSchools(db, schools, { apply: true })).already.length, 2103)

  // Only words most names share: too many across the country, so it asks for the state.
  const search = (q: string, place: { state?: string; town?: string } = {}) => service.search(ada, { country: 'NG', q, ...place })
  await assert.rejects(search('Community Primary School'), (err) => err instanceof SchoolRefusedError && err.code === 'search_too_wide' && /Choose the state/.test(err.message))
  assert.equal((await search('Community Pry School', { state: 'rivers' })).length, 20)
  assert.deepEqual((await search('Primary School', { state: 'osun' })).map((s) => s.slug), ['central-primary-school-eleyi'])
  assert.equal((await search('Community Primary School', { town: 'Town B104' })).length, 2)
  // A long list may give a ward for the town, so a town is found in the LGA and the name too, as a whole word.
  assert.deepEqual((await search('Primary School', { town: 'Ife' })).map((s) => s.slug), ['central-primary-school-eleyi'])
  assert.deepEqual((await search('', { town: 'Kano' })).map((s) => s.slug), ['queens-college-kano-fagge'])
  assert.deepEqual(await search('', { town: 'Kan' }), [])
  // The LGA tells a school too, and a name that is the whole search comes first.
  assert.equal((await search('Central Primary School Ife')).at(0)?.slug, 'central-primary-school-eleyi')
  assert.deepEqual((await search('Queens College')).map((s) => s.name), ["Queen's College", 'Queens College Kano'])

  const offered = async (school: NewSchool): Promise<string[]> => {
    try {
      await service.create(ada, { ...school, confirmNew: false })
      return []
    } catch (err) {
      if (err instanceof PossibleDuplicatesError) return err.matches.map((match) => match.slug)
      throw err
    }
  }
  const inTown = (town: string) => ({ country: 'NG', state: 'rivers', lga: 'etche', town, landmark: null })
  // The same name in the same town is offered first; a name of its own is not asked about.
  assert.equal((await offered(memberPrimary({ name: 'Community Primary School', place: inTown('Town C5') })))[0], 'community-primary-school-town-c5')
  assert.deepEqual(await offered(memberPrimary({ name: 'Zion Gate Nursery and Primary School', place: inTown('Town C5') })), [])
  // A secondary school is told apart by the same words, and an imported one of another kind is not offered.
  assert.deepEqual(await offered(memberSchool({ kind: 'secondary_school', name: 'Queens College', place: { country: 'NG', state: 'lagos', lga: null, town: 'Yaba', landmark: null } })), ['queens-college-yaba'])
  assert.deepEqual(await offered(memberSchool({ kind: 'secondary_school', name: 'Community Secondary School', place: inTown('Town C5') })), [])
  assert.deepEqual(await offered(memberPrimary({ name: "Queen's College", place: { country: 'NG', state: 'lagos', lga: null, town: 'Yaba', landmark: null } })), [])
})
