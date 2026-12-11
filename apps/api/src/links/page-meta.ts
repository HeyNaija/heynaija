import { cleanLine } from '../text.js'

/** What a page is, by its own account: each is drawn as its own kind of card. */
export type PageKind = 'article' | 'video' | 'music' | 'podcast' | 'product' | 'event' | 'book' | 'profile' | 'place'

export type PageMeta = {
  title: string | null
  description: string | null
  /** What the page says it is (Open Graph, JSON-LD or microdata); an article when it does not say. */
  kind: PageKind
  /** The one fact the card puts forward: a price, a date, an @handle, a running time. */
  highlight: string | null
  siteName: string | null
  /** An absolute http(s) address, not yet fetched. */
  image: string | null
}

export const TITLE_MAX = 160
export const DESCRIPTION_MAX = 300

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }

/** Turns &amp; &#39; &#x1F600; and the few other entities pages use back into text. */
export function decodeEntities(text: string): string {
  return text.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]{2,6}));/gi, (whole, dec, hex, name) => {
    if (name) return NAMED[name.toLowerCase()] ?? whole
    const code = dec ? Number(dec) : Number.parseInt(hex, 16)
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : whole
  })
}

/** A short single line, cut at a word where it can be. Null when nothing is left. */
function tidy(text: string | undefined, max: number): string | null {
  const line = cleanLine(decodeEntities(text ?? ''))
  if (!line) return null
  if (line.length <= max) return line
  const cut = line.slice(0, max - 1)
  const space = cut.lastIndexOf(' ')
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`
}

const ATTRIBUTE = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g

/** `<meta …>` attributes by lower-case name. */
function attributes(tag: string): Map<string, string> {
  const found = new Map<string, string>()
  for (const m of tag.matchAll(ATTRIBUTE)) {
    const name = m[1]!.toLowerCase()
    if (!found.has(name)) found.set(name, m[2] ?? m[3] ?? m[4] ?? '')
  }
  return found
}

/** The part of a page before its body: where a page says what it is. */
function headOf(html: string): string {
  const body = html.search(/<body[\s>]/i)
  const end = html.search(/<\/head\s*>/i)
  const limit = [body, end].filter((i) => i >= 0)
  return removeAll(limit.length ? html.slice(0, Math.min(...limit)) : html, /<!--[\s\S]*?-->/g)
}

/**
 * `text` with `pattern` taken out until none is left, so taking one out cannot join
 * the pieces around it into another ("<scr<script></script>ipt>").
 */
function removeAll(text: string, pattern: RegExp): string {
  for (let before = ''; before !== text; ) {
    before = text
    text = text.replace(pattern, '')
  }
  return text
}

/** The head without scripts, styles and comments, where tags can hide. */
const withoutScripts = (head: string) => removeAll(head, /<(script|style|noscript|template)\b[\s\S]*?<\/\1\s*>/gi)

const host = (url: URL) => url.hostname.replace(/^www\./, '')

/** "PT1H2M5S" as 3725. Undefined for anything else. */
function isoSeconds(iso: unknown): number | undefined {
  const m = typeof iso === 'string' ? /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/i.exec(iso.trim()) : null
  if (!m || !(m[1] || m[2] || m[3])) return undefined
  return Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Math.floor(Number(m[3] ?? 0))
}

/** 3725 seconds as "1:02:05", 233 as "3:53". Null for none, or a live stream's 0. */
function clock(seconds: number | undefined): string | null {
  if (!seconds || !Number.isFinite(seconds) || seconds < 0) return null
  const total = Math.floor(seconds)
  const pad = (n: number) => String(n).padStart(2, '0')
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  return hours ? `${hours}:${pad(minutes)}:${pad(total % 60)}` : `${minutes}:${pad(total % 60)}`
}

/** "PT1H2M5S" as "1:02:05", "PT3M53S" as "3:53". Null for none, or a live stream's "PT0M0S". */
export const videoLength = (iso: string | undefined): string | null => clock(isoSeconds(iso))

type Thing = Record<string, unknown>
const isThing = (value: unknown): value is Thing => typeof value === 'object' && value !== null && !Array.isArray(value)

/** Every schema.org thing a page describes itself with in JSON-LD, anywhere in it. */
function schemaThings(html: string): Thing[] {
  const things: Thing[] = []
  for (const m of html.matchAll(/<script\b[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script\s*>/gi)) {
    let data: unknown
    try {
      data = JSON.parse(m[1]!)
    } catch {
      continue
    }
    for (const d of [data].flat()) {
      for (const t of isThing(d) && Array.isArray(d['@graph']) ? d['@graph'] : [d]) if (isThing(t)) things.push(t)
    }
  }
  return things
}

/** The first thing whose @type is one of `types` (or matches it). */
const findThing = (things: Thing[], types: readonly string[] | RegExp): Thing | undefined =>
  things.find((t) => [t['@type']].flat().some((type) => typeof type === 'string' && (Array.isArray(types) ? types.includes(type) : (types as RegExp).test(type))))

/** A schema.org person's or organisation's name, written as "Ken", {name: "Ken"} or a list of them: the first. */
function nameOf(value: unknown): string | undefined {
  const first: unknown = [value].flat()[0]
  if (typeof first === 'string') return first
  return isThing(first) && typeof first.name === 'string' ? first.name : undefined
}

/** The author's name in microdata, as YouTube writes it: <span itemprop="author" …><link itemprop="name" content="…">. */
function microdataAuthor(top: string): string | undefined {
  const author = top.search(/itemprop=["']author["']/i)
  if (author < 0) return undefined
  for (const m of top.slice(author, author + 1000).matchAll(/<(?:link|meta)\b([^>]*)>/gi)) {
    const attrs = attributes(m[1]!)
    if (attrs.get('itemprop')?.toLowerCase() === 'name') return attrs.get('content')
  }
  return undefined
}

/**
 * For a page that says it is a video (by Open Graph's og:type video.*, a schema.org
 * VideoObject in JSON-LD, or microdata), its channel and length ("DrakeVEVO · 3:53"),
 * or null when it gives neither. Undefined when the page is not a video. A video's
 * description is often credits or links, and YouTube's runs its lines together
 * ("Christian TylerExecutive Producer"), so a video is described by these.
 */
function videoLine(things: Thing[], top: string, pick: (...keys: string[]) => string | undefined): string | null | undefined {
  const video = findThing(things, ['VideoObject'])
  const microdata = /<meta\b([^>]*itemprop=["']duration["'][^>]*)>/i.exec(top)?.[1]
  const microdataDuration = microdata ? attributes(microdata).get('content') : undefined
  if (!video && !microdataDuration && !/^video\b/i.test(pick('og:type')?.trim() ?? '')) return undefined

  const seconds = isoSeconds(microdataDuration) ?? isoSeconds(video?.duration) ?? Number(pick('og:video:duration', 'video:duration'))
  const creator = microdataAuthor(top) ?? nameOf(video?.author) ?? nameOf(video?.creator)
  return tidy([tidy(creator, 80), clock(seconds)].filter(Boolean).join(' · '), DESCRIPTION_MAX)
}

const text = (value: unknown): string | undefined => (typeof value === 'string' ? value : typeof value === 'number' ? String(value) : undefined)

/** "kanye-west" from ".../artist/kanye-west/2715720" as "Kanye West": a name an address spells. */
function nameInAddress(address: string | undefined, after: string): string | undefined {
  const slug = address ? new RegExp(`/${after}/([^/?#]+)`, 'i').exec(address)?.[1] : undefined
  if (!slug || !/[a-z]/i.test(slug)) return undefined
  let words: string
  try {
    words = decodeURIComponent(slug)
  } catch {
    // A broken escape ("caf%E9"): the address spells no name we can read.
    return undefined
  }
  return words.split(/[-_]+/).map((w) => (w ? w[0]!.toUpperCase() + w.slice(1) : w)).join(' ')
}

/** "330000.00" in "NGN" as "₦330,000". Undefined if either is missing or not a price. */
export function price(amount: unknown, currency: unknown): string | undefined {
  const value = Number(text(amount))
  const code = text(currency)?.trim().toUpperCase()
  if (!Number.isFinite(value) || value <= 0 || !code || !/^[A-Z]{3}$/.test(code)) return undefined
  try {
    return new Intl.NumberFormat('en-NG', { style: 'currency', currency: code, maximumFractionDigits: Number.isInteger(value) ? 0 : 2 }).format(value)
  } catch {
    return undefined
  }
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/**
 * A date as the page wrote it, in its own time zone: "2026-12-18T09:00:00+01:00" is
 * "Fri 18 Dec 2026, 9:00", and "2026-10-18" is "Sun 18 Oct 2026". Undefined for anything else.
 */
export function whenOf(value: unknown): string | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/.exec(text(value)?.trim() ?? '')
  if (!m) return undefined
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])]
  if (month < 1 || month > 12 || day < 1 || day > 31) return undefined
  const date = `${WEEKDAYS[new Date(Date.UTC(year, month - 1, day)).getUTCDay()]} ${day} ${MONTHS[month - 1]} ${year}`
  return m[4] ? `${date}, ${Number(m[4])}:${m[5]}` : date
}

