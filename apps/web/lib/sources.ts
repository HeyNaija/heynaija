// Keke's sources (/sources): the documents Keke quotes, kept section by section by
// the API (apps/api/src/keke/sources.ts). Nothing here makes a request, so
// tests/sources.test.mjs can load it in plain Node; lib/api.ts fetches.

/** A source as the list and every page of it describe it. */
export type SourceSummary = {
  id: string
  /** A law's text, or somebody's account of the past. An API from before histories does not say: a law. */
  kind?: 'law' | 'history'
  /** A history: whose account it is, such as "a 1991 study by the US Library of Congress". */
  speaker?: string
  title: string
  /** One or two sentences naming the edition this copy was made from. */
  edition: string
  /** The address of the edition: a PDF for a law, a web page for a history. */
  from: string
  /** The day the edition's file was taken, as YYYY-MM-DD. */
  retrieved: string
  /** Who compared this copy with the originals, and when. Null until a person has. */
  checked: { by: string; on: string } | null
  /** Parts of the document this copy leaves out, such as "First Schedule". */
  omitted: string[]
  /** How many units (sections, schedule parts) it has. */
  units: number
}

/** A unit as a link names it: "134" (`ref`), "section 134" (`cite`), its title, and where it sits, outermost first. */
export type UnitLink = { slug: string; ref: string; cite: string; title: string; group: string[] }

export type Unit = UnitLink & {
  /** The document's own words, one paragraph a line. */
  text: string
  /** A law: the edition's notes of which Act changed what, each in square brackets. A history: our notes on the copy. */
  notes: string[]
  /** Schedules: the title the edition prints for a numbered paragraph, by its number. */
  paragraphTitles?: Record<string, string>
  /** How many slips in the edition were corrected in this unit. */
  corrected: number
  /** A history: words Keke never repeats, being wrong or unfair. With what is right and where we read it, if we can show it. */
  avoid?: { words: string; right?: string; from?: string }[]
  /** Points people still dispute, which Keke does not answer: "who was right or to blame, …". */
  contested?: string
  /** An Act passed after the edition replaced the whole unit. `assented` is YYYY-MM-DD. */
  replacedBy?: { act: string; assented: string }
}

export type SourceContents = SourceSummary & { contents: UnitLink[] }
export type UnitPage = { source: SourceSummary; unit: Unit; prev: UnitLink | null; next: UnitLink | null }

/**
 * What a source's id or a unit's slug may look like in an address: letters, digits
 * and hyphens ("constitution", "254C", "schedule-3-part-i-f"). Anything else is
 * not found without asking the API, so "..", slashes and the like never reach it.
 */
export const isSourceParam = (value: string) => /^[A-Za-z0-9][A-Za-z0-9-]{0,99}$/.test(value)

export const sourceHref = (id: string) => `/sources/${id}`
export const unitHref = (id: string, slug: string) => `/sources/${id}/${slug}`

// The API's answers are checked before a page is built from them: a page of the
// law is never shown from an answer it does not understand.
const isString = (v: unknown): v is string => typeof v === 'string'
const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every(isString)
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null

export function isSourceSummary(v: unknown): v is SourceSummary {
  if (!isObject(v)) return false
  const checked = v.checked
  return (
    [v.id, v.title, v.edition, v.from, v.retrieved].every(isString) &&
    isSourceParam(v.id as string) &&
    (v.kind === undefined || v.kind === 'law' || v.kind === 'history') &&
    (v.speaker === undefined || isString(v.speaker)) &&
    (checked === null || (isObject(checked) && isString(checked.by) && isString(checked.on))) &&
    isStrings(v.omitted) &&
    typeof v.units === 'number'
  )
}

export function isUnitLink(v: unknown): v is UnitLink {
  return isObject(v) && [v.slug, v.ref, v.cite, v.title].every(isString) && isSourceParam(v.slug as string) && isStrings(v.group)
}

const isAvoided = (v: unknown) =>
  isObject(v) && isString(v.words) && (v.right === undefined || isString(v.right)) && (v.from === undefined || (isString(v.from) && URL.canParse(v.from)))

