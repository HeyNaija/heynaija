import data from '../content/promise-book.json' with { type: 'json' }

// The Promise Book (promise-book-plan.md): a shelf of leader pages, one per
// president since 1979, and one table of military handover pledges, all from the
// one data file, content/promise-book.json, checked here when it loads. A missing
// field or a bad link stops the build. Each entry is a story posted by
// @promisebook from /mod; the file holds the drafted first post and, once posted,
// the story's ID. Every change to a page goes through a pull request.
//
// HeyNaija only quotes and cites. It never rates a promise: no "kept" or
// "broken" in its own voice, no score, no photo, no adjectives.

/** A document, an article or a page an entry or a page relies on. */
export type Source = {
  title: string
  /** Who published it: an outlet, a site, an agency. */
  publisher: string
  /** When it was published or given: YYYY-MM-DD, YYYY-MM or YYYY. */
  date?: string
  url: string
  /** A Wayback Machine (or archive.today) copy, where the original might vanish or has. */
  archive?: string
  /** A plain note, such as "The original link returns 404." */
  note?: string
}

/** One promise: a story's first post, as drafted, and the story once posted. */
export type Entry = {
  /** Unique on its page: small letters, numbers and hyphens. */
  id: string
  /** The first line of the post, such as "Promise: 6,000 MW by December 2009". */
  label: string
  /** When the promise was made: YYYY-MM-DD, YYYY-MM or YYYY. */
  promised: string
  /** Where, such as "Inaugural address, Eagle Square, Abuja". */
  occasion: string
  /** The first post as it will be posted: at most 1,000 characters, the label first, a source link in it. */
  text: string
  /** The story's ID once @promisebook has posted it; null until then. */
  post: string | null
  /** Only when the promise itself is disputed: "Disputed: [who] says [what], [date]." */
  disputed?: string
}

/** One tracker's own headline figure, or the government's own claim beside them. */
export type TrackerLine = {
  /** Whose words: "Africa Check", "Power Minister Lanre Babalola". */
  who: string
  side: 'tracker' | 'government'
  /** What they said, attributed, with their own labels in quotation marks. */
  said: string
  source: Source
}

/** A claim that fact-checkers found was never promised. Never an entry. */
export type NotPromised = { claim: string; finding: string; source: Source }

export type Leader = {
  /** Its address: /promises/<slug>. */
  slug: string
  name: string
  office: string
  /** First and last day in office: YYYY-MM-DD. A leader still in office has no page (see SITTING). */
  from: string
  to: string
  /** How they came to office, in one plain sentence. */
  came: string
  /** The day two people last checked every link and quote; null for a draft, which production never shows. */
  checked: string | null
  documents: Source[]
  /** How entries were chosen: the rule as applied here, a paragraph each. */
  selection: string[]
  /** The size of the pool, in one sentence: how many promises the documents hold, and how many are entries. */
  pool: string
  entries: Entry[]
  trackers: TrackerLine[]
  /** Said when there are no trackers, such as "No tracker followed his promises; Africa Check began in 2012." */
  trackersNote?: string
  notPromised: NotPromised[]
  /** What could not be found: missing documents and outcome sources, in plain words. */
  notFound: string[]
}

export type MilitaryRow = {
  ruler: string
  /** Years in power, such as "1966–1975". */
  held: string
  /** The pledge, attributed, quoting short words where the source gives them. */
  pledge: string
  /** What happened, as the sources date it. */
  outcome: string
  sources: Source[]
}

export type Military = {
  checked: string | null
  intro: string[]
  rows: MilitaryRow[]
  documents: Source[]
  notFound: string[]
  /** The one story for corrections to the table, once posted. */
  post: string | null
}

/** A correction, logged on the method page as well as posted as an update. */
export type Correction = { date: string; page: string; text: string }

export type PromiseBook = {
  schemaVersion: 1
  /** The method page, /about/promises: when it was last checked, or null. */
  method: { checked: string | null }
  corrections: Correction[]
  leaders: Leader[]
  military: Military
}

/** An entry's story, as the API gives it: when it was posted and its latest update. */
export type EntryStory = { id: string; postedAt: string; updates: number; lastUpdateAt: string | null }

