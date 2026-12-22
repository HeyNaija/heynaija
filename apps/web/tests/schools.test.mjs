import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  answersText,
  changeBackPath,
  changeFromForm,
  changeHref,
  changeRows,
  changeStatusLabel,
  changeTitle,
  dayText,
  doneText,
  historyCursor,
  historyHref,
  mergeSideText,
  mergeText,
  nameValueText,
  operatingText,
  outcomeText,
  reportSchoolHref,
  sameSchoolHref,
  siteValueText,
  waitingText,
  yourPartText,
  emptyPeopleText,
  classOrCourseHint,
  classOrCourseLabel,
  entryFromForm,
  whoIsWhoText,
  yearsHint,
  formValues,
  newSchoolFromForm,
  peopleHref,
  peopleListsFor,
  listSets,
  peopleListHint,
  setFieldProblem,
  setsName,
  setsOf,
  setYearOf,
  peopleListTitle,
  peopleText,
  schoolBackPath,
  schoolTieText,
  placeText,
  searchFromParams,
  searchQueryString,
  spanText,
  yearsText,
  DEFAULT_FINDABLE,
  FINDABLE_CHOICES,
  findableText,
  setsText,
  foundText,
  typedFromParams,
  typedHref,
  welcomeText,
  yearsHref,
} from '../lib/schools.ts'

const form = (entries) => {
  const data = new FormData()
  for (const [name, value] of entries) data.append(name, value)
  return data
}

const place = (over = {}) => ({
  id: 'p1',
  country: 'NG',
  state: 'osun',
  lga: 'ife-central',
  town: 'Eleyi',
  landmark: null,
  stateName: 'Osun',
  lgaName: 'Ife Central',
  fromYear: null,
  toYear: null,
  ...over,
})

test('counts never give one or two exactly', () => {
  assert.equal(peopleText(0), 'No one yet')
  assert.equal(peopleText('a_few'), 'A few people')
  assert.equal(peopleText(3), '3 people')
  assert.equal(peopleText(1250), '1,250 people')
})

test('years, spans and places read the way members write them', () => {
  assert.equal(yearsText({ startYear: 2003, endYear: 2009, leftEarly: false }), '2003–2009')
  assert.equal(yearsText({ startYear: 2003, endYear: 2005, leftEarly: true }), '2003–2005 (left early)')
  assert.equal(spanText(1976, null), 'From 1976')
  assert.equal(spanText(null, 1975), 'Until 1975')
  assert.equal(spanText(null, null), null)
  assert.equal(placeText(place()), 'Eleyi, Ife Central, Osun')
  // A town named like its LGA is said once; abroad, the country's name.
  assert.equal(placeText(place({ town: 'Ikeja', lga: 'ikeja', lgaName: 'Ikeja', stateName: 'Lagos' })), 'Ikeja, Lagos')
  // The public lists write some towns with their state.
  assert.equal(placeText(place({ town: 'Yaba, Lagos', lga: null, lgaName: null, stateName: 'Lagos' })), 'Yaba, Lagos')
  assert.equal(placeText(place({ country: 'GH', state: null, lga: null, stateName: null, lgaName: null, town: 'Accra' })), 'Accra, Ghana')
})

test('a search comes from the address, leaving out what is malformed', () => {
  assert.equal(searchFromParams({}), null)
  assert.equal(searchFromParams({ removed: '1' }), null)
  assert.deepEqual(searchFromParams({ country: 'NG', state: 'osun', lga: 'ife-central', year: '2009', q: ' adventist ' }), {
    country: 'NG',
    state: 'osun',
    lga: 'ife-central',
    year: 2009,
    q: 'adventist',
  })
  // A state abroad, a year that is not one, a slug with spaces: left out.
  assert.deepEqual(searchFromParams({ country: 'gh', state: 'osun', year: '09', town: 'Accra' }), { country: 'GH', town: 'Accra' })
  assert.deepEqual(searchFromParams({ country: 'NG', state: 'not a slug', lga: 'ikeja' }), { country: 'NG' })
  assert.equal(
    searchQueryString({ country: 'NG', q: 'SDA', state: 'osun', year: 2009 }),
    'country=NG&state=osun&year=2009&q=SDA',
  )
})

