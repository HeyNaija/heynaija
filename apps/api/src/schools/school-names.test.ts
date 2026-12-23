import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkPlaceText, keyWordsOf, searchNameOf, slugBaseOf } from './school-names.js'

test('search names write out short forms and drop accents, apostrophes and punctuation', () => {
  assert.equal(searchNameOf('SDA Sec. Sch.'), 'seventh day adventist secondary school')
  assert.equal(searchNameOf('Seventh-day Adventist Secondary School'), 'seventh day adventist secondary school')
  assert.equal(searchNameOf('Corona Nurs/Pry Sch'), 'corona nursery primary school')
  assert.equal(searchNameOf('FGGC Owerri'), 'federal government girls college owerri')
  assert.equal(searchNameOf("St. Gregory's College"), 'saint gregorys college')
  assert.equal(searchNameOf('Queen’s College & Annex'), 'queens college and annex')
  assert.equal(searchNameOf('Govt. Girls’ Sec Sch, Ọ̀yọ́'), 'government girls secondary school oyo')
  assert.equal(searchNameOf('  --  '), '')
})

test('initials are read as one word, and "Nur" is nursery only before primary', () => {
  assert.equal(searchNameOf('S.D.A. Pry School'), 'seventh day adventist primary school')
  assert.equal(searchNameOf('L.G.E.A Primary School, Ankpa'), 'local government education authority primary school ankpa')
  assert.equal(searchNameOf('Grace Nur/Pry School'), 'grace nursery primary school')
  assert.equal(searchNameOf('Grace Nur. & Primary School'), 'grace nursery and primary school')
  assert.equal(searchNameOf('An-Nur Academy'), 'an nur academy')
  // Two letters are more often a person's: "A.D. Rufa'i" stays as it was kept.
  assert.equal(searchNameOf("A.D. Rufa'i College"), 'a d rufai college')
})

test('telling words leave out what most school names share', () => {
  assert.deepEqual(keyWordsOf(searchNameOf('SDA Sec Sch Eleyi')), ['seventh', 'adventist', 'eleyi'])
  assert.deepEqual(keyWordsOf(searchNameOf('Government Secondary School')), [])
  assert.deepEqual(keyWordsOf(searchNameOf('LEA Nurs. & Pry. Sch. Gwarinpa')), ['gwarinpa'])
})

test('names, towns and landmarks are refused when empty, too long, symbolic or an address', () => {
  assert.deepEqual(checkPlaceText('  King’s   College ', 3, 120), { ok: true, text: 'King’s College' })
  assert.deepEqual(checkPlaceText('AB', 3, 120), { ok: false, reason: 'too_short' })
  assert.deepEqual(checkPlaceText('x'.repeat(121), 3, 120), { ok: false, reason: 'too_long' })
  assert.deepEqual(checkPlaceText('Best School 🎉', 3, 120), { ok: false, reason: 'characters' })
  assert.deepEqual(checkPlaceText('1234', 3, 120), { ok: false, reason: 'characters' })
  assert.deepEqual(checkPlaceText('unilag.edu.ng', 3, 120), { ok: false, reason: 'address' })
  assert.deepEqual(checkPlaceText('Ask me at ada@example', 3, 120), { ok: false, reason: 'characters' })
  // Other scripts and Yoruba marks are letters.
  assert.deepEqual(checkPlaceText('Ilé-Ifẹ̀', 2, 60), { ok: true, text: 'Ilé-Ifẹ̀' })
})

test('a school’s address comes from its name and town, at most 70 characters', () => {
  assert.equal(slugBaseOf('Seventh-day Adventist Secondary School', 'Eleyi'), 'seventh-day-adventist-secondary-school-eleyi')
  assert.equal(slugBaseOf("Queen's College", 'Yaba'), 'queens-college-yaba')
  assert.equal(slugBaseOf('Ọ̀yọ́ Grammar', 'Ọ̀yọ́'), 'oyo-grammar-oyo')
  // A name that ends with its town says it once.
  assert.equal(slugBaseOf('Federal Government College, Enugu', 'Enugu'), 'federal-government-college-enugu')
  assert.equal(slugBaseOf('University of Ibadan', 'Ibadan'), 'university-of-ibadan')
  assert.equal(slugBaseOf('Federal Polytechnic, Ado-Ekiti', 'Ado Ekiti'), 'federal-polytechnic-ado-ekiti')
  assert.equal(slugBaseOf('Ibadan Grammar School', 'Ibadan'), 'ibadan-grammar-school-ibadan')
  assert.equal(slugBaseOf('Federal Technical College, Yaba', 'Yaba, Lagos'), 'federal-technical-college-yaba')
  assert.equal(slugBaseOf('University of Lagos', 'Akoka, Yaba, Lagos'), 'university-of-lagos')
  assert.equal(slugBaseOf('Queen’s College', 'Yaba, Lagos'), 'queens-college-yaba-lagos')
  assert.ok(slugBaseOf('A'.repeat(50) + ' ' + 'B'.repeat(50), 'Town').length <= 70)
  assert.equal(slugBaseOf('مدرسة', 'كانو'), 'school')
})