/** A place in a Google Maps address ("/maps/place/Ile+Iyan,+339+Herbert+Macaulay+Wy,+Yaba/…"): its name and where it is. */
export function mapsPlace(page: URL): { name: string; address: string | null } | null {
  if (!/(^|\.)google\.[a-z.]+$/i.test(page.hostname) || !page.pathname.startsWith('/maps/place/')) return null
  let place: string
  try {
    place = decodeURIComponent(page.pathname.split('/')[3]!.replace(/\+/g, ' '))
  } catch {
    return null
  }
  const [name, ...rest] = place.split(',').map((part) => part.trim()).filter(Boolean)
  return name ? { name, address: rest.join(', ') || null } : null
}

/** A schema.org location ("The Stable" at "Lagos"): its name and town, or an address written as text. */
function placeName(location: unknown): string | undefined {
  const place = [location].flat()[0]
  if (typeof place === 'string') return place
  if (!isThing(place)) return undefined
  const address = place.address
  const town = isThing(address) ? text(address.addressLocality) : text(address)
  return [text(place.name), town].filter(Boolean).join(', ') || undefined
}

/** The first offer's price, from an Offer, an AggregateOffer (its lowest) or a list of them. */
function offerPrice(offers: unknown): string | undefined {
  const offer = [offers].flat()[0]
  if (!isThing(offer)) return undefined
  // The first price written: an empty one ("price on request") is no price, not a free one.
  const amount = [offer.price, offer.lowPrice].map(text).find((value) => value !== undefined && value.trim() !== '')
  if (amount === undefined) return undefined
  return Number(amount) === 0 ? 'Free' : price(amount, offer.priceCurrency)
}