test('the Add a school form becomes the API’s body; the years stay NaN until given', () => {
  const body = newSchoolFromForm(
    form([
      ['kind', 'secondary_school'],
      ['name', ' Seventh-day Adventist Secondary School '],
      ['otherNames', 'SDA Eleyi, , Adventist High School'],
      ['country', 'NG'],
      ['state', 'osun'],
      ['lga', ''],
      ['town', 'Eleyi'],
      ['landmark', ''],
      ['operating', 'closed'],
      ['closedYear', '2011'],
      ['startYear', '2003'],
      ['endYear', '2009'],
      ['findable', 'years'],
    ]),
  )
  assert.deepEqual(body, {
    kind: 'secondary_school',
    name: 'Seventh-day Adventist Secondary School',
    otherNames: ['SDA Eleyi', 'Adventist High School'],
    place: { country: 'NG', state: 'osun', lga: null, town: 'Eleyi', landmark: null },
    operating: 'closed',
    closedYear: 2011,
    entry: { startYear: 2003, endYear: 2009, leftEarly: false, findable: 'years', onProfile: false },
    confirmNew: false,
  })

  // Abroad there is no state; a closed year only when closed; an unknown choice is "Only me".
  const abroad = newSchoolFromForm(
    form([
      ['kind', 'nonsense'],
      ['name', 'Achimota School'],
      ['country', 'GH'],
      ['state', 'osun'],
      ['town', 'Accra'],
      ['operating', 'open'],
      ['closedYear', '2011'],
      ['startYear', '20'],
      ['endYear', ''],
      ['findable', 'everyone'],
      ['leftEarly', 'on'],
      ['confirmNew', 'on'],
    ]),
  )
  assert.equal(abroad.kind, 'secondary_school')
  assert.deepEqual(abroad.place, { country: 'GH', state: null, lga: null, town: 'Accra', landmark: null })
  assert.equal(abroad.closedYear, null)
  assert.ok(Number.isNaN(abroad.entry.startYear) && Number.isNaN(abroad.entry.endYear))
  assert.equal(abroad.entry.findable, 'only_me')
  assert.equal(abroad.entry.leftEarly, true)
  assert.equal(abroad.confirmNew, true)
})

test('the years form on a school’s page, and the values kept to send again', () => {
  assert.deepEqual(entryFromForm(form([['startYear', '2004'], ['endYear', '2010'], ['siteId', ''], ['findable', 'org']])), {
    startYear: 2004,
    endYear: 2010,
    leftEarly: false,
    siteId: null,
    findable: 'org',
    onProfile: false,
  })
  // React's own fields ($ACTION_...) and the "different school" answer are not kept.
  assert.deepEqual(formValues(form([['name', 'SDA'], ['$ACTION_ID_1', 'x'], ['confirmNew', 'on']])), { name: 'SDA' })
})

test('who is who goes only from the form that has it, blank to empty it, and reads as one line (docs/adr/0051)', () => {
  const years = [['startYear', '2003'], ['endYear', '2009'], ['findable', 'years']]
  // The school page's form has both fields: what is typed goes, trimmed; blank empties it.
  assert.deepEqual(entryFromForm(form([...years, ['knownAs', ' Ada Nwosu '], ['classOrCourse', '']])), {
    startYear: 2003,
    endYear: 2009,
    leftEarly: false,
    siteId: null,
    findable: 'years',
    onProfile: false,
    knownAs: 'Ada Nwosu',
    classOrCourse: '',
  })
  // A form without them leaves them out, so the API keeps them as they are.
  const without = entryFromForm(form(years))
  assert.equal('knownAs' in without, false)
  assert.equal('classOrCourse' in without, false)
  assert.equal(whoIsWhoText({ knownAs: 'Ada Nwosu', classOrCourse: 'SS3B' }), 'Ada Nwosu · SS3B')
  assert.equal(whoIsWhoText({ knownAs: null, classOrCourse: 'SS3B' }), 'SS3B')
  assert.equal(whoIsWhoText({ knownAs: null, classOrCourse: null }), null)
  assert.equal(classOrCourseLabel('primary_school'), 'Class or house')
  assert.equal(classOrCourseLabel('secondary_school'), 'Class or house')
  assert.equal(classOrCourseHint('primary_school'), 'For example, Primary 6A or Blue House.')
  assert.match(yearsHint('primary_school'), /Add a nursery or primary school once you have finished there/)
  assert.match(yearsHint('university'), /the year you expect to finish/)
  assert.equal(classOrCourseLabel('university'), 'Course or department')
})

