import type { PostHashtag, PostLink, PostMention } from './api'

/**
 * A run of post text. `handle` marks an @mention and the profile it leads to now;
 * `tag` marks a #hashtag and the topic page it opens (the hashtag as written,
 * without its #); `href` marks a web address and where it leads. `label` is what
 * to show for an address: the text without its scheme, `www.` and trailing
 * slash, cut if long.
 */
export type TextPart = { text: string; handle?: string; tag?: string; href?: string; label?: string; site?: string }

const LABEL_MAX = 32

/** An address as people write it on a poster: "example.com/story", not "https://www.example.com/story/". */
export function linkLabel(written: string): string {
  const short = written.replace(/^https?:\/\//i, '').replace(/^www\./i, '').replace(/\/$/, '')
  const chars = [...short]
  return chars.length > LABEL_MAX ? `${chars.slice(0, LABEL_MAX - 1).join('')}…` : short
}

/** The site a link behind words opens, shown after the words: "medium.com". */
export function siteOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}

// What an address in the text begins with, and what it leads to: only the web.
const WEB_ADDRESS = /^(?:https?:\/\/|www\.)/i

type Span = { start: number; length: number } & ({ handle: string } | { tag: true } | { href: string; words?: true })

/** The first character of a mention or a hashtag, which must be where the span says. */
const sigil = (span: Span) => ('handle' in span ? '@' : '#')

/**
 * Splits post text around its mentions, hashtags and web addresses, in order. One
 * that does not fit the text (overlapping another, out of range, a mention not on
 * an @, a hashtag not on a #) is left as text. An address wins over an @handle or
 * a #hashtag inside it.
 */
export function textParts(
  text: string,
  mentions: PostMention[] = [],
  links: PostLink[] = [],
  hashtags: PostHashtag[] = [],
): TextPart[] {
  const spans: Span[] = [
    ...links.map(({ start, length, url, words }) => ({ start, length, href: url, ...(words ? { words } : {}) })),
    ...mentions.map(({ start, length, handle }) => ({ start, length, handle })),
    ...hashtags.map(({ start, length }) => ({ start, length, tag: true as const })),
  ].sort((a, b) => a.start - b.start || b.length - a.length)

  const parts: TextPart[] = []
  let at = 0
  for (const span of spans) {
    const { start, length } = span
    if (start < at || length < 1 || start + length > text.length) continue
    const written = text.slice(start, start + length)
    // An address written out must read as one; words with a link behind them need only lead to the web.
    if ('href' in span ? (!span.words && !WEB_ADDRESS.test(written)) || !WEB_ADDRESS.test(span.href) : length < 2 || text[start] !== sigil(span)) continue
    if (start > at) parts.push({ text: text.slice(at, start) })
    parts.push(
      'handle' in span
        ? { text: written, handle: span.handle }
        : 'tag' in span
          ? { text: written, tag: written.slice(1) }
          : span.words
            ? { text: written, href: span.href, site: siteOf(span.href) }
            : { text: written, href: span.href, label: linkLabel(written) },
    )
    at = start + length
  }
  if (at < text.length) parts.push({ text: text.slice(at) })
  return parts
}
