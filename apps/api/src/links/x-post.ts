import { cleanLine, cleanLines } from '../text.js'
import { decodeEntities } from './page-meta.js'
import type { PageFetcher } from './safe-fetch.js'

/** A post on X, as its card shows it (docs/adr/0058). */
export type XPost = {
  /** The author's name, or their @handle when they have none. */
  name: string
  /** With its "@". */
  handle: string
  /** What it says, its line breaks kept. Null for a post that is only pictures or a video. */
  words: string | null
  /** It has pictures or a video, which X's embed service names but does not give. */
  hasMedia: boolean
  postedAt: Date | null
}

const X_HOSTS = new Set(['x.com', 'www.x.com', 'mobile.x.com', 'twitter.com', 'www.twitter.com', 'mobile.twitter.com'])
const POST_PATH = /^\/(?:i\/web|\w{1,20})\/status(?:es)?\/(\d{1,20})(?:\/|$)/

/** The same addresses as `xPostId` finds, as a Postgres regular expression. A test keeps the two equal. */
export const X_POST_PATTERN = '^https?://((www|mobile)\\.)?(x|twitter)\\.com/(i/web|[A-Za-z0-9_]{1,20})/status(es)?/[0-9]{1,20}([/?]|$)'

function addressOf(url: string): URL | null {
  try {
    return new URL(url)
  } catch {
    return null
  }
}

/** Whether `url` is on X at all: a post, a profile, a Space. */
export const isOnX = (url: string): boolean => X_HOSTS.has(addressOf(url)?.hostname ?? '')

/** The number of the X post `url` leads to, however it was shared ("?s=46", "/photo/1", twitter.com). Null for any other address. */
export function xPostId(url: string): string | null {
  const address = addressOf(url)
  return address && X_HOSTS.has(address.hostname) ? (POST_PATH.exec(address.pathname)?.[1] ?? null) : null
}

/**
 * Where X's own embed service describes a post. It needs no key and answers with the
 * post's words, author and day, and no script (`omit_script`). It is asked by the
 * post's number alone: the name in a shared address can be anybody's, and X ignores it.
 */
export function xEmbedAddress(id: string): string {
  const asked = new URL('https://publish.x.com/oembed')
  asked.search = new URLSearchParams({ url: `https://x.com/i/status/${id}`, omit_script: '1', dnt: 'true', hide_thread: 'true' }).toString()
  return asked.href
}

// Since November 2010 a post's number holds the moment it was made, in milliseconds
// after this one, above its lowest 22 bits. The answer itself gives only the day.
const NUMBERS_BEGAN = 1_288_834_974_657
const FIRST_WITH_A_TIME = 29_700_859_247n

function postedAt(id: string, day: string | undefined): Date | null {
  const number = BigInt(id)
  if (number >= FIRST_WITH_A_TIME) return new Date(Number(number >> 22n) + NUMBERS_BEGAN)
  // Older ones: noon, so that the day is the same one for most readers.
  const at = day ? new Date(`${day} 12:00:00 UTC`) : null
  return at && !Number.isNaN(at.getTime()) ? at : null
}

// Longer than any post the service gives (it cuts a long one at about 280 characters, with "…").
const WORDS_MAX = 1000
const PICTURE_LINK = /^pic\.(?:twitter|x)\.com\/\w+$/i

/** The text of a piece of HTML, still escaped. It takes what is between tags, not the tags away, so an unfinished tag cannot be left in it. */
const betweenTags = (html: string): string => [...html.matchAll(/(?:^|>)([^<]*)/g)].map((found) => found[1]).join('')

/** Reads the service's answer about post `id`. Null when it is not one we understand. */
export function readXEmbed(json: string, id: string): XPost | null {
  let answer: Record<string, unknown>
  try {
    answer = JSON.parse(json) as Record<string, unknown>
  } catch {
    return null
  }
  if (typeof answer?.html !== 'string' || typeof answer.url !== 'string' || typeof answer.author_url !== 'string') return null
  if (xPostId(answer.url) !== id) return null
  const handle = /^\/(\w{1,20})\/?$/.exec(addressOf(answer.author_url)?.pathname ?? '')?.[1]
  const said = /<p\b[^>]*>([\s\S]*?)<\/p\s*>/i.exec(answer.html)
  if (!handle || !said) return null

  let hasMedia = false
  const text = said[1]!
    .replace(/\s*\n\s*/g, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    // A picture or video is a link at the end ("pic.x.com/…"): said on the card in words instead.
    .replace(/<a\b[^>]*>([\s\S]*?)<\/a\s*>/gi, (_, inner: string) => {
      if (!PICTURE_LINK.test(inner.trim())) return inner
      hasMedia = true
      return ''
    })
  const words = cleanLines(decodeEntities(betweenTags(text))).slice(0, WORDS_MAX)
  const name = typeof answer.author_name === 'string' ? cleanLine(decodeEntities(answer.author_name)).slice(0, 100) : ''
  const day = />([A-Z][a-z]+ \d{1,2}, \d{4})<\/a>\s*<\/blockquote>/.exec(answer.html)?.[1]
  return { name: name || `@${handle}`, handle: `@${handle}`, words: words || null, hasMedia, postedAt: postedAt(id, day) }
}

/** Asks X about a post. Throws as the fetcher does: `SiteAnswered` 404 for a post that is not there. */
export async function fetchXPost(fetcher: PageFetcher, id: string): Promise<XPost | null> {
  const got = await fetcher.get(xEmbedAddress(id), { accept: ['application/json'], maxBytes: 64 * 1024 })
  return readXEmbed(got.body.toString('utf8'), id)
}
