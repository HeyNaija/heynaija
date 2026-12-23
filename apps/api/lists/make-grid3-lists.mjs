// Makes the two long lists of schools (docs/adr/0057) from GRID3's "Nigeria - Schools":
//   https://data.humdata.org/dataset/nigeria-education-facilities, Nigeria_-_Schools.zip, CC BY 4.0
// Usage, after `pnpm build` and unzipping that file into a folder of its own:
//   node lists/make-grid3-lists.mjs <folder>
// It writes primary-schools.json.gz and secondary-schools.json.gz beside this script and
// says what it left out. What it changes is listed in docs/adr/0057.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { NIGERIAN_STATES, slugify } from '../dist/schools/nigeria-places.js'
import { keyWordsOf, searchNameOf } from '../dist/schools/school-names.js'
import { checkSeedLists } from '../dist/schools/school-seed.js'
import { SEED_LISTS } from '../dist/schools/seed/index.js'

const SOURCES = [
  {
    url: 'https://data.humdata.org/dataset/nigeria-education-facilities',
    what: 'GRID3, Nigeria - Schools (eHealth Africa and Proxy Logics, 2020), Nigeria_-_Schools.zip, CC BY 4.0. Changed: see docs/adr/0057',
    checked: '2026-12-23',
  },
]

// ---- Reading the shapefile: its table (.dbf) and its points (.shp).

function readSchools(folder) {
  const dbf = readFileSync(join(folder, 'Nigeria_-_Schools.dbf'))
  const count = dbf.readUInt32LE(4), headerLength = dbf.readUInt16LE(8), rowLength = dbf.readUInt16LE(10)
  const fields = []
  for (let at = 32; dbf[at] !== 0x0d; at += 32) {
    fields.push({ name: dbf.toString('latin1', at, at + 11).replace(/\0.*$/s, ''), length: dbf[at + 16] })
  }
  const shp = readFileSync(join(folder, 'Nigeria_-_Schools.shp'))
  const rows = []
  let point = 100
  for (let i = 0; i < count; i++) {
    const row = {}
    let at = headerLength + i * rowLength + 1
    for (const { name, length } of fields) {
      row[name] = dbf.toString('utf8', at, at + length).trim()
      at += length
    }
    row.x = shp.readDoubleLE(point + 12)
    row.y = shp.readDoubleLE(point + 20)
    point += 8 + shp.readInt32BE(point + 4) * 2
    rows.push(row)
  }
  return rows
}

// ---- Places.

const squash = (s) => slugify(s).replace(/-/g, '')
/** LGAs GRID3 spells another way than nigeria-places.ts. */
const LGA_SPELLINGS = {
  'abia|obinwga': 'Obi Ngwa', 'bauchi|dambam': 'Damban', 'bayelsa|yenegoa': 'Yenagoa', 'benue|oturkpo': 'Otukpo', 'ebonyi|afikposouth': 'Afikpo South (Edda)',
  'edo|iguegben': 'Igueben', 'fct|municipalareacouncil': 'Abuja Municipal', 'gombe|shomgom': 'Shongom', 'imo|ezinihitte': 'Ezinihitte Mbaise', 'imo|mbatoli': 'Mbaitoli',
  'kano|garunmalam': 'Garun Mallam', 'kano|kunchi': 'Ghari', 'kebbi|bagudu': 'Bagudo', 'lagos|ifakoijaye': 'Ifako-Ijaiye', 'nasarawa|nasarawaegon': 'Nasarawa Eggon',
  'ogun|shagamu': 'Sagamu', 'osun|ayedade': 'Aiyedaade', 'osun|ayedire': 'Aiyedire', 'osun|ileshaeast': 'Ilesa East', 'osun|ileshawest': 'Ilesa West',
  'rivers|emuoha': 'Emohua', 'rivers|omumma': 'Omuma', 'sokoto|wamakko': 'Wamako',
}
const states = new Map(NIGERIAN_STATES.map((state) => [squash(state.name), state]))
states.set('fct', NIGERIAN_STATES.find((state) => state.slug === 'fct'))

/** Ward names that say nothing without their LGA: "Oyward 8", "Urban 1", "North East". */
const NOT_A_PLACE = /^(?:\w{0,5}ward|urban|township|town|central|city|gra|market|north|south|east|west|north ?(?:east|west|central)|south ?(?:east|west|south)|gabas|yamma|kudu|arewa|cikin gari|\d+)$/i