test('the lists of people a member gets at a school, and their words (docs/adr/0051)', () => {
  const finished = { endYear: 2009, leftEarly: false, setYear: null }
  assert.deepEqual(peopleListsFor({ ...finished, findable: 'years' }), ['set', 'years'])
  assert.deepEqual(peopleListsFor({ ...finished, findable: 'org' }), ['set', 'years', 'school'])
  // Someone who left early is in no set, unless they picked the one they were in.
  assert.deepEqual(peopleListsFor({ endYear: 2007, leftEarly: true, setYear: null, findable: 'years' }), ['years'])
  assert.deepEqual(peopleListsFor({ endYear: 2007, leftEarly: true, setYear: 2009, findable: 'years' }), ['set', 'years'])
  assert.equal(peopleListTitle('set', [2009]), 'Your 2009 set')
  assert.equal(peopleListTitle('set', [2009, 2010]), 'Your 2009 and 2010 sets')
  assert.equal(peopleListTitle('years', [2009]), 'Around your years')
  assert.match(emptyPeopleText('set', [2009]), /^Nobody from your 2009 set can be shown yet\./)
  assert.match(emptyPeopleText('set', [2009, 2010]), /^Nobody from your 2009 and 2010 sets can be shown yet\./)
  assert.match(peopleListHint('set', [2009, 2010]), /^People in either of your sets:/)
  assert.match(peopleListHint('set', [2009]), /^People in the same set as you:/)
  assert.equal(peopleHref('sda-eleyi', 'set'), '/schools/sda-eleyi/people/set')
  assert.equal(peopleHref('sda-eleyi', 'years', 'a b'), '/schools/sda-eleyi/people/years?cursor=a%20b')
})

test('your set: the year you finished, or the one you picked; the form sends it only when it has the field (docs/adr/0051)', () => {
  assert.equal(setYearOf({ endYear: 2009, leftEarly: false, setYear: null }), 2009)
  assert.equal(setYearOf({ endYear: 2010, leftEarly: false, setYear: 2009 }), 2009)
  assert.equal(setYearOf({ endYear: 2007, leftEarly: true, setYear: null }), null)
  assert.equal(setYearOf({ endYear: 2007, leftEarly: true, setYear: 2009 }), 2009)
  const years = [['startYear', '2003'], ['endYear', '2007'], ['leftEarly', 'on'], ['findable', 'years']]
  assert.equal(entryFromForm(form([...years, ['setYear', ' 2009 ']])).setYear, 2009)
  // Empty: the year you finished, or no set if you left early.
  assert.equal(entryFromForm(form([...years, ['setYear', '']])).setYear, null)
  // A form without the field (Let my years find me) leaves it out, so the API keeps it.
  assert.equal('setYear' in entryFromForm(form(years)), false)
  assert.equal(newSchoolFromForm(form([...years, ['name', 'SDA'], ['setYear', '2009']])).entry.setYear, 2009)
  assert.equal('setYear' in newSchoolFromForm(form([...years, ['name', 'SDA']])).entry, false)
  // Not a year: said before anything is sent.
  assert.equal(setFieldProblem(entryFromForm(form([...years, ['setYear', 'SS3']]))), 'Give your set as a year, like 2009, or leave it empty.')
  assert.equal(setFieldProblem({ setYear: null }), null)
  assert.equal(setFieldProblem({}), null)
})

