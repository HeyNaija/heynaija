import constitution from './sources/constitution.json' with { type: 'json' }

/**
 * Keke's sources (docs/adr/0032): real documents, kept section by section, that
 * Keke may quote. A source is in the repository, so a change to its words is a
 * change a person reviews. `sources/README.md` says where each copy came from and
 * how it was checked.
 *
 * A unit is the smallest part Keke names: a section, or one part of a schedule.
 * Its `text` is the document's own words and nothing else: titles, headings and
 * amendment notes are kept beside it.
 */
export type SourceUnit = {
  /** As the document numbers it: "134", "254C", "Schedule 3, Part I, F". */
  ref: string
  /** The same, safe in an address: "134", "254C", "schedule-3-part-i-f". */
  slug: string
  /** How a citation names it after the document's title: "section 134", "the Third Schedule, Part I, F". */
  cite: string
  title: string
  /** Where it sits, outermost first: chapter, part, heading. */
  group: string[]
  text: string
  /** The edition's own notes of which Act changed what. */
  notes: string[]
  /** How many slips in the edition were corrected here, against the amending Act or the 1999 print. */
  corrected: number
  /** Schedules: the title the edition prints for a numbered paragraph. */
  paragraphTitles?: Record<string, string>
  /** What the unit holds beyond its own title: its paragraphs' titles, or each oath's heading. For choosing where to look. */
  topics?: string[]
  /** An Act passed after the edition replaced the whole unit. */
  replacedBy?: { act: string; assented: string }
}

export type Source = {
  id: string
  title: string
  /** How a sentence names it: "the Constitution". */
  name: string
  edition: string
  /** Where the edition's file was taken from, and when. */
  from: string
  retrieved: string
  sha256: string
  /** Who compared this copy with the originals, and when. Null until a person has. */
  checked: { by: string; on: string } | null
  /** Parts of the document this copy leaves out. */
  omitted: string[]
  units: SourceUnit[]
}

export const SOURCES: readonly Source[] = [constitution as unknown as Source]

export type SourceSummary = Omit<Source, 'units' | 'sha256' | 'name'> & { units: number }
export type UnitLink = Pick<SourceUnit, 'slug' | 'ref' | 'cite' | 'title' | 'group'>

export const sourceById = (id: string): Source | null => SOURCES.find((s) => s.id === id.toLowerCase()) ?? null

/** A unit by its slug, in any case ("254c" finds 254C). */
export function unitBySlug(source: Source, slug: string): SourceUnit | null {
  const wanted = slug.trim().toLowerCase()
  return source.units.find((u) => u.slug.toLowerCase() === wanted) ?? null
}

export const summary = (source: Source): SourceSummary => ({
  id: source.id,
  title: source.title,
  edition: source.edition,
  from: source.from,
  retrieved: source.retrieved,
  checked: source.checked,
  omitted: source.omitted,
  units: source.units.length,
})

export const unitLink = (u: SourceUnit): UnitLink => ({ slug: u.slug, ref: u.ref, cite: u.cite, title: u.title, group: u.group })

/** A unit with the ones before and after it, for its page. */
export function unitWithNeighbours(source: Source, slug: string): { unit: SourceUnit; prev: UnitLink | null; next: UnitLink | null } | null {
  const unit = unitBySlug(source, slug)
  if (!unit) return null
  const at = source.units.indexOf(unit)
  const [prev, next] = [source.units[at - 1], source.units[at + 1]]
  return { unit, prev: prev ? unitLink(prev) : null, next: next ? unitLink(next) : null }
}

/**
 * A source's contents as the model's first step reads them: one line a unit,
 * `slug | title`, under the heading it sits beneath, with what else the unit
 * holds where its title does not say (the Seventh Schedule's oaths, a paragraph
 * on railways under "Industrial, commercial and agricultural development").
 * With the first step's instructions, about 9,400 tokens as Claude Haiku counts
 * them.
 */
export function contentsList(source: Source): string {
  const lines: string[] = []
  let under = ''
  for (const u of source.units) {
    const group = u.group.join(' > ')
    if (group !== under) {
      under = group
      if (group) lines.push(`# ${group}`)
    }
    lines.push(`${u.slug} | ${u.title}${u.topics?.length ? ` (holds: ${u.topics.join('; ')})` : ''}`)
  }
  return lines.join('\n')
}

/** Shortest and longest quotation Keke posts, in characters. Shorter proves nothing; longer crowds out the answer. */
export const QUOTE_MIN = 30
export const QUOTE_MAX = 300

const isWordChar = (c: string) => /[\p{L}\p{N}]/u.test(c)

/**
 * The quotation check. Finds `quote` in `text` by its letters and digits alone,
 * so spacing, line breaks, punctuation, capitals and the style of a quotation
 * mark never matter, and returns the passage as `text` itself has it. Null when
 * the words are not there in that order, or the passage is too short or too
 * long to post. What Keke posts is therefore always the source's own words.
 */
export function locateQuote(text: string, quote: string): string | null {
  const letters: string[] = []
  const at: number[] = []
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!
    if (isWordChar(c)) {
      letters.push(c.toLowerCase())
      at.push(i)
    }
  }
  const wanted = [...quote].filter(isWordChar).map((c) => c.toLowerCase()).join('')
  if (!wanted) return null
  const found = letters.join('').indexOf(wanted)
  if (found < 0) return null
  // The words must start and end on whole words of the text.
  let start = at[found]!
  let end = at[found + wanted.length - 1]! + 1
  if ((start > 0 && isWordChar(text[start - 1]!)) || (end < text.length && isWordChar(text[end]!))) return null
  // An opening bracket or quotation mark just before, and closing punctuation just after, belong to the passage.
  if (start > 0 && /[(“‘"']/.test(text[start - 1]!)) start -= 1
  while (end < text.length && /[)”’"'.,;:]/.test(text[end]!)) end += 1
  const passage = text.slice(start, end).replace(/\s+/g, ' ').trim().replace(/[,;:]$/, '')
  return passage.length >= QUOTE_MIN && passage.length <= QUOTE_MAX ? passage : null
}