/**
 * What the API says (GET /v1/promise-book): whether the pages are open (the
 * promiseBook flag), whether pages not yet checked may show (everywhere but
 * production), and each entry's story. Closed when the API cannot say.
 */
export type PromiseBookSignal = { open: boolean; drafts: boolean; entries: EntryStory[] }

export const CLOSED: PromiseBookSignal = { open: false, drafts: false, entries: [] }

/** The address of the military table, among the leaders' pages. */
export const MILITARY_SLUG = 'military'

/**
 * The sitting President's page is held until INEC declares the result of the
 * presidential election (the owner's decision, 17 December 2026), so the file
 * may not hold it, as a draft or otherwise.
 */
export const SITTING = ['tinubu'] as const

/** An entry's first post, like any post: at most this many characters. */
export const ENTRY_MAX = 1000

/**
 * Words that give a verdict. In HeyNaija's own words they never appear: only
 * inside quotation marks, as someone else's.
 */
const VERDICT = /\b(kept|broken|broke|fulfil+ed|unfulfil+ed|failed|failure|achieved|delivered)\b/i

const segmenter = new Intl.Segmenter()
const graphemes = (text: string) => [...segmenter.segment(text)].length

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const DAY = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/

/** A date as the file writes it (YYYY-MM-DD, YYYY-MM or YYYY), or null if it is not one. */
function partsOf(date: string): { year: number; month?: number; day?: number } | null {
  const m = DAY.exec(date)
  if (!m) return null
  const year = Number(m[1])
  const month = m[2] === undefined ? undefined : Number(m[2])
  const day = m[3] === undefined ? undefined : Number(m[3])
  if (month !== undefined && (month < 1 || month > 12)) return null
  if (day !== undefined) {
    const at = new Date(Date.UTC(year, month! - 1, day))
    if (at.getUTCMonth() !== month! - 1 || at.getUTCDate() !== day) return null
  }
  return { year, month, day }
}

/** "29 May 2007", "May 2007" or "2007". */
export function formatDate(date: string): string {
  const parts = partsOf(date)
  if (!parts) return date
  const { year, month, day } = parts
  if (month === undefined) return String(year)
  return day === undefined ? `${MONTHS[month - 1]} ${year}` : `${day} ${MONTHS[month - 1]} ${year}`
}

/** "2007–2010", or one year for a term within it. */
export function yearsOf(leader: Pick<Leader, 'from' | 'to'>): string {
  const from = leader.from.slice(0, 4)
  const to = leader.to.slice(0, 4)
  return from === to ? from : `${from}–${to}`
}

/** A day the API gives (an ISO time) as a Nigerian calendar day: "3 January 2027". */
export function nigerianDay(iso: string): string {
  return new Date(iso).toLocaleDateString('en-GB', { timeZone: 'Africa/Lagos', day: 'numeric', month: 'long', year: 'numeric' })
}

/** Text with what is quoted taken out, so only HeyNaija's own words are left. */
export function ownWords(text: string): string {
  return text.replace(/“[^”]*”/g, ' ').replace(/"[^"]*"/g, ' ').replace(/‘[^’]*’/g, ' ')
}

const isWebAddress = (url: unknown): url is string => {
  if (typeof url !== 'string' || url.trim() !== url || !url) return false
  try {
    const parsed = new URL(url)
    return (parsed.protocol === 'https:' || parsed.protocol === 'http:') && parsed.hostname.includes('.')
  } catch {
    return false
  }
}

const isArchive = (url: unknown): url is string =>
  isWebAddress(url) && /^(web\.archive\.org|archive\.(ph|today|is))$/.test(new URL(url).hostname)