test('two sets: your set and your other set, oldest first; the form sends the other only when it has the field (docs/adr/0051)', () => {
  const repeated = { endYear: 2010, leftEarly: false, setYear: null }
  assert.deepEqual(setsOf({ ...repeated, otherSetYear: null }), [2010])
  assert.deepEqual(setsOf({ ...repeated, otherSetYear: 2009 }), [2009, 2010])
  assert.deepEqual(setsOf({ endYear: 2007, leftEarly: true, setYear: null, otherSetYear: null }), [])
  // The set list is named for the year you finished while you are in none (it is not shown then).
  assert.deepEqual(listSets({ endYear: 2007, leftEarly: true, setYear: null, otherSetYear: null }), [2007])
  assert.equal(setsName([2009]), '2009 set')
  assert.equal(setsName([2009, 2010]), '2009 and 2010 sets')
  const years = [['startYear', '2003'], ['endYear', '2010'], ['findable', 'years']]
  assert.equal(entryFromForm(form([...years, ['setYear', ''], ['otherSetYear', '2009']])).otherSetYear, 2009)
  assert.equal(entryFromForm(form([...years, ['setYear', ''], ['otherSetYear', '']])).otherSetYear, null)
  assert.equal('otherSetYear' in entryFromForm(form(years)), false)
  assert.equal(newSchoolFromForm(form([...years, ['name', 'SDA'], ['otherSetYear', '2009']])).entry.otherSetYear, 2009)
  assert.equal(
    setFieldProblem(entryFromForm(form([...years, ['otherSetYear', 'SS2']]))),
    'Give your other set as a year, like 2010, or leave it empty.',
  )
})

test('a form goes back only to the school’s own pages', () => {
  assert.equal(schoolBackPath('/schools/sda-eleyi/people/set?cursor=x#people', 'sda-eleyi'), '/schools/sda-eleyi/people/set')
  assert.equal(schoolBackPath('/schools/sda-eleyi', 'sda-eleyi'), '/schools/sda-eleyi')
  assert.equal(schoolBackPath('/schools/another/people/set', 'sda-eleyi'), '/schools/sda-eleyi')
  assert.equal(schoolBackPath('https://example.com/schools/sda-eleyi', 'sda-eleyi'), '/schools/sda-eleyi')
  assert.equal(schoolBackPath(null, 'sda-eleyi'), '/schools/sda-eleyi')
})

test('a follow from someone at a school you share says where from', () => {
  const name = 'Seventh-day Adventist Secondary School'
  assert.equal(schoolTieText({ name, tie: 'set', year: 2009 }), `From your 2009 set at ${name}`)
  assert.equal(schoolTieText({ name, tie: 'years', year: null }), `From around your years at ${name}`)
  assert.equal(schoolTieText({ name, tie: 'school', year: null }), `From ${name}`)
})

// Step 3 (docs/adr/0052): members correct the list.

const change = (over = {}) => ({
  id: '0b5f0c1e-6d0f-4a43-9b8e-1b9a2b3c4d5e',
  school: { slug: 'sda-eleyi', name: 'SDA Eleyi' },
  what: 'name',
  before: null,
  after: null,
  merge: null,
  undoes: null,
  status: 'waiting',
  lapseReason: null,
  createdAt: '2026-12-19T09:00:00.000Z',
  decidedAt: null,
  byModerator: false,
  yours: false,
  proposedBy: null,
  yes: 1,
  no: 0,
  livesAt: null,
  lapsesAt: null,
  yourAnswer: null,
  canAnswer: false,
  canWithdraw: false,
  canUndo: false,
  canUndoNow: false,
  ...over,
})

const fullName = (over = {}) => ({ name: 'Seventh-day Adventist Secondary School', shortForm: false, fromYear: 1976, toYear: null, ...over })
const shortName = { name: 'SDA', shortForm: true, fromYear: null, toYear: null }
const details = (over = {}) => ({ kind: 'secondary_school', openedYear: null, operating: 'open', closedYear: null, ...over })

