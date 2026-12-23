import { cleanLine, graphemes } from '../text.js'

// How Find your set (docs/adr/0050) reads the names of schools: what search
// compares, which names are refused, and the school's address.

/**
 * Short forms written out, word by word, so "SDA Sec Sch" and "Seventh-day
 * Adventist Secondary School" compare as the same words. Only forms that mean one
 * thing in Nigerian school names; a school's own short form ("Unilag", "FGCE") is
 * one of its names instead.
 */
const SHORT_FORMS: Readonly<Record<string, string>> = {
  sda: 'seventh day adventist',
  gss: 'government secondary school',
  ggss: 'government girls secondary school',
  gsss: 'government senior secondary school',
  gdss: 'government day secondary school',
  css: 'community secondary school',
  cgss: 'community girls secondary school',
  fgc: 'federal government college',
  fggc: 'federal government girls college',
  fgbc: 'federal government boys college',
  fstc: 'federal science and technical college',
  fce: 'federal college of education',
  coe: 'college of education',
  jss: 'junior secondary school',
  sss: 'senior secondary school',
  fedpoly: 'federal polytechnic',
  poly: 'polytechnic',
  uni: 'university',
  univ: 'university',
  sec: 'secondary',
  pry: 'primary',
  nurs: 'nursery',
  lea: 'local education authority',
  lgea: 'local government education authority',
  secd: 'secondary',
  sch: 'school',
  schl: 'school',
  coll: 'college',
  comm: 'community',
  comp: 'comprehensive',
  gram: 'grammar',
  gov: 'government',
  govt: 'government',
  fed: 'federal',
  intl: 'international',
  acad: 'academy',
  tech: 'technical',
  sci: 'science',
  st: 'saint',
  sts: 'saints',
}

/** Words most school names share, which say nothing about which school it is. */
const COMMON_WORDS = new Set([
  'the', 'of', 'and', 'school', 'schools', 'secondary', 'college', 'high', 'grammar', 'government', 'community',
  'federal', 'state', 'girls', 'boys', 'model', 'comprehensive', 'junior', 'senior', 'day', 'international',
  'academy', 'university', 'polytechnic', 'education', 'technical', 'science', 'saint', 'saints', 'memorial',
  'unity', 'mixed', 'commercial', 'nursery', 'primary',
  'kindergarten', 'creche', 'basic', 'local', 'authority', 'ube', 'islamiyya', 'islamiya',
])

/**
 * A name as search compares it: no accents, lower case, "&" as "and", apostrophes
 * dropped ("Girls'" is "girls"), initials joined ("S.D.A." is "sda"), anything else
 * that is not a letter or digit a space, and short forms written out. "Nur" is
 * nursery only right before primary ("Nur/Pry"): it is also a name.
 */
export function searchNameOf(name: string): string {
  const plain = name
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’`]/g, '')
    .replace(/(?<![\p{L}\p{N}])(?:\p{L}\.){2,}\p{L}(?![\p{L}\p{N}])/gu, (initials) => initials.replaceAll('.', ''))
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
  if (!plain) return ''
  return plain
    .split(' ')
    .map((word) => SHORT_FORMS[word] ?? word)
    .join(' ')
    .replace(/(?<=^| )nur(?=(?: and)? primary(?: |$))/g, 'nursery')
}

/** The words of a search name that tell one school from another ("seventh", "adventist"), for spotting the same school twice. */
export const keyWordsOf = (searchName: string): string[] =>
  [...new Set(searchName.split(' ').filter((word) => word.length > 1 && !COMMON_WORDS.has(word)))]

// Letters (any script, with their accents), digits, spaces and the punctuation names use.
const NAME_CHARACTERS = /^[\p{L}\p{M}\p{N} .,'’&()\-/]+$/u
// Something that reads as a web or email address.
const ADDRESS = /(https?:|www\.|@|\.(com|ng|org|net|edu|io|co)\b)/i

export type TextRefusal = 'too_short' | 'too_long' | 'characters' | 'address' | 'blocked'

/**
 * A school's name, town or landmark as it is kept, or why it is refused: between
 * `min` and `max` characters as a person counts them, at least one letter, no
 * emoji or symbols, and nothing that reads as a web address.
 */
export function checkPlaceText(text: string, min: number, max: number): { ok: true; text: string } | { ok: false; reason: TextRefusal } {
  const clean = cleanLine(text)
  const length = graphemes(clean)
  if (length < min) return { ok: false, reason: 'too_short' }
  if (length > max) return { ok: false, reason: 'too_long' }
  if (!NAME_CHARACTERS.test(clean) || !/\p{L}/u.test(clean)) return { ok: false, reason: 'characters' }
  if (ADDRESS.test(clean)) return { ok: false, reason: 'address' }
  return { ok: true, text: clean }
}

/** Limits on the words members type, in characters as a person counts them. */
export const TEXT_LIMITS = {
  name: { min: 3, max: 120 },
  // Short forms such as UI (University of Ibadan) have two letters.
  shortForm: { min: 2, max: 120 },
  town: { min: 2, max: 60 },
  landmark: { min: 2, max: 80 },
  // Who is who (docs/adr/0051): "Ada Nwosu", "Chi-Chi"; "SS3B, Blue House", "Mechanical Engineering".
  knownAs: { min: 2, max: 60 },
  classOrCourse: { min: 1, max: 60 },
} as const

/**
 * The slug part of a school's address: its name and town, lower case, dashes between
 * words, at most 70 characters. A name that ends with its town, or with a part of a
 * town written "Yaba, Lagos", leaves the town out ("Federal Government College, Enugu"
 * in Enugu is federal-government-college-enugu).
 */
export function slugBaseOf(name: string, town: string): string {
  const wordsOf = (text: string) =>
    text
      .normalize('NFKD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .replace(/&/g, ' and ')
      .replace(/['’`]/g, '')
      .split(/[^a-z0-9]+/)
      .filter(Boolean)
  const nameWords = wordsOf(name)
  const endsWith = (part: string[]) => part.length > 0 && nameWords.slice(-part.length).join(' ') === part.join(' ')
  const saysTown = [town, ...town.split(',')].some((part) => endsWith(wordsOf(part)))
  const words = saysTown ? nameWords : [...nameWords, ...wordsOf(town)]
  let slug = ''
  for (const word of words) {
    const next = slug ? `${slug}-${word}` : word
    if (next.length > 70) break
    slug = next
  }
  return slug || 'school'
}