/** A ward as people would say it, without the number or letter it has among its neighbours; or its LGA. */
function townOf(ward, lga) {
  const parts = ward.split(/\s*\/\s*/).map((part) => part.replace(/(?:\s+(?:\d+|[IVX]+|[A-D])(?:\s+and\s+\d+)?|(?<=\p{L})-?\d+)$/u, '').trim())
  const kept = [...new Set(parts)].filter((part) => part.length > 2 && !NOT_A_PLACE.test(part))
  let town = ''
  for (const part of kept) if (`${town}/${part}`.length <= 60) town = town ? `${town}/${part}` : part
  return town || lga.name
}
/** The ward with its number, for two schools of one name in wards that are otherwise the same. */
const wardOf = (ward) => ward.replace(/\s*\/\s*/g, '/').replace(/^\w{0,5}ward\s*(\d+)$/i, 'Ward $1').slice(0, 60)

// ---- Names.

const ACRONYMS = new Set(
  ('LGEA LEA LGA RCM NKST SDA ECWA UBE UPE CAC AUD UMCA QIC JNI PCN LCCN COCIN ERCC RCCG GRA NYSC UNICEF UBEC SUBEB FCT CMS TAC ' +
    'FGC FGGC FCE GSS GDSS GGSS GJSS GSTC GTC JSS SSS BUK ATBU NTA NNPC AME EYN CPS NPS II III IV VI VII VIII IX').split(' '),
)
const SMALL = new Set(['of', 'and', 'the', 'for', 'in', 'at', 'by', 'on', 'to'])
const NO_VOWELS = new Set(['st', 'sts', 'dr', 'mr', 'mrs', 'mt', 'sr', 'fr', 'jr', 'mc', 'bn', 'nd', 'th', 'by', 'ltd'])
const SPELLINGS = {
  collage: 'College', collge: 'College', commmunity: 'Community', comnunity: 'Community', comunity: 'Community', grammer: 'Grammar', goverment: 'Government', governement: 'Government',
  govt: 'Government', intl: 'International', nusery: 'Nursery', nursey: 'Nursery', primay: 'Primary', primry: 'Primary', prmary: 'Primary',
  prm: 'Primary', pry: 'Primary', jnr: 'Junior', snr: 'Senior', rd: 'Road', qtrs: 'Quarters', ll: 'II', lll: 'III', sch: 'School', schl: 'School', schhol: 'School', schol: 'School', schoo: 'School', schpol: 'School', scool: 'School', shool: 'School',
  bitch: 'Birch', secondry: 'Secondary', seconary: 'Secondary', seconday: 'Secondary', sec: 'Secondary', sciene: 'Science',
}

