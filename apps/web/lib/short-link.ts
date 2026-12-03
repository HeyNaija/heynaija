/**
 * A link in the post box drawn shorter than it is, once its card is showing: the
 * `length` characters at `start` are its label ("static.wikia.nocookie.net/marve…"),
 * which stands in the text for `url`. The full address is put back when the post is
 * sent. Each is kept by its place in the text, so the same address written twice,
 * or two addresses with the same label, are each put back as they were.
 */
export type ShortLink = { start: number; length: number; url: string }

/** A link behind words, put there with the Link button: where the words are in the box, and the address. */
export type WordsLink = { start: number; length: number; url: string }

type Range = { start: number; length: number }

// What may come before and after a whole address, as the composer finds them
// (app/ui/use-link-preview.ts): not part of a word or of a longer address, and after
// it only the punctuation that ends a sentence, then a space or the end.
const ADDRESS_BEFORE = /[\p{L}\p{M}\p{N}_@/.:=-]/u
const ADDRESS_AFTER = /^[.,;:!?'"…]*(?:\s|$)/u

/**
 * `text` with the first copy of `url` that is a whole address written as `label`,
 * the short link that now stands for it, and where a caret at `caret` ends up.
 * Null when `url` is not in the text as a whole address.
 */
export function shorten(text: string, url: string, label: string, caret: number): { text: string; caret: number; short: ShortLink } | null {
  let at = text.indexOf(url)
  while (at >= 0 && ((at > 0 && ADDRESS_BEFORE.test(text[at - 1]!)) || !ADDRESS_AFTER.test(text.slice(at + url.length)))) {
    at = text.indexOf(url, at + 1)
  }
  if (at < 0) return null
  const next = text.slice(0, at) + label + text.slice(at + url.length)
  // After the address it moves back with the text; inside it, it goes to the label's end.
  const moved = caret >= at + url.length ? caret - url.length + label.length : caret > at ? at + label.length : caret
  return { text: next, caret: moved, short: { start: at, length: label.length, url } }
}

/** The short links that are still whole in `text`, in order and apart. */
const inPlace = (text: string, shorts: readonly ShortLink[]): ShortLink[] => {
  let end = 0
  return [...shorts]
    .sort((a, b) => a.start - b.start)
    .filter((short) => {
      if (short.start < end || short.start + short.length > text.length) return false
      end = short.start + short.length
      return true
    })
}

/** The text as it will be posted: each short link's label put back as its address. */
export function expand(text: string, shorts: readonly ShortLink[]): string {
  let out = ''
  let at = 0
  for (const short of inPlace(text, shorts)) {
    out += text.slice(at, short.start) + short.url
    at = short.start + short.length
  }
  return out + text.slice(at)
}

/** Each short label's place in the text, and each link behind words, in order: what the highlight marks. */
export function linkRanges(shorts: readonly ShortLink[], words: readonly WordsLink[]): Range[] {
  return [...shorts, ...words].map(({ start, length }) => ({ start, length })).sort((a, b) => a.start - b.start)
}

/** The text in pieces, with `ranges` marked, for drawing the highlight behind the box. */
export function marked(text: string, ranges: readonly Range[]): { text: string; link: boolean }[] {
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
 * Links in the box (behind words, or drawn short) after its text changed from
 * `before` to `after`. One stays where it is when the text up to its end is
 * unchanged, and moves with the text when the text from its start on is unchanged.
 * Otherwise its words were edited and it is dropped (the words stay, as plain text).
 * Asking both, rather than finding where the change is, keeps a link whose first
 * letter was just typed again in front of it ("at" before "the report").
 */
export function moveLinks<T extends Range>(before: string, after: string, links: readonly T[]): T[] {
  if (before === after || !links.length) return [...links]
  const shift = after.length - before.length
  return links.flatMap((link) => {
    const end = link.start + link.length
    if (end > before.length) return []
    if (end <= after.length && before.slice(0, end) === after.slice(0, end)) return [link]
    if (link.start + shift >= 0 && before.slice(link.start) === after.slice(link.start + shift)) return [{ ...link, start: link.start + shift }]
    return []
  })
}

/**
 * What the post is sent as: the box's text with each short label put back as its
 * address and the ends trimmed (as the API trims them), and the links behind words
 * moved to match.
 */
export function toPost(text: string, shorts: readonly ShortLink[], words: readonly WordsLink[]): { text: string; links: WordsLink[] } {
  const placed = inPlace(text, shorts)
  const full = expand(text, placed)
  const lead = full.length - full.trimStart().length
  return {
    text: full.trim(),
    links: words.map((link) => {
      const grown = placed.filter((short) => short.start < link.start).reduce((sum, short) => sum + short.url.length - short.length, 0)
      return { ...link, start: link.start + grown - lead }
    }),
  }
}

// Words that read as a site, which the API refuses as a link's words (apps/api/src/links/link-text.ts).
const LOOKS_LIKE_A_SITE = /(?:^|[^\p{L}\p{N}_@-])(?:[\p{L}\p{N}-]+\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})(?![\p{L}\p{N}_-])/iu

// A mention or a hashtag in the words, which the API refuses there (apps/api/src/posts/posts.service.ts):
// each is a link of its own.
const MENTION_OR_HASHTAG = /(?:^|[^\p{L}\p{M}\p{N}_@/&#])(?:@[A-Za-z0-9_]{3,20}(?![\p{L}\p{M}\p{N}_@])|#[\p{M}\p{N}_]*\p{L})/u

/** Why `words` cannot carry a link, or null if they can. */
export function wordsRefusal(words: string): string | null {
  if (/[\r\n]/.test(words)) return 'Keep the words of a link on one line.'
  if (/(?:https?:\/\/|www\.)/i.test(words) || LOOKS_LIKE_A_SITE.test(words)) return 'The words of a link cannot be a web address. Write what it is, like “this article”.'
  if (MENTION_OR_HASHTAG.test(words)) return 'The words of a link cannot include a mention or a hashtag. They are links of their own.'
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