export function isUnit(v: unknown): v is Unit {
  if (!isUnitLink(v)) return false
  const u = v as Record<string, unknown>
  const titles = u.paragraphTitles
  const replaced = u.replacedBy
  return (
    isString(u.text) &&
    isStrings(u.notes) &&
    typeof u.corrected === 'number' &&
    (u.contested === undefined || isString(u.contested)) &&
    (u.avoid === undefined || (Array.isArray(u.avoid) && u.avoid.every(isAvoided))) &&
    (titles === undefined || (isObject(titles) && Object.values(titles).every(isString))) &&
    (replaced === undefined || (isObject(replaced) && isString(replaced.act) && isString(replaced.assented)))
  )
}

export const isSourceContents = (v: unknown): v is SourceContents =>
  isSourceSummary(v) && Array.isArray((v as Record<string, unknown>).contents) && ((v as Record<string, unknown>).contents as unknown[]).every(isUnitLink)

export function isUnitPage(v: unknown): v is UnitPage {
  if (!isObject(v)) return false
  const neighbour = (n: unknown) => n === null || isUnitLink(n)
  return isSourceSummary(v.source) && isUnit(v.unit) && neighbour(v.prev) && neighbour(v.next)
}

/** A history's section is cited by its title in quotation marks (“Civil War”); a law's by its number. */
const citedByTitle = (cite: string) => cite.startsWith('“')

/** "section 134" → "Section 134"; "the Third Schedule, Part I, F" → "Third Schedule, Part I, F". */
function citeAsName(cite: string): string {
  const bare = cite.replace(/^the\s+/i, '')
  return bare.charAt(0).toUpperCase() + bare.slice(1)
}

/**
 * A unit's heading: "Section 134: Election: two or more Presidential candidates",
 * "Third Schedule, Part I, F: Independent National Electoral Commission", or just
 * "Preamble" where the title and the name are the same. A history's is its title.
 */
export function unitHeading(unit: Pick<UnitLink, 'cite' | 'title'>): string {
  if (citedByTitle(unit.cite)) return unit.title
  const name = citeAsName(unit.cite)
  if (!unit.title || unit.title.toLowerCase() === name.toLowerCase()) return name
  return `${name}: ${unit.title}`
}

/** A unit's line in the contents: "134. Election: two or more Presidential candidates"; a schedule part as its heading. */
export function unitLine(unit: Pick<UnitLink, 'ref' | 'cite' | 'title'>): string {
  return /^\d/.test(unit.ref) ? `${unit.ref}. ${unit.title}` : unitHeading(unit)
}

/** What a unit is called in a sentence: "this section", or "this part" for a schedule part or the Preamble. */
export const unitKind = (unit: Pick<UnitLink, 'cite'>) => (/^section\s/i.test(unit.cite) || citedByTitle(unit.cite) ? 'section' : 'part')

/** An address fragment for a heading or a group: "Chapter VI: The Executive" → "chapter-vi-the-executive". */
export function anchorFor(path: string[]): string {
  return path.join(' ').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'part'
}

/** A heading of the contents (a chapter, a part, a heading inside a part) and what it holds, in the document's order. */
export type ContentsGroup = { title: string; id: string; items: ContentsItem[] }
export type ContentsItem = { unit: UnitLink } | { group: ContentsGroup }

/**
 * The contents as the document is laid out: each unit under its chapter, part and
 * heading, in order. A unit that comes after a sub-part but sits in the part above
 * it (the Second Schedule's Part III after its Part II) goes back to that level.
 * Each group's `id` is `anchorFor` its path, which a unit's page links to; should
 * a path come round again further on, that second group gets "-2".
 */
export function contentsTree(units: UnitLink[]): ContentsItem[] {
  const root: ContentsItem[] = []
  const ids = new Set<string>()
  for (const unit of units) {
    let items = root
    for (let depth = 0; depth < unit.group.length; depth++) {
      const title = unit.group[depth]
      const last = items.at(-1)
      if (last && 'group' in last && last.group.title === title) {
        items = last.group.items
      } else {
        const base = anchorFor(unit.group.slice(0, depth + 1))
        let id = base
        for (let n = 2; ids.has(id); n++) id = `${base}-${n}`
        ids.add(id)
        const group: ContentsGroup = { title, id, items: [] }
        items.push({ group })
        items = group.items
      }
    }
    items.push({ unit })
  }
  return root
}

/** How far a line of the text is set in, by the kind of label it starts with: "(1)" none, "(a)" one step, "(i)" two. */
export type TextLine = { text: string; level: 0 | 1 | 2; title?: string }

