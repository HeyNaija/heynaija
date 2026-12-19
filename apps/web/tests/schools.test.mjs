import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  emptyPeopleText,
  entryFromForm,
  formValues,
  newSchoolFromForm,
  peopleHref,
  peopleListsFor,
  peopleListTitle,
  peopleText,
  schoolBackPath,
  schoolTieText,
  placeText,
  searchFromParams,
  searchQueryString,
  spanText,
  yearsText,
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

test('the lists of people a member gets at a school, and their words (docs/adr/0051)', () => {
  assert.deepEqual(peopleListsFor({ leftEarly: false, findable: 'years' }), ['set', 'years'])
  assert.deepEqual(peopleListsFor({ leftEarly: false, findable: 'org' }), ['set', 'years', 'school'])
  // Someone who left early is in no set.
  assert.deepEqual(peopleListsFor({ leftEarly: true, findable: 'years' }), ['years'])
  assert.equal(peopleListTitle('set', 2009), 'Your 2009 set')
  assert.equal(peopleListTitle('years', 2009), 'Around your years')
  assert.match(emptyPeopleText('set', 2009), /^Nobody from your 2009 set can be shown yet\./)
  assert.equal(peopleHref('sda-eleyi', 'set'), '/schools/sda-eleyi/people/set')
  assert.equal(peopleHref('sda-eleyi', 'years', 'a b'), '/schools/sda-eleyi/people/years?cursor=a%20b')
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