test('a change says what it does in its heading, and an undo names what it undoes', () => {
  assert.equal(changeTitle(change({ after: fullName() })), 'New name')
  assert.equal(changeTitle(change({ after: shortName })), 'New short form')
  assert.equal(changeTitle(change({ before: fullName(), after: fullName({ toYear: 2003 }) })), 'Name change')
  // A short form made a full name is a name change.
  assert.equal(changeTitle(change({ before: shortName, after: fullName() })), 'Name change')
  assert.equal(changeTitle(change({ before: shortName })), 'Short form removal')
  assert.equal(changeTitle(change({ what: 'site', after: place() })), 'New place')
  assert.equal(changeTitle(change({ what: 'site', before: place(), after: place({ town: 'Ife' }) })), 'Place change')
  assert.equal(changeTitle(change({ what: 'details', before: details(), after: details({ operating: 'closed' }) })), 'Details change')
  assert.equal(changeTitle(change({ what: 'merge', after: { from: 'SDA Eleyi', into: 'Adventist Eleyi' } })), 'Same school as another')
  // An undo of a new name removes it; its heading says what it undoes.
  assert.equal(changeTitle(change({ before: fullName(), undoes: 'x' })), 'Undo of a new name')
  assert.equal(changeTitle(change({ what: 'site', before: place(), after: place({ town: 'Ife' }), undoes: 'x' })), 'Undo of a place change')
  assert.equal(changeTitle(change({ what: 'merge', before: { from: 'A', into: 'B' }, undoes: 'x' })), 'Undo of a merge')
})

test('what a change does, before and after; a details change lists only what differs', () => {
  assert.equal(nameValueText(fullName({ toYear: 2003 })), 'Seventh-day Adventist Secondary School · 1976–2003')
  assert.equal(nameValueText(shortName), 'SDA (short form)')
  assert.equal(siteValueText(place({ landmark: 'the old market', fromYear: 1980 })), 'Eleyi, Ife Central, Osun · near the old market · From 1980')
  assert.deepEqual(changeRows(change({ before: fullName(), after: fullName({ toYear: 2003 }) })), [
    { label: 'Name', before: 'Seventh-day Adventist Secondary School · From 1976', after: 'Seventh-day Adventist Secondary School · 1976–2003' },
  ])
  assert.deepEqual(changeRows(change({ before: shortName })), [{ label: 'Short form', before: 'SDA (short form)', after: null }])
  assert.deepEqual(changeRows(change({ what: 'site', after: place() })), [{ label: 'Place', before: null, after: 'Eleyi, Ife Central, Osun' }])
  assert.deepEqual(changeRows(change({ what: 'details', before: details(), after: details({ openedYear: 1976, operating: 'closed', closedYear: 2011 }) })), [
    { label: 'Year opened', before: 'Not given', after: '1976' },
    { label: 'Open or closed', before: 'Still open', after: 'Closed in 2011' },
  ])
  assert.deepEqual(changeRows(change({ what: 'merge', after: { from: 'A', into: 'B' } })), [])
  assert.equal(operatingText('closed', null), 'Closed')
  assert.equal(operatingText('unknown', null), 'Not sure')
})

test('a merge names both schools and each side’s answers', () => {
  const sides = [
    { slug: 'sda-eleyi', name: 'SDA Eleyi', yes: 1, no: 0, needed: 2 },
    { slug: 'adventist-eleyi', name: 'Adventist Eleyi', yes: 0, no: 1, needed: 1 },
  ]
  const merge = { from: { slug: 'sda-eleyi', name: 'SDA Eleyi' }, into: { slug: 'adventist-eleyi', name: 'Adventist Eleyi' }, sides }
  assert.equal(
    mergeText(change({ what: 'merge', after: { from: 'SDA Eleyi', into: 'Adventist Eleyi' }, merge })),
    '“SDA Eleyi” and “Adventist Eleyi” are the same school. “SDA Eleyi” becomes part of “Adventist Eleyi”.',
  )
  assert.match(mergeText(change({ what: 'merge', before: { from: 'x', into: 'y' }, merge, undoes: 'x' })), /becomes a school of its own again/)
  assert.equal(mergeText(change()), null)
  assert.equal(mergeSideText(sides[0]), 'Yes 1 (2 needed) · No 0')
  // Undoing a merge needs no count a side.
  assert.equal(mergeSideText({ ...sides[0], needed: 0 }), 'Yes 1 · No 0')
  assert.equal(answersText({ yes: 2, no: 1 }), 'Yes 2 · No 1')
})