// "(1) …", "(1A) …" and "14. (1) …": a subsection, or a paragraph of a schedule and its first sub-paragraph.
const SUBSECTION = /^(?:\d+[A-Z]*\.\s*)?\(\d+[A-Za-z]*\)(?:\s|$)/
// "14. …": a numbered paragraph of a schedule, or an item of a list.
const PARAGRAPH = /^(\d+[A-Z]*)\.(?:\s|$)/
// "(a) …", "(cc) …", "(iv) …", "(via) …".
const LETTERED = /^\(([a-z]{1,5})\)(?:\s|$)/
const ROMAN = /^(?=[ivx])x{0,3}(?:ix|iv|v?i{0,3})$/
// The letters that are also numerals, and the letter each follows in a lettered list.
const AMBIGUOUS: Record<string, { before: string; after: string; roman: string }> = {
  i: { before: 'h', after: 'j', roman: 'ii' },
  v: { before: 'u', after: 'w', roman: 'vi' },
  x: { before: 'w', after: 'y', roman: 'xi' },
}

/** "(iv)" and "(via)", which the edition uses for an item put in between (vi) and (vii). */
const isNumeral = (label: string) => ROMAN.test(label) || (label.length > 2 && /[ab]$/.test(label) && ROMAN.test(label.slice(0, -1)))

/**
 * The text, one entry a line, each line exactly as it is (nothing is trimmed,
 * joined or changed), with how far it is set in and, in a schedule, the title the
 * edition prints above a numbered paragraph.
 *
 * "(i)", "(v)" and "(x)" are letters in a long lettered list and numerals in a
 * list under a letter: a letter when the next label says so ("(j)") or, failing
 * that, when the letter before it was "(h)". Any line without a label, such as
 * "Provided that …", is not set in: when in doubt, no indent.
 */
export function textLines(text: string, paragraphTitles: Record<string, string> = {}): TextLine[] {
  const lines = text.split('\n')
  const labels = lines.map((line) => (SUBSECTION.test(line) || PARAGRAPH.test(line) ? '#' : (LETTERED.exec(line)?.[1] ?? null)))
  const titled = new Set<string>()
  let letter: string | null = null

  return lines.map((line, at) => {
    const label = labels[at]
    let level: TextLine['level'] = 0
    if (label === '#') {
      letter = null
    } else if (label) {
      let numeral = isNumeral(label)
      const ambiguous = Object.hasOwn(AMBIGUOUS, label) ? AMBIGUOUS[label] : undefined
      if (ambiguous) {
        const next = labels.slice(at + 1).find((l) => l !== null)
        numeral = next === ambiguous.roman ? true : next === ambiguous.after ? false : letter !== ambiguous.before
      }
      if (numeral) {
        level = 2
      } else {
        level = 1
        letter = label
      }
    }

    const number = PARAGRAPH.exec(line)?.[1]
    const title = number && !titled.has(number) && Object.hasOwn(paragraphTitles, number) ? paragraphTitles[number] : undefined
    if (title && number) titled.add(number)
    return title ? { text: line, level, title } : { text: line, level }
  })
}

/** An edition's note without its square brackets: "[Section 134 (4) is altered by … Act 2017]" → "Section 134 (4) is altered by … Act 2017". */
export function noteText(note: string): string {
  const trimmed = note.trim()
  const match = /^\[([\s\S]*)\]([.;,]?)$/.exec(trimmed)
  return match ? `${match[1].trim()}${match[2]}` : trimmed
}

const DAY = new Intl.DateTimeFormat('en-NG', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })

/** "2026-11-29" → "29 November 2026". Anything that is not such a day is given back as it came. */
export function calendarDay(day: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day)
  if (!match) return day
  const at = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])))
  return Number.isNaN(at.getTime()) ? day : DAY.format(at)
}

/** What a link out calls the site it leads to: "Wikipedia", or the address without "www.". */
export const siteName = (url: string) => {
  const host = new URL(url).hostname.replace(/^www\./, '')
  return host === 'wikipedia.org' || host.endsWith('.wikipedia.org') ? 'Wikipedia' : host
}

/** "1 slip", "3 slips". */
export const slips = (n: number) => `${n} ${n === 1 ? 'slip' : 'slips'}`
