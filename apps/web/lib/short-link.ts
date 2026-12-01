/**
 * A link in the post box drawn shorter than it is, once its card is showing:
 * `label` ("static.wikia.nocookie.net/marve…") stands in the text for `url`, and
 * the full address is put back when the post is sent.
 */
export type ShortLink = { label: string; url: string }

/**
 * `text` with the first `url` in it written as `label`, and where a caret at
 * `caret` ends up. Null when `url` is not in the text.
 */
export function shorten(text: string, url: string, label: string, caret: number): { text: string; caret: number } | null {
  const at = text.indexOf(url)
  if (at < 0) return null
  const next = text.slice(0, at) + label + text.slice(at + url.length)
  // After the address it moves back with the text; inside it, it goes to the label's end.
  const moved = caret >= at + url.length ? caret - url.length + label.length : caret > at ? at + label.length : caret
  return { text: next, caret: moved }
}

/**
 * The text as it will be posted: the label put back as its address. A label that
 * has been edited is no longer the link, and the text goes as written.
 */
export function expand(text: string, short: ShortLink | null): string {
  if (!short) return text
  const at = text.indexOf(short.label)
  return at < 0 ? text : text.slice(0, at) + short.url + text.slice(at + short.label.length)
}

/** A link behind words, put there with the Link button: where the words are in the box, and the address. */
export type WordsLink = { start: number; length: number; url: string }

/** The short label's place in the text, and each link behind words, in order: what the highlight marks. */
export function linkRanges(text: string, short: ShortLink | null, words: readonly WordsLink[]): { start: number; length: number }[] {
  const at = short ? text.indexOf(short.label) : -1
  const label = short && at >= 0 ? [{ start: at, length: short.label.length }] : []
  return [...label, ...words].sort((a, b) => a.start - b.start)
}

/** The text in pieces, with `ranges` marked, for drawing the highlight behind the box. */
export function marked(text: string, ranges: readonly { start: number; length: number }[]): { text: string; link: boolean }[] {
  const pieces: { text: string; link: boolean }[] = []
  let at = 0
  for (const { start, length } of ranges) {
    if (start < at || start + length > text.length) continue
    pieces.push({ text: text.slice(at, start), link: false }, { text: text.slice(start, start + length), link: true })
    at = start + length
  }
  pieces.push({ text: text.slice(at), link: false })
  return pieces.filter((piece) => piece.text)
}

/**
 * Links behind words after the box's text changed from `before` to `after`: those
 * before the change stay, those after it move with the text, and one whose words
 * were edited is dropped (the words stay, as plain text).
 */
export function moveLinks(before: string, after: string, links: readonly WordsLink[]): WordsLink[] {
  if (before === after || !links.length) return [...links]
  const shortest = Math.min(before.length, after.length)
  let head = 0
  while (head < shortest && before[head] === after[head]) head++
  let tail = 0
  while (tail < shortest - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++
  const changedTo = before.length - tail
  const shift = after.length - before.length
  return links.flatMap((link) => {
    if (link.start + link.length <= head) return [link]
    if (link.start >= changedTo) return [{ ...link, start: link.start + shift }]
    return []
  })
}

/**
 * What the post is sent as: the box's text with the short label put back as its
 * address and the ends trimmed (as the API trims them), and the links behind words
 * moved to match.
 */
export function toPost(text: string, short: ShortLink | null, words: readonly WordsLink[]): { text: string; links: WordsLink[] } {
  const full = expand(text, short)
  const at = short ? text.indexOf(short.label) : -1
  const grown = short && at >= 0 ? short.url.length - short.label.length : 0
  const lead = full.length - full.trimStart().length
  return {
    text: full.trim(),
    links: words.map((link) => ({ ...link, start: link.start + (at >= 0 && link.start > at ? grown : 0) - lead })),
  }
}

// Words that read as a site, which the API refuses as a link's words (apps/api/src/links/link-text.ts).
const LOOKS_LIKE_A_SITE = /(?:^|[^\p{L}\p{N}_@-])(?:[\p{L}\p{N}-]+\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})(?![\p{L}\p{N}_-])/iu

/** Why `words` cannot carry a link, or null if they can. */
export function wordsRefusal(words: string): string | null {
  if (/[\r\n]/.test(words)) return 'Keep the words of a link on one line.'
  if (/(?:https?:\/\/|www\.)/i.test(words) || LOOKS_LIKE_A_SITE.test(words)) return 'The words of a link cannot be a web address. Write what it is, like “this article”.'
  if (words.length > 200) return 'Use fewer words for the link.'
  return null
}

// The last part of a real host name, as the API wants it (apps/api/src/links/link-text.ts).
const TOP_LEVEL = /^(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/i

/**
 * What the Link button puts in the post for `typed`: a full web address the post will
 * link ("example.com/x" becomes "https://example.com/x"), or null for one it would not.
 */
export function linkToAdd(typed: string): string | null {
  const value = typed.trim()
  if (!value || /\s/.test(value)) return null
  const written = /^https?:\/\//i.test(value) ? value : `https://${value}`
  let url: URL
  try {
    url = new URL(written)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
  if (url.username || url.password) return null
  const labels = url.hostname.split('.')
  if (labels.length < 2 || !TOP_LEVEL.test(labels.at(-1)!)) return null
  return written
}

/** `link` for putting into `text` at `at`, with a space on each side where it would touch a word. */
export function spaced(text: string, at: number, link: string): string {
  const before = at > 0 && !/\s/.test(text[at - 1]!) ? ' ' : ''
  const after = at < text.length && !/\s/.test(text[at]!) ? ' ' : ''
  return `${before}${link}${after}`
}