/**
 * What a page says about itself, from its Open Graph and Twitter tags and, failing
 * those, its <title> and description. `page` is where it was fetched from, to
 * resolve a relative image address and to name the site when the page does not.
 * Everything is text from a stranger: it is trimmed to a line and shown as text only.
 */
export function readPageMeta(html: string, page: URL): PageMeta {
  const head = headOf(html)
  const top = withoutScripts(head)
  const meta = new Map<string, string>()
  for (const m of top.matchAll(/<meta\b([^>]*)>/gi)) {
    const attrs = attributes(m[1]!)
    const key = (attrs.get('property') ?? attrs.get('name') ?? '').toLowerCase()
    const content = attrs.get('content')
    if (key && content && !meta.has(key)) meta.set(key, content)
  }
  const pick = (...keys: string[]) => keys.map((k) => meta.get(k)).find((v) => v?.trim())

  const documentTitle = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(top)?.[1]
  let image: string | null = null
  const rawImage = pick('og:image:secure_url', 'og:image', 'og:image:url', 'twitter:image', 'twitter:image:src')?.trim()
  if (rawImage) {
    try {
      const url = new URL(decodeEntities(rawImage), page)
      if (url.protocol === 'https:' || url.protocol === 'http:') image = url.href
    } catch {
      // Not an address; the card goes without a picture.
    }
  }

  const things = schemaThings(html)
  const base = {
    title: tidy(pick('og:title', 'twitter:title') ?? documentTitle, TITLE_MAX),
    description: tidy(pick('og:description', 'twitter:description', 'description'), DESCRIPTION_MAX),
    siteName: tidy(pick('og:site_name', 'application-name'), 60) ?? host(page),
    image,
  }
  const as = (kind: PageKind, fields: { title?: unknown; description?: unknown; highlight?: unknown; image?: string | null } = {}): PageMeta => ({
    ...base,
    kind,
    title: tidy(text(fields.title), TITLE_MAX) ?? base.title,
    description: fields.description === undefined ? base.description : tidy(text(fields.description), DESCRIPTION_MAX),
    highlight: tidy(text(fields.highlight), 60),
    image: fields.image === undefined ? base.image : fields.image,
  })
  const ogType = pick('og:type')?.trim().toLowerCase() ?? ''

  // A song on YouTube Music, whose page calls it a video ("video.other") and
  // describes it by its artist alone ("Davido").
  if (host(page) === 'music.youtube.com' && ogType.startsWith('video')) return as('music')

  // A video: its channel and length in place of its description (videoLine).
  const video = videoLine(things, top, pick)
  if (video !== undefined) return { ...as('video'), description: video ?? base.description }

  // A song, album or playlist: its title without the site's name, described by the
  // page's own line ("Sia · Reasonable Woman · Song · 2024") or, when it has none, by
  // its artist. It is drawn as an article is (LinksService), with no running time.
  const music = findThing(things, ['MusicRecording', 'MusicComposition', 'MusicAlbum', 'MusicPlaylist'])
  if (ogType.startsWith('music.') || music) {
    const artist = pick('music:musician_description') ?? nameOf(music?.byArtist) ?? nameInAddress(pick('music:musician'), 'artist')
    // "Can't Tell Me Nothing by Kanye West on Apple Music" is "Can't Tell Me Nothing".
    const title = (pick('og:title') ?? text(music?.name) ?? '').replace(/\s+on\s+(apple music|spotify|deezer|tidal|youtube music|audiomack|boomplay)\s*$/i, '')
    const named = artist ? title.replace(new RegExp(`\\s+(?:by|-|–|·)\\s+${artist.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'i'), '') : title
    return as('music', { title: named || undefined, ...(base.description ? {} : { description: artist }) })
  }

  // A podcast episode: its show, and when it came out (or how long it is).
  const episode = findThing(things, ['PodcastEpisode'])
  if (episode) {
    const show = nameOf(episode.partOfSeries) ?? nameOf(findThing(things, ['PodcastSeries']))
    return as('podcast', { title: text(episode.name), description: show ?? base.siteName, highlight: clock(isoSeconds(episode.duration ?? episode.timeRequired)) ?? whenOf(episode.datePublished) })
  }

  // Something for sale: its price, and its brand.
  const product = findThing(things, ['Product', 'ProductGroup'])
  if (ogType.startsWith('product') || product) {
    const cost = offerPrice(product?.offers) ?? price(pick('product:price:amount', 'og:price:amount'), pick('product:price:currency', 'og:price:currency'))
    const outOfStock = /OutOfStock|SoldOut/i.test(JSON.stringify([product?.offers].flat()[0] ?? ''))
    const brand = nameOf(product?.brand)
    return as('product', { title: text(product?.name), description: [brand, outOfStock ? 'Out of stock' : null].filter(Boolean).join(' · ') || base.description, highlight: cost })
  }

  // An event: when it starts, and where.
  const event = findThing(things, /Event$|^Festival$/)
  if (/(^|\.)events?(\.|$)/.test(ogType) || event) {
    return as('event', {
      title: text(event?.name),
      description: placeName(event?.location) ?? base.description,
      highlight: whenOf(event?.startDate ?? pick('event:start_time')),
    })
  }

  // A book: who wrote it, and when.
  const book = findThing(things, ['Book'])
  if (ogType === 'book' || book) {
    return as('book', { title: text(book?.name), description: nameOf(book?.author) ?? pick('book:author') ?? base.description, highlight: whenOf(book?.datePublished ?? pick('book:release_date'))?.replace(/^\w{3} \d{1,2} \w{3} /, '') })
  }

  // A person or an account: their name, @handle and bio.
  if (ogType === 'profile' || findThing(things, ['ProfilePage'])) {
    const username = pick('profile:username') ?? pick('twitter:creator')?.replace(/^@/, '')
    const name = [pick('profile:first_name'), pick('profile:last_name')].filter(Boolean).join(' ')
    return as('profile', { title: name || base.title?.replace(/\s*\(@[^)]*\).*$/, ''), highlight: username ? `@${username}` : undefined })
  }

  // A place: on Google Maps (named in its address, as its page is the same for every place), or by its own account.
  const maps = mapsPlace(page)
  if (maps) return as('place', { title: maps.name, description: maps.address, image: null })
  const place = findThing(things, ['Place', 'LocalBusiness', 'Restaurant', 'Hotel', 'Store', 'TouristAttraction'])
  if (/^(place|business\.business|restaurant\.restaurant)$/.test(ogType) || place) {
    return as('place', { title: text(place?.name), description: placeName(place) ?? base.description })
  }

  return as('article')
}

/** The character set a page declares in its first bytes, for decoding it. */
export function declaredCharset(contentType: string | undefined, bytes: Buffer): string {
  const fromHeader = /charset\s*=\s*"?([\w-]+)/i.exec(contentType ?? '')?.[1]
  const fromTag = /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(bytes.subarray(0, 2048).toString('latin1'))?.[1]
  return (fromHeader ?? fromTag ?? 'utf-8').toLowerCase()
}

/** Decodes a page's bytes in the character set it declares, falling back to UTF-8. */
export function decodePage(bytes: Buffer, contentType?: string): string {
  try {
    return new TextDecoder(declaredCharset(contentType, bytes)).decode(bytes)
  } catch {
    return new TextDecoder('utf-8').decode(bytes)
  }
}