/** The name in ordinary capitals, with the apostrophes and spaces the file has lost put back. */
function nameOf(raw) {
  const text = raw
    .replace(/[_\s]+/g, ' ')
    // Mu'azu is "MuaAzu" in the file, and Jama'a "JamaaA" or "JamaA".
    .replace(/(\p{L})aaA(?=\p{Ll}|\b)/gu, "$1a'a").replace(/(u|Dan)aA(?=\p{Ll})/gu, "$1'a").replace(/(\p{L})aA(?=\p{Ll}|\b)/gu, "$1a'a")
    // "SchoolGlovik" is two words.
    .replace(/(?<!\bMac)(?<=\p{Ll}{2})(?=\p{Lu}\p{Ll}{2})/gu, ' ')
    // "L E A" is LEA.
    .replace(/(?<![\p{L}'])(?:\p{Lu} ){2,}\p{Lu}(?!\p{L})/gu, (letters) => letters.replaceAll(' ', ''))
    .replace(/\bLocal Government Education(?:al)? Authority\b/gi, 'LGEA').replace(/\bLocal Education(?:al)? Authority\b/gi, 'LEA')
    .replace(/\bUniversal Basic Education\b/gi, 'UBE')
    .trim()
  const shouted = text === text.toUpperCase()
  let first = true
  return text.replace(/[\p{L}\p{N}]+(?:'\p{L}+)*/gu, (word) => {
    const lower = word.toLowerCase(), upper = word.toUpperCase(), atStart = first
    first = false
    if (SPELLINGS[lower]) return SPELLINGS[lower]
    if (ACRONYMS.has(upper)) return upper
    if (!atStart && SMALL.has(lower)) return lower
    if (/^\d+(?:st|nd|rd|th)$/.test(lower)) return lower
    if (/^[a-z]{2,5}$/.test(lower) && !/[aeiouy]/.test(lower) && !NO_VOWELS.has(lower)) return upper
    if (word === upper && !shouted && word.length <= 5) return word
    return lower.replace(/^\p{L}/u, (c) => c.toUpperCase())
  })
}

/** Primary, secondary or neither: by the name where it is plain, or else by the file. */
function kindOf(row, name) {
  if (/adult education|university|tertiary/i.test(row.subtype) || row.category === 'Tertiary') return null
  const primary = /\b(?:primary|nursery|kinder\w*|kiddies|creche|day ?care|pre-?school|staff school|lgea|lea)\b/i.test(name)
  if (/\bcollege of (?:agric|animal|education|fisher|forest|health|land|midwi|nurs|tech)/i.test(name) && !/\b(?:staff|demonstration|secondary|primary|nursery)\b/i.test(name)) return null
  const secondary = /\b(?:secondary|high school|grammar|college|gss|jss|gdss|ggss|gjss|sss|fgc|fggc|junior|senior)\b/i.test(name)
  if (row.category === 'Secondary') return primary && !secondary ? 'primary_school' : 'secondary_school'
  if (row.category === 'Mixed') return secondary ? 'secondary_school' : 'primary_school'
  if (/primary/i.test(row.category) || /primary|nursery/i.test(row.subtype)) return secondary && !primary ? 'secondary_school' : 'primary_school'
  return primary && !secondary ? 'primary_school' : secondary && !primary ? 'secondary_school' : null
}

/** The unity schools have a list of their own (seed/unity-schools.json). */
const isUnity = (name, state) =>
  (/\bfed\w*\s+(?:gov\w*\s+)?(?:boys?\s+|girls?\s+|science?\s+|technical\s+)/i.test(name) || /\bfed\w*\s+gov\w*\s+(?:coll|academy|science)/i.test(name) || /^FGG?C\b/.test(name)
    || (state.slug === 'lagos' && /^(?:king|queen)'?s'? college$/i.test(name))) &&
  !/\b(?:staff|primary|nursery|college of|poly)\b/i.test(name)

/** A name that says only what kind of school it is, which would help no one find theirs. */
const NO_NAME = /^(?:(?:the|a|and|ube|nursery|primary|secondary|junior|senior|basic|upper|lower|day|private|public|school|schools|college|classes|block|i|ii|iii|\d+)(?:\s|$))+$/

// ---- The same school twice.

const letters = (a, b) => {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const next = [i]
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    row = next
  }
  return row[b.length]
}
/** What tells two schools on one compound apart: numbers, single letters, junior and senior, boys and girls. */
const marksOf = (searchName) => (searchName.match(/\b(?:\d+|[a-z]|i{2,3}|iv|junior|senior|boys|girls|nursery|islamiyya|model|nomadic|day)\b/g) ?? []).sort().join(' ')
function sameSchool(a, b) {
  if (a.kind !== b.kind || a.marks !== b.marks) return false
  const metres = Math.hypot((a.x - b.x) * 110_000, (a.y - b.y) * 111_000)
  if (metres > 300) return false
  if (a.squashed === b.squashed) return true
  if (metres > 150 || !a.told || !b.told) return false
  if (a.searchName.startsWith(`${b.searchName} `) || b.searchName.startsWith(`${a.searchName} `)) return true
  const short = Math.min(a.told.length, b.told.length)
  return short >= 5 && a.told[0] === b.told[0] && Math.abs(a.told.length - b.told.length) <= 2 && letters(a.told, b.told) <= (short >= 10 ? 2 : 1)
}

// ---- The lists.

const left = {}
const leave = (why, what) => (left[why] ??= []).push(what)
const unknownLgas = new Map()
const found = []
for (const row of readSchools(process.argv[2])) {
  const state = states.get(squash(row.statename))
  const wanted = squash(LGA_SPELLINGS[`${squash(row.statename)}|${squash(row.lganame)}`] ?? row.lganame)
  const lga = state?.lgas.find((one) => squash(one.name) === wanted)
  if (!lga) {
    unknownLgas.set(`${squash(row.statename)}|${squash(row.lganame)}`, `${row.lganame}, ${row.statename}`)
    continue
  }
  const name = nameOf(row.name)
  const searchName = searchNameOf(name)
  const kind = kindOf(row, name)
  if (!kind) leave('not a nursery, primary or secondary school', name)
  else if (name.length < 3 || !searchName || NO_NAME.test(searchName.replace(/universal basic education/g, 'ube'))) leave('no name', `${row.name}, ${row.lganame}`)
  else if (kind === 'secondary_school' && isUnity(name, state)) leave('a unity school', `${name}, ${state.name}`)
  else {
    const told = keyWordsOf(searchName).join('')
    found.push({ key: row.uniq_id, name, kind, state, lga, ward: row.wardname, management: row.management, x: row.x, y: row.y, searchName, squashed: searchName.replaceAll(' ', ''), told, marks: marksOf(searchName) })
  }
}
if (unknownLgas.size > 0) {
  console.error('LGAs to add to LGA_SPELLINGS:')
  for (const [key, text] of unknownLgas) console.error(`  '${key}': ${text}`)
  process.exit(1)
}

// Of two that are the same school, the longer name stays.
const cellOf = (x, y) => `${Math.floor(x / 0.003)} ${Math.floor(y / 0.003)}`
const cells = new Map()
const schools = []
for (const school of found.sort((a, b) => b.name.length - a.name.length || Number(a.key) - Number(b.key))) {
  const near = [-1, 0, 1].flatMap((i) => [-1, 0, 1].flatMap((j) => cells.get(cellOf(school.x + i * 0.003, school.y + j * 0.003)) ?? []))
  const twin = near.find((other) => sameSchool(school, other))
  if (twin) {
    leave('listed twice', `${school.name} = ${twin.name}, ${school.lga.name}`)
    continue
  }
  const cell = cellOf(school.x, school.y)
  cells.set(cell, [...(cells.get(cell) ?? []), school])
  schools.push(school)
}

// A town each, and the ward's number too where a name comes twice in one town.
const placeOf = (school, town) => `${school.kind} ${school.state.slug} ${school.lga.slug} ${searchNameOf(town)} ${school.searchName}`
const times = new Map()
for (const school of schools) {
  school.town = townOf(school.ward, school.lga)
  times.set(placeOf(school, school.town), (times.get(placeOf(school, school.town)) ?? 0) + 1)
}
const taken = new Set()
const entries = { primary_school: [], secondary_school: [] }
let inLga = 0
for (const school of schools.sort((a, b) => Number(a.key) - Number(b.key))) {
  if (times.get(placeOf(school, school.town)) > 1) school.town = wardOf(school.ward)
  if (taken.has(placeOf(school, school.town))) {
    leave('listed twice', `${school.name}, ${school.town}, ${school.lga.name}`)
    continue
  }
  taken.add(placeOf(school, school.town))
  if (school.town === school.lga.name) inLga++
  const ownership = /federal/i.test(school.management) ? 'federal' : /^(?:public|state)/i.test(school.management) ? 'state' : /private|faith/i.test(school.management) ? 'private' : undefined
  entries[school.kind].push({ key: school.key, name: school.name, ownership, state: school.state.name, lga: school.lga.name, town: school.town })
}

// What the import would refuse is left out here, so the lists that ship pass its checks.
const listOf = (list, kind) => ({ list, kind, sources: SOURCES, schools: entries[kind] })
let lists = [listOf('secondary-schools', 'secondary_school'), listOf('primary-schools', 'primary_school')]
const refused = new Map(checkSeedLists([...SEED_LISTS, ...lists]).problems.map((problem) => [problem.split(': ')[0], problem]))
lists = lists.map((list) => ({ ...list, schools: list.schools.filter((school) => {
  const problem = refused.get(`${list.list}:${school.key}`)
  if (problem) leave('refused by the import', `${school.name}: ${problem}`)
  return !problem
}) }))
const problems = checkSeedLists([...SEED_LISTS, ...lists]).problems
if (problems.length > 0) throw new Error(`Still refused: ${problems.slice(0, 5).join('; ')}`)

for (const list of lists) {
  writeFileSync(new URL(`${list.list}.json.gz`, import.meta.url), gzipSync(JSON.stringify(list), { level: 9 }))
  console.log(`${list.list}: ${list.schools.length}`)
}
console.log(`In their LGA only, because the ward has no name of its own: ${inLga}`)
for (const [why, names] of Object.entries(left)) {
  console.log(`Left out, ${why}: ${names.length}`)
  if (process.env.SHOW) for (const name of names.filter((_, i) => i % Math.ceil(names.length / Number(process.env.SHOW)) === 0)) console.log(`  ${name}`)
}