test('status, why it lapsed, and when a waiting change goes live or lapses', () => {
  assert.equal(changeStatusLabel('waiting'), 'Waiting for answers')
  assert.equal(changeStatusLabel('undone'), 'Undone')
  assert.equal(outcomeText({ status: 'lapsed', lapseReason: 'refused', yours: false }), 'More members said No than Yes.')
  assert.equal(outcomeText({ status: 'lapsed', lapseReason: 'locked', yours: false }), 'Site moderators locked the school’s details.')
  assert.equal(outcomeText({ status: 'withdrawn', lapseReason: null, yours: true }), 'You withdrew it.')
  assert.equal(outcomeText({ status: 'withdrawn', lapseReason: null, yours: false }), 'The member who suggested it withdrew it.')
  assert.equal(outcomeText({ status: 'live', lapseReason: null, yours: false }), null)

  // Days in Nigeria: 23:30 UTC is already the next day in Lagos.
  assert.equal(dayText('2026-12-22T23:30:00.000Z'), '23 December')
  assert.deepEqual(waitingText(change({ livesAt: '2026-12-22T09:00:00.000Z', lapsesAt: '2027-01-02T09:00:00.000Z' })), [
    'It goes live on 22 December if nobody says No.',
    'It goes live sooner if another member says Yes.',
    'It lapses on 2 January if it is not decided by then.',
  ])
  assert.deepEqual(waitingText(change({ no: 1, lapsesAt: '2027-01-02T09:00:00.000Z' })), [
    'Someone said No, so it needs more Yes than No answers.',
    'It lapses on 2 January if it is not decided by then.',
  ])
  assert.deepEqual(waitingText(change({ what: 'merge', after: { from: 'A', into: 'B' }, livesAt: '2026-12-26T09:00:00.000Z' })), [
    'It goes live on 26 December if nobody at either school says No.',
    'It goes live sooner once each school has enough Yes answers.',
  ])
  assert.deepEqual(waitingText(change({ status: 'live', livesAt: '2026-12-22T09:00:00.000Z' })), [])
})

test('your part in a change, and the note after an action', () => {
  assert.equal(yourPartText({ yours: true, yourAnswer: true, status: 'waiting' }), 'You suggested it.')
  assert.equal(yourPartText({ yours: false, yourAnswer: false, status: 'waiting' }), 'You said No. You can change your answer while it waits.')
  assert.equal(yourPartText({ yours: false, yourAnswer: true, status: 'live' }), 'You said Yes.')
  assert.equal(yourPartText({ yours: false, yourAnswer: null, status: 'waiting' }), null)
  assert.equal(doneText('suggest', 'live'), 'Your change is live.')
  assert.equal(doneText('suggest', 'waiting'), 'Your change waits for other members’ answers.')
  assert.equal(doneText('answer', 'live'), 'Your answer is saved. The change is live now.')
  assert.equal(doneText('merge', 'waiting'), 'Your merge waits for answers from the members of both schools.')
  assert.equal(doneText('lock', null), 'The school’s details are locked. Changes that were waiting lapsed.')
  assert.equal(doneText('nonsense', 'live'), null)
})