/** The file, checked: the generator of nothing, but the website and its tests reject an invalid one. */
export function validatePromiseBook(value: unknown): PromiseBook {
  const fail = (message: string): never => {
    throw new Error(`Invalid Promise Book (content/promise-book.json): ${message}`)
  }
  const object = (item: unknown): item is Record<string, unknown> => typeof item === 'object' && item !== null && !Array.isArray(item)
  const nonempty = (item: unknown): item is string => typeof item === 'string' && item.trim().length > 0 && item.trim() === item
  const only = (item: Record<string, unknown>, keys: string[], where: string) => {
    const extra = Object.keys(item).find((key) => !keys.includes(key))
    if (extra) fail(`${where}: unknown field ${extra}`)
  }
  const date = (item: unknown, where: string, full = false) => {
    if (typeof item !== 'string' || !partsOf(item) || (full && !/^\d{4}-\d{2}-\d{2}$/.test(item))) fail(`${where}: expected a date (${full ? 'YYYY-MM-DD' : 'YYYY-MM-DD, YYYY-MM or YYYY'})`)
  }
  const checked = (item: unknown, where: string) => {
    if (item !== null) date(item, `${where}.checked`, true)
  }
  const strings = (item: unknown, where: string, allowEmpty = true) => {
    if (!Array.isArray(item) || !item.every(nonempty) || (!allowEmpty && item.length === 0)) fail(`${where}: expected a list of lines`)
  }
  const plain = (text: string, where: string) => {
    const verdict = VERDICT.exec(ownWords(text))
    if (verdict) fail(`${where}: "${verdict[0]}" gives a verdict in HeyNaija's own words; quote whoever said it, or leave it out`)
  }
  const source = (item: unknown, where: string) => {
    if (!object(item)) return fail(`${where}: expected a source`)
    only(item, ['title', 'publisher', 'date', 'url', 'archive', 'note'], where)
    for (const field of ['title', 'publisher']) if (!nonempty(item[field])) fail(`${where}: missing ${field}`)
    if (item.date !== undefined) date(item.date, `${where}.date`)
    if (!isWebAddress(item.url)) fail(`${where}: bad link ${String(item.url)}`)
    if (item.archive !== undefined && !isArchive(item.archive)) fail(`${where}: the archive copy must be on web.archive.org or archive.today, not ${String(item.archive)}`)
    if (item.note !== undefined && !nonempty(item.note)) fail(`${where}: empty note`)
  }
  const sources = (item: unknown, where: string, allowEmpty = false) => {
    if (!Array.isArray(item) || (!allowEmpty && item.length === 0)) return fail(`${where}: expected a list of sources`)
    item.forEach((s, i) => source(s, `${where}[${i}]`))
  }
  const story = (item: unknown, where: string) => {
    if (item !== null && (typeof item !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(item))) fail(`${where}: expected a post ID or null`)
  }

  if (!object(value) || value.schemaVersion !== 1) return fail('expected schemaVersion 1')
  only(value, ['schemaVersion', 'method', 'corrections', 'leaders', 'military'], 'file')

  if (!object(value.method)) return fail('expected method')
  only(value.method, ['checked'], 'method')
  checked(value.method.checked, 'method')

  if (!Array.isArray(value.corrections)) return fail('expected corrections')
  value.corrections.forEach((c, i) => {
    if (!object(c)) return fail(`corrections[${i}]: expected a correction`)
    only(c, ['date', 'page', 'text'], `corrections[${i}]`)
    date(c.date, `corrections[${i}].date`, true)
    if (!nonempty(c.page) || !nonempty(c.text)) fail(`corrections[${i}]: missing page or text`)
  })

  if (!Array.isArray(value.leaders)) return fail('expected leaders')
  const slugs = new Set<string>()
  const posts = new Set<string>()
  const ownPost = (item: unknown, where: string) => {
    story(item, where)
    if (typeof item === 'string') {
      if (posts.has(item)) fail(`${where}: the post ${item} is used twice`)
      posts.add(item)
    }
  }
  for (const [i, leader] of value.leaders.entries()) {
    const at = `leaders[${i}]`
    if (!object(leader)) return fail(`${at}: expected a leader`)
    only(leader, ['slug', 'name', 'office', 'from', 'to', 'came', 'checked', 'documents', 'selection', 'pool', 'entries', 'trackers', 'trackersNote', 'notPromised', 'notFound'], at)
    const slug = leader.slug
    if (typeof slug !== 'string' || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(slug) || slugs.has(slug) || slug === MILITARY_SLUG) fail(`${at}: invalid or duplicate slug ${String(slug)}`)
    slugs.add(slug as string)
    const where = `leaders.${slug as string}`
    for (const field of ['name', 'office', 'came', 'pool']) if (!nonempty(leader[field])) fail(`${where}: missing ${field}`)
    if ((SITTING as readonly string[]).includes(slug as string) || SITTING.some((name) => (leader.name as string).toLowerCase().includes(name))) {
      fail(`${where}: the sitting President's page is held until INEC declares the presidential result`)
    }
    date(leader.from, `${where}.from`, true)
    if (typeof leader.to !== 'string') return fail(`${where}: a page is only for a leader who has left office (to)`)
    date(leader.to, `${where}.to`, true)
    if ((leader.to as string) < (leader.from as string)) fail(`${where}: leaves office before taking it`)
    checked(leader.checked, where)
    sources(leader.documents, `${where}.documents`)
    strings(leader.selection, `${where}.selection`, false)
    for (const [field, text] of [['came', leader.came], ['pool', leader.pool], ...(leader.selection as string[]).map((t) => ['selection', t])] as const) plain(text as string, `${where}.${field}`)

    if (!Array.isArray(leader.entries)) return fail(`${where}: expected entries`)
    const ids = new Set<string>()
    for (const [j, entry] of leader.entries.entries()) {
      const e = `${where}.entries[${j}]`
      if (!object(entry)) return fail(`${e}: expected an entry`)
      only(entry, ['id', 'label', 'promised', 'occasion', 'text', 'post', 'disputed'], e)
      if (typeof entry.id !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(entry.id) || ids.has(entry.id)) fail(`${e}: invalid or duplicate id ${String(entry.id)}`)
      ids.add(entry.id as string)
      for (const field of ['label', 'occasion', 'text']) if (!nonempty(entry[field])) fail(`${e}: missing ${field}`)
      date(entry.promised, `${e}.promised`)
      const text = entry.text as string
      if (graphemes(text) > ENTRY_MAX) fail(`${e}: the first post is ${graphemes(text)} characters; a post holds ${ENTRY_MAX}`)
      if (text.split('\n')[0] !== entry.label) fail(`${e}: the first post must start with its label on a line of its own`)
      if (!/https?:\/\/\S+/.test(text)) fail(`${e}: the first post needs its source link`)
      for (const url of text.match(/https?:\/\/[^\s)]+/g) ?? []) if (!isWebAddress(url.replace(/[.,;:]+$/, ''))) fail(`${e}: bad link ${url}`)
      if (entry.disputed !== undefined && (!nonempty(entry.disputed) || !(entry.disputed as string).startsWith('Disputed: '))) fail(`${e}: a status line reads "Disputed: [who] says [what], [date]."`)
      plain(entry.label as string, `${e}.label`)
      plain(text, `${e}.text`)
      ownPost(entry.post, `${e}.post`)
    }

    if (!Array.isArray(leader.trackers)) return fail(`${where}: expected trackers`)
    leader.trackers.forEach((t, j) => {
      const e = `${where}.trackers[${j}]`
      if (!object(t)) return fail(`${e}: expected a tracker line`)
      only(t, ['who', 'side', 'said', 'source'], e)
      if (!nonempty(t.who) || !nonempty(t.said)) fail(`${e}: missing who or said`)
      if (t.side !== 'tracker' && t.side !== 'government') fail(`${e}: side is tracker or government`)
      source(t.source, `${e}.source`)
    })
    if (leader.trackersNote !== undefined) {
      if (!nonempty(leader.trackersNote)) fail(`${where}: empty trackersNote`)
      plain(leader.trackersNote as string, `${where}.trackersNote`)
    }
    if (leader.trackers.length === 0 && leader.trackersNote === undefined) fail(`${where}: with no trackers, say so in trackersNote`)

    if (!Array.isArray(leader.notPromised)) return fail(`${where}: expected notPromised`)
    leader.notPromised.forEach((n, j) => {
      const e = `${where}.notPromised[${j}]`
      if (!object(n)) return fail(`${e}: expected a claim`)
      only(n, ['claim', 'finding', 'source'], e)
      if (!nonempty(n.claim) || !nonempty(n.finding)) fail(`${e}: missing claim or finding`)
      source(n.source, `${e}.source`)
    })
    strings(leader.notFound, `${where}.notFound`)
    for (const line of leader.notFound as string[]) plain(line, `${where}.notFound`)
  }

  const military = value.military
  if (!object(military)) return fail('expected military')
  only(military, ['checked', 'intro', 'rows', 'documents', 'notFound', 'post'], 'military')
  checked(military.checked, 'military')
  strings(military.intro, 'military.intro', false)
  for (const line of military.intro as string[]) plain(line, 'military.intro')
  sources(military.documents, 'military.documents')
  strings(military.notFound, 'military.notFound')
  ownPost(military.post, 'military.post')
  if (!Array.isArray(military.rows) || military.rows.length === 0) return fail('military: expected rows')
  military.rows.forEach((row, j) => {
    const e = `military.rows[${j}]`
    if (!object(row)) return fail(`${e}: expected a row`)
    only(row, ['ruler', 'held', 'pledge', 'outcome', 'sources'], e)
    for (const field of ['ruler', 'held', 'pledge', 'outcome']) if (!nonempty(row[field])) fail(`${e}: missing ${field}`)
    plain(row.pledge as string, `${e}.pledge`)
    plain(row.outcome as string, `${e}.outcome`)
    sources(row.sources, `${e}.sources`)
  })

  return value as unknown as PromiseBook
}

