import assert from 'node:assert/strict'
import { test } from 'node:test'
import { communityAddress, isCommunityAddress, newCommunityFromForm } from '../lib/new-community.ts'

const form = (entries) => {
  const data = new FormData()
  for (const [name, value] of Object.entries(entries)) data.append(name, value)
  return data
}

test('a name suggests an address the API takes', () => {
  for (const [name, address] of [
    ['UNN Physics Anime Club', 'unn-physics-anime-club'],
    ['UNN Physics & Astronomy', 'unn-physics-and-astronomy'],
    ["  Nnamdi Azikiwe Uni's   Otaku!! ", 'nnamdi-azikiwe-unis-otaku'],
    ['Ọ̀yọ́ Café — Weebs', 'oyo-cafe-weebs'],
    ['100 Level', '100-level'],
  ]) {
    assert.equal(communityAddress(name), address)
    assert.ok(isCommunityAddress(address), address)
  }
})

test('a long name is cut after the last whole word that fits', () => {
  const address = communityAddress('Faculty of Physical Sciences Anime and Manga Appreciation Society')
  assert.equal(address, 'faculty-of-physical-sciences-anime-and')
  assert.ok(address.length <= 40)
  assert.equal(communityAddress('x'.repeat(60)), 'x'.repeat(40))
  // Nothing to make an address from.
  assert.equal(communityAddress('🎌 !!'), '')
})

test('addresses the API refuses', () => {
  for (const address of ['', 'ab', 'UNN-anime', 'unn--anime', '-unn', 'unn-', 'unn anime', 'a'.repeat(41)]) {
    assert.equal(isCommunityAddress(address), false, address)
  }
})

test('the form: the address comes from the name when left empty, and a handle loses its @ and capitals', () => {
  assert.deepEqual(
    newCommunityFromForm(
      form({ name: ' UNN Anime ', slug: '', description: ' Trivia nights ', rules: 'Be kind.\n', moderator: ' @Ada_O ', note: '' }),
    ),
    { name: 'UNN Anime', slug: 'unn-anime', description: 'Trivia nights', rules: 'Be kind.\n', moderator: 'ada_o', note: '' },
  )
  assert.equal(newCommunityFromForm(form({ name: 'UNN Anime', slug: 'Unn-Weebs' })).slug, 'unn-weebs')
  assert.equal(newCommunityFromForm(form({ name: 'UNN Anime' })).moderator, '')
})