test('the Suggest a change forms become the API’s bodies, or say what to fix first', () => {
  assert.deepEqual(
    changeFromForm(form([['what', 'name'], ['op', 'add'], ['targetId', 'ignored'], ['name', ' Adventist High School '], ['fromYear', '1976'], ['toYear', '']])),
    { body: { what: 'name', targetId: null, after: { name: 'Adventist High School', shortForm: false, fromYear: 1976, toYear: null } } },
  )
  // A short form has no years, whatever was typed.
  assert.deepEqual(changeFromForm(form([['what', 'name'], ['op', 'change'], ['targetId', 'n1'], ['name', 'SDA'], ['shortForm', 'on'], ['fromYear', '19']])), {
    body: { what: 'name', targetId: 'n1', after: { name: 'SDA', shortForm: true, fromYear: null, toYear: null } },
  })
  assert.deepEqual(changeFromForm(form([['what', 'name'], ['op', 'add'], ['name', 'X'], ['toYear', '19']])), { error: 'Give years like 1976, or leave them empty.' })
  assert.deepEqual(changeFromForm(form([['what', 'name'], ['op', 'remove'], ['targetId', '']])), { error: 'Choose the name.' })
  assert.deepEqual(changeFromForm(form([['what', 'site'], ['op', 'remove'], ['targetId', 's1']])), { body: { what: 'site', targetId: 's1', after: null } })
  // Abroad there is no state or LGA.
  assert.deepEqual(
    changeFromForm(form([['what', 'site'], ['op', 'add'], ['country', 'gh'], ['state', 'osun'], ['lga', 'x'], ['town', 'Accra'], ['landmark', '']])),
    { body: { what: 'site', targetId: null, after: { country: 'GH', state: null, lga: null, town: 'Accra', landmark: null, fromYear: null, toYear: null } } },
  )
  assert.deepEqual(changeFromForm(form([['what', 'details'], ['kind', 'university'], ['openedYear', ''], ['operating', 'closed'], ['closedYear', '2011']])), {
    body: { what: 'details', after: { kind: 'university', openedYear: null, operating: 'closed', closedYear: 2011 } },
  })
  // A year closed counts only when it is closed.
  assert.deepEqual(changeFromForm(form([['what', 'details'], ['kind', 'polytechnic'], ['openedYear', '1976'], ['operating', 'open'], ['closedYear', '2011']])), {
    body: { what: 'details', after: { kind: 'polytechnic', openedYear: 1976, operating: 'open', closedYear: null } },
  })
  assert.deepEqual(changeFromForm(form([['what', 'details'], ['kind', 'nonsense']])), { error: 'Choose the kind of school.' })
  assert.deepEqual(changeFromForm(form([['what', 'merge'], ['op', 'add']])), { error: 'Choose what to change.' })
})

test('the addresses of a school’s pages, and where a form about a change may go back to', () => {
  assert.equal(historyHref('sda-eleyi'), '/schools/sda-eleyi/history')
  assert.equal(historyHref('sda-eleyi', '1766134800000:0b5f0c1e-6d0f-4a43-9b8e-1b9a2b3c4d5e'), '/schools/sda-eleyi/history?cursor=1766134800000%3A0b5f0c1e-6d0f-4a43-9b8e-1b9a2b3c4d5e')
  assert.equal(changeHref('sda-eleyi'), '/schools/sda-eleyi/change')
  assert.equal(sameSchoolHref('sda-eleyi'), '/schools/sda-eleyi/same')
  assert.equal(reportSchoolHref('sda-eleyi'), '/report?school=sda-eleyi')
  assert.equal(historyCursor('1766134800000:0b5f0c1e-6d0f-4a43-9b8e-1b9a2b3c4d5e'), '1766134800000:0b5f0c1e-6d0f-4a43-9b8e-1b9a2b3c4d5e')
  assert.equal(historyCursor('2026:x'), null)
  assert.equal(historyCursor(['1766134800000:0b5f0c1e-6d0f-4a43-9b8e-1b9a2b3c4d5e']), null)
  assert.equal(changeBackPath('/schools', 'sda-eleyi'), '/schools')
  assert.equal(changeBackPath('/schools/sda-eleyi/history?cursor=x#change-1', 'sda-eleyi'), '/schools/sda-eleyi/history')
  assert.equal(changeBackPath('/schools/another/history', 'sda-eleyi'), '/schools/sda-eleyi/history')
  assert.equal(changeBackPath('https://example.com/schools', 'sda-eleyi'), '/schools/sda-eleyi/history')
  assert.equal(changeBackPath(null, 'sda-eleyi'), '/schools/sda-eleyi/history')
})

