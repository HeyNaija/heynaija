import type { FlagKey } from '../flags/registry.js'
import constitution from './sources/constitution.json' with { type: 'json' }
import countryStudy from './sources/country-study.json' with { type: 'json' }
import electoralAct from './sources/electoral-act-2026.json' with { type: 'json' }

/**
 * Keke's sources (docs/adr/0032): real documents, kept section by section, that
 * Keke may quote. A source is in the repository, so a change to its words is a
 * change a person reviews. `sources/README.md` says where each copy came from and
 * how it was checked.
 *
 * A unit is the smallest part Keke names: a section of a law, one part of a
 * schedule, or what a history has under one of its headings.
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
  /** What the unit holds beyond its own title: its paragraphs' titles, each oath's heading, or a few words of ours. For choosing where to look, never shown to members. */
  topics?: string[]
  /** A point people still dispute: words fought over in court, or who was to blame. Keke never says who is right. */
  contested?: string
  /**
   * A history: words of the unit that are wrong, or unfair to a person or a people.
   * Keke never reads, quotes or repeats a sentence with any of them in it. Where we can
   * show what is right, that and where we read it: the section's page says so.
   */
  avoid?: { words: string; right?: string; from?: string }[]
  /** An Act passed after the edition replaced the whole unit. */
  replacedBy?: { act: string; assented: string }
}

export type Source = {
  id: string
  /** Short for the source in a unit's id, so section 60 of two laws can be told apart: "C" in "C:60". */
  key: string
  /** On before Keke may quote it, besides `kekeSources`, which stands for them all. */
  flag: FlagKey
  /**
   * A law has one official text. A history is somebody's account, so an answer
   * from one says whose, in our words (`speaker`), and is asked for by other rules.
   */
  kind: 'law' | 'history'
  /** A history: who is speaking, as a sentence names them. */
  speaker?: string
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

/** A source's file holds the document and where it came from; how Keke uses it is said here. */
const source = (file: unknown, use: Pick<Source, 'key' | 'flag' | 'kind'>): Source => ({ ...(file as Omit<Source, 'key' | 'flag' | 'kind'>), ...use })

export const SOURCES: readonly Source[] = [
  source(constitution, { key: 'C', flag: 'kekeSources', kind: 'law' }),
  source(electoralAct, { key: 'E', flag: 'kekeElectoralAct', kind: 'law' }),
  source(countryStudy, { key: 'H', flag: 'kekeHistory', kind: 'history' }),
]

export type SourceSummary = Omit<Source, 'units' | 'sha256' | 'name' | 'key' | 'flag'> & { units: number }
export type UnitLink = Pick<SourceUnit, 'slug' | 'ref' | 'cite' | 'title' | 'group'>

export const sourceById = (sources: readonly Source[], id: string): Source | null => sources.find((s) => s.id === id.toLowerCase()) ?? null

/** A unit by its slug, in any case ("254c" finds 254C). */
export function unitBySlug(source: Source, slug: string): SourceUnit | null {
  const wanted = slug.trim().toLowerCase()
  return source.units.find((u) => u.slug.toLowerCase() === wanted) ?? null
}

/** A unit and the source it is in. */
export type SourcePart = { source: Source; unit: SourceUnit }

/** The id a model is given for a unit, and gives back: "C:134", "E:60". */
export const partId = ({ source, unit }: SourcePart) => `${source.key}:${unit.slug}`

/**
 * The unit an id names, in any case, whatever follows a bar. A number without
 * its source's key counts only when a single source has it: section 60 of which
 * law is never guessed.
 */
export function partById(sources: readonly Source[], id: string): SourcePart | null {
  // A model sometimes puts the source's own id in front: "electoral-act-2026/E:60".
  const wanted = id.split('|')[0]!.split('/').at(-1)!.trim()
  const colon = wanted.indexOf(':')
  const key = colon < 0 ? null : wanted.slice(0, colon).trim().toLowerCase()
  const slug = wanted.slice(colon + 1)
  const parts = sources
    .filter((s) => key === null || s.key.toLowerCase() === key)
    .flatMap((s) => {
      const unit = unitBySlug(s, slug)
      return unit ? [{ source: s, unit }] : []
    })
  return parts.length === 1 ? parts[0]! : null
}

export const summary = (source: Source): SourceSummary => ({
  id: source.id,
  kind: source.kind,
  ...(source.speaker ? { speaker: source.speaker } : {}),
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
 * `id | title`, under the heading it sits beneath, with what else the unit
 * holds where its title does not say (the Seventh Schedule's oaths, a paragraph
 * on railways under "Industrial, commercial and agricultural development").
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
    lines.push(`${partId({ source, unit: u })} | ${u.title}${u.topics?.length ? ` (holds: ${u.topics.join('; ')})` : ''}`)
  }
  return lines.join('\n')
}

/** Shortest and longest quotation Keke posts, in characters. Shorter proves nothing; longer crowds out the answer. */
/** Stands where sentences Keke must not pass on were taken out of what a model reads. */
export const LEFT_OUT = '[…]'

/** Where a sentence ends: a full stop and what closes it, then a capital. Not after an initial, a title or "B.C.". */
const SENTENCE_END = /(?<!\b(?:[A-Z]|Dr|Mr|Mrs|St|Lt|Col|Gen|Maj|Sir|No|ca))[.!?]["”’)]*\s+(?=["“(]?[A-Z])|\n/g

/**
 * A unit's words as Keke may use them: whole, or in pieces, where each sentence
 * that has words from `avoid` in it is taken out. The whole sentence goes, because
 * what is left of one can come to mean something else. A model is shown only these
 * pieces, so it cannot repeat what was taken out, and a quotation must sit inside one.
 */
export function usablePieces(unit: Pick<SourceUnit, 'text' | 'avoid'>): string[] {
  if (!unit.avoid?.length) return [unit.text]
  const pieces: string[] = []
  let piece = ''
  let from = 0
  for (const end of [...[...unit.text.matchAll(SENTENCE_END)].map((m) => m.index + m[0].length), unit.text.length]) {
    const sentence = unit.text.slice(from, end)
    from = end
    if (!unit.avoid.some((a) => sentence.includes(a.words))) piece += sentence
    else {
      if (piece.trim()) pieces.push(piece.trim())
      piece = ''
    }
  }
  if (piece.trim()) pieces.push(piece.trim())
  return pieces
}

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
  const passage = passageIn(text, quote)
  return passage && passage.length >= QUOTE_MIN && passage.length <= QUOTE_MAX ? passage : null
}

/** The same search, for a passage of any length. */
export function passageIn(text: string, quote: string): string | null {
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
  return text.slice(start, end).replace(/\s+/g, ' ').trim().replace(/[,;:]$/, '')
}