export const PROMISE_BOOK = validatePromiseBook(data)

/** Whether a page may be shown: the Promise Book open, and the page checked, or drafts allowed (not production). */
export const isShown = (page: { checked: string | null }, signal: PromiseBookSignal) => signal.open && (page.checked !== null || signal.drafts)

/** The leaders on the shelf, oldest first. */
export const shelf = (signal: PromiseBookSignal, book: PromiseBook = PROMISE_BOOK) =>
  book.leaders.filter((leader) => isShown(leader, signal)).sort((a, b) => a.from.localeCompare(b.from))

/** A leader's page by its address, if it may be shown. */
export const leaderPage = (slug: string, signal: PromiseBookSignal, book: PromiseBook = PROMISE_BOOK): Leader | null => {
  const leader = book.leaders.find((l) => l.slug === slug)
  return leader && isShown(leader, signal) ? leader : null
}

/**
 * Whether an address of the Promise Book is a page that may be shown now. The
 * proxy asks, before a page streams, so that anything else is a real 404, not a
 * "Nothing here" page sent with a 200 (proxy.ts).
 */
export function isPromisePage(pathname: string, signal: PromiseBookSignal, book: PromiseBook = PROMISE_BOOK): boolean {
  if (!signal.open) return false
  if (pathname === '/promises') return true
  if (pathname === '/about/promises') return isShown(book.method, signal)
  const slug = /^\/promises\/([a-z0-9-]+)$/.exec(pathname)?.[1]
  if (!slug) return false
  return slug === MILITARY_SLUG ? isShown(book.military, signal) : leaderPage(slug, signal, book) !== null
}