test('the forms start on Anyone from this school, but a request that names no choice stays Only me', () => {
  assert.equal(DEFAULT_FINDABLE, 'org')
  assert.equal(FINDABLE_CHOICES[0].value, DEFAULT_FINDABLE)
  assert.deepEqual(FINDABLE_CHOICES.map((c) => c.value).toSorted(), ['only_me', 'org', 'years'])
  // Never wider than what was asked for: a form sent without the choice is private.
  assert.equal(entryFromForm(form([['startYear', '2003'], ['endYear', '2009']])).findable, 'only_me')
})

test('what was typed on Add a school goes with you to a school already here', () => {
  const params = (href) => Object.fromEntries(new URL(href, 'https://heynaija.ng').searchParams)
  const values = { name: 'SDA Eleyi', startYear: '2004', endYear: '2010', setYear: '', otherSetYear: '', findable: 'only_me' }
  assert.equal(typedHref('sda-eleyi', values), '/schools/sda-eleyi?startYear=2004&endYear=2010&findable=only_me')
  // Only me stays Only me: the form there never starts wider than what was chosen.
  assert.deepEqual(typedFromParams(params(typedHref('sda-eleyi', values))), { startYear: '2004', endYear: '2010', findable: 'only_me' })
  assert.deepEqual(typedFromParams(params(typedHref('s', { ...values, leftEarly: 'on', setYear: '2011', otherSetYear: '2012' }))), {
    startYear: '2004',
    endYear: '2010',
    setYear: '2011',
    otherSetYear: '2012',
    leftEarly: true,
    findable: 'only_me',
  })
  assert.equal(typedHref('s', {}), '/schools/s')
  // A year searched for, and nothing from a malformed address.
  assert.deepEqual(typedFromParams({ year: '2009' }), { endYear: '2009' })
  assert.deepEqual(typedFromParams({ startYear: '20', endYear: ['x'], findable: 'everyone', leftEarly: '1' }), {})
})

test('your years at a school in a line, and the welcome after adding it', () => {
  const entry = { startYear: 2003, endYear: 2009, leftEarly: false, setYear: null, otherSetYear: null, findable: 'org' }
  assert.equal(yearsHref('sda-eleyi'), '/schools/sda-eleyi/years')
  assert.equal(setsText(entry), '2009 set')
  assert.equal(setsText({ ...entry, otherSetYear: 2010 }), '2009 and 2010 sets')
  assert.equal(setsText({ ...entry, leftEarly: true }), null)
  assert.equal(findableText('org'), 'Anyone from this school can find you.')
  assert.equal(findableText('only_me'), 'Only you can see that you were here.')

  assert.deepEqual(welcomeText(entry, { kind: 'set', others: 4 }), {
    title: 'You’re in the 2009 set',
    detail: '4 people are already in your set’s circle. Say hello.',
  })
  assert.equal(welcomeText(entry, { kind: 'set', others: 1 }).detail, '1 person is already in your set’s circle. Say hello.')
  assert.equal(welcomeText(entry, { kind: 'set', others: 0 }).detail, 'You’re the first one in your set’s circle. Others join it as they add the school.')
  // In no set (left early, none picked): the circle for all years.
  assert.deepEqual(welcomeText({ ...entry, leftEarly: true }, { kind: 'all_years', others: 7 }), {
    title: 'Added to your schools',
    detail: '7 people are already in the circle for all years. Say hello.',
  })
  // Only me: never says they are in a set others see.
  assert.equal(welcomeText({ ...entry, findable: 'only_me' }, null).title, 'Added to your schools')
})

test('a full list of schools says it is the first of them, not all of them', () => {
  assert.equal(foundText(1), '1 school found')
  assert.equal(foundText(4), '4 schools found')
  assert.equal(foundText(20), 'The first 20 schools')
})
