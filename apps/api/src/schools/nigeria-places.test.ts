import assert from 'node:assert/strict'
import { test } from 'node:test'
import { lgaBySlug, NIGERIAN_STATES, slugify, stateBySlug } from './nigeria-places.js'

// How many LGAs each state has, as each state's Wikipedia page gives it (checked 2026-12-18).
const LGA_COUNTS: Readonly<Record<string, number>> = {
  abia: 17,
  adamawa: 21,
  'akwa-ibom': 31,
  anambra: 21,
  bauchi: 20,
  bayelsa: 8,
  benue: 23,
  borno: 27,
  'cross-river': 18,
  delta: 25,
  ebonyi: 13,
  edo: 18,
  ekiti: 16,
  enugu: 17,
  fct: 6,
  gombe: 11,
  imo: 27,
  jigawa: 27,
  kaduna: 23,
  kano: 44,
  katsina: 34,
  kebbi: 21,
  kogi: 21,
  kwara: 16,
  lagos: 20,
  nasarawa: 13,
  niger: 25,
  ogun: 20,
  ondo: 18,
  osun: 30,
  oyo: 33,
  plateau: 17,
  rivers: 23,
  sokoto: 23,
  taraba: 16,
  yobe: 17,
  zamfara: 14,
}

const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/
const byName = new Intl.Collator('en').compare

test('36 states and the FCT, with unique slugs and names, sorted by name', () => {
  assert.equal(NIGERIAN_STATES.length, 37)
  assert.equal(new Set(NIGERIAN_STATES.map((s) => s.slug)).size, 37)
  assert.equal(new Set(NIGERIAN_STATES.map((s) => s.name)).size, 37)
  const names = NIGERIAN_STATES.map((s) => s.name)
  assert.deepEqual(names, [...names].sort(byName))
  for (const s of NIGERIAN_STATES) assert.match(s.slug, SLUG, s.name)
})

test('774 LGAs in all, each state with its own count', () => {
  assert.equal(Object.keys(LGA_COUNTS).length, 37)
  assert.equal(Object.values(LGA_COUNTS).reduce((sum, n) => sum + n, 0), 774)
  assert.equal(NIGERIAN_STATES.reduce((sum, s) => sum + s.lgas.length, 0), 774)
  for (const s of NIGERIAN_STATES) assert.equal(s.lgas.length, LGA_COUNTS[s.slug], s.name)
})

test('LGA slugs are well formed and unique within their state, and LGAs are sorted by name', () => {
  for (const s of NIGERIAN_STATES) {
    for (const lga of s.lgas) assert.match(lga.slug, SLUG, `${s.name}: ${lga.name}`)
    assert.equal(new Set(s.lgas.map((lga) => lga.slug)).size, s.lgas.length, s.name)
    assert.equal(new Set(s.lgas.map((lga) => lga.name)).size, s.lgas.length, s.name)
    const names = s.lgas.map((lga) => lga.name)
    assert.deepEqual(names, [...names].sort(byName), s.name)
  }
})

test('slugs come from names', () => {
  assert.equal(slugify('Ifako-Ijaiye'), 'ifako-ijaiye')
  assert.equal(slugify('Kala/Balge'), 'kala-balge')
  assert.equal(slugify("Jama'are"), 'jamaare')
  assert.equal(slugify('Afikpo South (Edda)'), 'afikpo-south-edda')
  assert.equal(slugify('Akwa Ibom'), 'akwa-ibom')
})

test('lookups by slug', () => {
  assert.equal(stateBySlug('lagos')?.name, 'Lagos')
  assert.equal(stateBySlug('akwa-ibom')?.name, 'Akwa Ibom')
  assert.equal(stateBySlug('fct')?.name, 'Federal Capital Territory')
  assert.equal(lgaBySlug('lagos', 'eti-osa')?.name, 'Eti-Osa')
  assert.equal(lgaBySlug('lagos', 'ifako-ijaiye')?.name, 'Ifako-Ijaiye')
  assert.equal(lgaBySlug('fct', 'abuja-municipal')?.name, 'Abuja Municipal')
  assert.equal(lgaBySlug('borno', 'askira-uba')?.name, 'Askira/Uba')
  assert.equal(stateBySlug('atlantis'), undefined)
  assert.equal(lgaBySlug('lagos', 'nowhere'), undefined)
  assert.equal(lgaBySlug('nowhere', 'eti-osa'), undefined)
  // An LGA is found only in its own state.
  assert.equal(lgaBySlug('ogun', 'eti-osa'), undefined)
})