/** An entry's story, if it is posted and still there. */
export const storyOf = (post: string | null, signal: PromiseBookSignal): EntryStory | null =>
  post ? (signal.entries.find((e) => e.id === post) ?? null) : null

/** The drafted entries not posted yet, on pages that may be shown: for /mod to start a new entry from. */
export function unposted(signal: PromiseBookSignal, book: PromiseBook = PROMISE_BOOK): { key: string; leader: string; label: string; text: string; checked: boolean }[] {
  return book.leaders
    .filter((leader) => isShown(leader, signal))
    .flatMap((leader) =>
      leader.entries
        .filter((e) => !e.post)
        .map((e) => ({ key: `${leader.slug}/${e.id}`, leader: leader.name, label: e.label, text: e.text, checked: leader.checked !== null })),
    )
}

/** What the API's answer must look like to be believed; anything else reads as closed. */
export function isSignal(value: unknown): value is PromiseBookSignal {
  if (typeof value !== 'object' || value === null) return false
  const v = value as Record<string, unknown>
  return (
    typeof v.open === 'boolean' &&
    typeof v.drafts === 'boolean' &&
    Array.isArray(v.entries) &&
    v.entries.every(
      (e: unknown) =>
        typeof e === 'object' &&
        e !== null &&
        typeof (e as EntryStory).id === 'string' &&
        typeof (e as EntryStory).postedAt === 'string' &&
        typeof (e as EntryStory).updates === 'number' &&
        ((e as EntryStory).lastUpdateAt === null || typeof (e as EntryStory).lastUpdateAt === 'string'),
    )
  )
}
