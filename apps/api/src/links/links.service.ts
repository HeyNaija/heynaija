import { randomUUID } from 'node:crypto'
import { type Db, type LinkPreviewKind, linkPreviews } from '@heynaija/db'
import { Inject, Injectable, Logger, Optional } from '@nestjs/common'
import { and, eq, type SQL, sql } from 'drizzle-orm'
import sharp from 'sharp'
import { FeatureFlags } from '../flags/feature-flags.js'
import { CONTENT_SCANNER, type ContentScanner, NoScanner, OBJECT_STORE } from '../media/media.service.js'
import type { ObjectStore } from '../media/object-store.js'
import { DB } from '../tokens.js'
import { cleanLine } from '../text.js'
import { decodePage, type PageMeta, readPageMeta, TITLE_MAX } from './page-meta.js'
import { type PageFetcher, SafeFetcher, SiteAnswered, WrongKind } from './safe-fetch.js'
import { fetchXPost, isOnX, X_POST_PATTERN, xPostId } from './x-post.js'
import { isYouTubeVideo, youTubeMusicCover } from './youtube.js'

export const LINK_JOBS = Symbol('LINK_JOBS')
export const PAGE_FETCHER = Symbol('PAGE_FETCHER')

/** What the link service needs from the job queue: somewhere to send work. */
export interface LinkJobs {
  /** Queues the reading of a page for its preview. Safe to repeat. */
  buildPreview(url: string): Promise<void>
}

/** Where a preview's thumbnail is served from, without the size suffix: the web app appends `/640.webp`. */
export const linkImagePath = (imageId: string): string => `/media/links/${imageId}`
const imageKey = (imageId: string) => `links/${imageId}/640.webp`

// A good preview is shown for a week before it is looked at again; a page that
// could not be read is tried again after an hour; a request that was queued but
// never finished (a lost job) is repeated after ten minutes.
const FRESH_FOR = "interval '7 days'"
const RETRY_FAILED_AFTER = "interval '1 hour'"
const LOST_AFTER = "interval '10 minutes'"

// A post on X is asked for again every day, since X wants one that was deleted or made
// private taken off other sites. When X does not say, it is asked again after a few
// hours, and a card it has not confirmed for a week is taken down.
const X_CHECK_AFTER = "interval '24 hours'"
const X_RETRY_AFTER = "interval '3 hours'"
const X_UNCONFIRMED_MAX_MS = 7 * 24 * 60 * 60 * 1000
// The most asked about in an hour, the longest-unchecked first: 4,800 cards a day.
const X_CHECKS_AN_HOUR = 200

// Some pages put their tags far down: YouTube's watch pages have over 800 KB of
// script before their title.
export const PAGE_MAX_BYTES = 2 * 1024 * 1024
export const THUMBNAIL_MAX_BYTES = 4 * 1024 * 1024
const THUMBNAIL_EDGE = 640
// Smaller than this is a logo or an icon, not a picture worth a card of its own.
const THUMBNAIL_MIN = { width: 200, height: 100 }
const THUMBNAIL_FORMATS = ['jpeg', 'png', 'webp', 'gif', 'avif']

/** A link with no card, and nothing left of the one it had. */
const NO_CARD = {
  status: 'failed',
  title: null,
  description: null,
  siteName: null,
  highlight: null,
  imageId: null,
  imageWidth: null,
  imageHeight: null,
  postedAt: null,
  hasMedia: false,
} as const

/**
 * The card a kind of page is drawn as. A song is drawn as an article is, its cover
 * large on the right, as Spotify's cards were before cards had kinds, and not as a
 * `music` card's small cover on the left. The web and the apps choose a card's
 * layout from this, so changing it needs no app release.
 */
const drawnAs = (kind: PageMeta['kind']): LinkPreviewKind => (kind === 'music' ? 'article' : kind)

/**
 * Link previews: what a web address in a post leads to, fetched once for everyone.
 * Pages are read by `PageFetcher` (which refuses anything but the public web) and
 * the picture is copied to our own storage, so readers never contact the linked
 * site and a site cannot swap the picture after the post is made.
 */
@Injectable()
export class LinksService {
  private readonly log = new Logger(LinksService.name)

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(OBJECT_STORE) private readonly store: ObjectStore,
    @Inject(LINK_JOBS) private readonly jobs: LinkJobs,
    @Optional() @Inject(PAGE_FETCHER) private readonly fetcher: PageFetcher = new SafeFetcher(),
    @Optional() @Inject(CONTENT_SCANNER) private readonly scanner: ContentScanner = new NoScanner(),
    @Optional() @Inject(FeatureFlags) private readonly flags: Pick<FeatureFlags, 'onForAnyone'> = { onForAnyone: async () => true },
  ) {}

  /**
   * Asks for a preview of `url` (as `previewUrlOf` gives it) unless a recent one
   * exists. Never throws: a post is made whether or not its link can be read.
   */
  async request(url: string): Promise<void> {
    try {
      const { rows } = await this.db.execute<{ url: string }>(sql`
        insert into link_previews (url) values (${url})
        on conflict (url) do update set requested_at = now(),
          status = case when link_previews.status = 'failed' then 'pending' else link_previews.status end
        where (link_previews.status = 'failed' and link_previews.fetched_at < now() - ${sql.raw(RETRY_FAILED_AFTER)})
          or (link_previews.status = 'ready' and link_previews.fetched_at < now() - ${sql.raw(FRESH_FOR)})
          or (link_previews.status = 'pending' and link_previews.requested_at < now() - ${sql.raw(LOST_AFTER)})
        returning url`)
      if (rows.length) await this.jobs.buildPreview(url)
    } catch (error) {
      this.log.warn(`could not ask for a preview of a link: ${error instanceof Error ? error.message : error}`)
    }
  }

  /**
   * For a post still being written: asks for `url`'s preview as `request` does and
   * says what there is so far. `pending` while the page is still being read, so the
   * composer asks again; a page that could not be read is not pending and has no card.
   */
  async draft(url: string): Promise<{ preview: LinkPreview | null; pending: boolean }> {
    await this.request(url)
    const [row] = await this.db.select().from(linkPreviews).where(eq(linkPreviews.url, url))
    if (!row) return { preview: null, pending: false }
    // A refresh of a card already shown keeps showing it meanwhile, as posts do.
    if (row.status === 'ready') return { preview: toLinkPreview(row as LinkPreviewRow), pending: false }
    return { preview: null, pending: row.status === 'pending' }
  }

  /**
   * The background job. A page that cannot be read, or has nothing to show,
   * leaves the post without a card; a storage error throws so the job is retried.
   */
  async buildPreview(url: string): Promise<void> {
    const [row] = await this.db.select().from(linkPreviews).where(eq(linkPreviews.url, url))
    if (!row) return

    const xPost = xPostId(url)
    if (xPost && (await this.flags.onForAnyone('xPostCards'))) return this.buildXPost(row, xPost)

    let page
    try {
      page = await this.fetcher.get(url, {
        accept: ['text/html', 'application/xhtml+xml'],
        maxBytes: PAGE_MAX_BYTES,
        partial: true,
      })
    } catch (error) {
      if (error instanceof WrongKind && error.contentType.startsWith('image/')) return this.buildImagePreview(url, row.imageId)
      if (error instanceof WrongKind && documentKind(error.contentType)) {
        return this.buildDocumentPreview(url, documentKind(error.contentType)!, error.size, row.imageId)
      }
      // A card that is showing keeps showing when its site does not answer this time:
      // a card made from the address alone would replace a better one (giveUp keeps it).
      if (row.status === 'ready' && !(error instanceof WrongKind)) return this.giveUp(url, error instanceof Error ? error.message : 'unreadable')
      // A site that will not answer us (or answers as a page) still gets a card for a
      // file its address names: "report.pdf" is a PDF, of a size we cannot say.
      const named = documentKindOfAddress(url)
      if (named && !(error instanceof WrongKind && error.contentType.startsWith('image/'))) return this.buildDocumentPreview(url, named, null, row.imageId)
      // A shop that will not answer us still names its product in the address.
      page = null
      if (!guessFromAddress(url)) return this.giveUp(url, error instanceof Error ? error.message : 'unreadable')
    }
    let meta = page ? readPageMeta(decodePage(page.body, page.contentType), page.url) : guessFromAddress(url)!
    // Amazon answers us with a page about nothing ("Amazon"): a book is found by its
    // ISBN instead, and anything else is named by its address.
    if (page && isAmazon(page.url) && /^amazon(\.[a-z.]+)?$/i.test(meta.title ?? '')) {
      const guess = guessFromAddress(page.url.href)
      const isbn = /\/dp\/(\d{9}[\dX])(?:[/?]|$)/i.exec(page.url.pathname)?.[1]
      meta = (isbn ? await this.bookByIsbn(isbn, guess) : null) ?? guess ?? meta
    }
    if (!meta.title && !meta.description) return this.giveUp(url, 'nothing to show')
    // A YouTube video whose page does not say it is one is YouTube turning our reader
    // away ("Your browser is deprecated. Please upgrade."): no card rather than that one.
    if (isYouTubeVideo(url) && meta.kind !== 'video' && meta.kind !== 'music') return this.giveUp(url, 'YouTube did not describe the video')

    // X sends our reader a page titled "X" and nothing else, whatever the address.
    if (isOnX(url) && meta.title === 'X' && !meta.description) return this.giveUp(url, 'X did not describe the page')

    // A picture that cannot be used leaves a card without one rather than no card.
    // A song on YouTube Music tries its video's frame, the plain cover, first (youtube.ts).
    let image: { id: string; width: number; height: number } | null = null
    for (const picture of [youTubeMusicCover(url), meta.image]) {
      if (picture && !image) image = await this.thumbnail(picture).catch(() => null)
    }
    await this.db
      .update(linkPreviews)
      .set({
        status: 'ready',
        title: meta.title ?? meta.siteName,
        description: meta.description,
        kind: drawnAs(meta.kind),
        highlight: meta.highlight,
        siteName: meta.siteName,
        imageId: image?.id ?? null,
        imageWidth: image?.width ?? null,
        imageHeight: image?.height ?? null,
        fetchedAt: new Date(),
      })
      .where(eq(linkPreviews.url, url))
    if (row.imageId) await this.store.remove('media', imageKey(row.imageId))
  }

  /**
   * A post on X: its author, words and day, from X's embed service (x-post.ts). One X
   * says is not there loses its words here too, where any other page's card would stay.
   */
  private async buildXPost(row: typeof linkPreviews.$inferSelect, id: string): Promise<void> {
    let post
    try {
      post = await fetchXPost(this.fetcher, id)
    } catch (error) {
      const status = error instanceof SiteAnswered ? error.status : null
      if (status === 404 || status === 410) return this.dropXPost(row, 'gone')
      // 401 and 403 are a private post, or X turning us away: no card either way, but asked again.
      const refused = status === 401 || status === 403
      const confirmed = row.fetchedAt && Date.now() - row.fetchedAt.getTime() < X_UNCONFIRMED_MAX_MS
      if (!refused && confirmed && row.status === 'ready' && row.kind === 'post') return
      this.log.debug(`no answer about ${row.url}: ${error instanceof Error ? error.message : error}`)
    }
    if (!post) return this.dropXPost(row, 'unread')
    await this.db
      .update(linkPreviews)
      .set({
        status: 'ready',
        kind: 'post',
        title: post.name,
        highlight: post.handle,
        description: post.words,
        siteName: 'X',
        postedAt: post.postedAt,
        hasMedia: post.hasMedia,
        imageId: null,
        imageWidth: null,
        imageHeight: null,
        fetchedAt: new Date(),
      })
      .where(eq(linkPreviews.url, row.url))
    if (row.imageId) await this.store.remove('media', imageKey(row.imageId))
  }

  /** Leaves the link without a card and keeps nothing of the post. One that is `gone` is not asked for again unless someone links to it. */
  private async dropXPost(row: typeof linkPreviews.$inferSelect, why: 'gone' | 'unread'): Promise<void> {
    await this.db
      .update(linkPreviews)
      .set({ ...NO_CARD, kind: why === 'gone' ? 'post' : 'article', fetchedAt: new Date() })
      .where(eq(linkPreviews.url, row.url))
    if (row.imageId) await this.store.remove('media', imageKey(row.imageId))
  }

  /**
   * Keeps the cards of X posts true. Runs hourly: queues the ones not checked for a day,
   * and any X link still without a card (one X did not answer about, or one posted while
   * `xPostCards` was off). With the flag off, X's words are taken out of every card, so
   * that switching it off is enough if X asks us to stop; switching it on brings them back.
   */
  async checkXPosts(): Promise<void> {
    if (!(await this.flags.onForAnyone('xPostCards'))) {
      await this.db.update(linkPreviews).set({ ...NO_CARD, kind: 'article' }).where(and(eq(linkPreviews.kind, 'post'), eq(linkPreviews.status, 'ready')))
      return
    }
    const { rows } = await this.db.execute<{ url: string }>(sql`
      update link_previews set requested_at = now() where url in (
        select lp.url from link_previews lp
        where lp.url ~ ${X_POST_PATTERN}
          and (lp.status = 'ready' or (lp.status = 'failed' and lp.kind <> 'post'))
          and lp.fetched_at < now() - ${sql.raw(X_CHECK_AFTER)}
          and lp.requested_at < now() - ${sql.raw(X_RETRY_AFTER)}
          and exists(select 1 from posts p where p.link_url = lp.url)
        order by lp.fetched_at limit ${X_CHECKS_AN_HOUR})
      returning url`)
    for (const { url } of rows) await this.jobs.buildPreview(url)
  }

  /**
   * A link straight to a picture: the card is the picture itself, named by its file
   * ("Thanos_Infobox.png"). One that is too small, unusable or blocked has no card.
   */
  private async buildImagePreview(url: string, oldImageId: string | null): Promise<void> {
    const image = await this.thumbnail(url).catch(() => null)
    if (!image) return this.giveUp(url, 'unusable picture')
    await this.db
      .update(linkPreviews)
      .set({
        status: 'ready',
        title: fileNameOf(url),
        description: null,
        siteName: null,
        kind: 'image',
        highlight: null,
        imageId: image.id,
        imageWidth: image.width,
        imageHeight: image.height,
        fetchedAt: new Date(),
      })
      .where(eq(linkPreviews.url, url))
    if (oldImageId) await this.store.remove('media', imageKey(oldImageId))
  }

  /**
   * A link straight to a file such as a PDF: the card names it, says what kind of file
   * it is and how big the site says it is ("PDF · 1.9 MB"). The file itself is never
   * read or opened here: making a picture of its first page would mean running a
   * document renderer on a stranger's file.
   */
  private async buildDocumentPreview(url: string, kind: string, size: number | null, oldImageId: string | null): Promise<void> {
    await this.db
      .update(linkPreviews)
      .set({
        status: 'ready',
        title: fileNameOf(url),
        description: size ? `${kind} · ${fileSize(size)}` : kind,
        siteName: null,
        kind: 'document',
        highlight: null,
        imageId: null,
        imageWidth: null,
        imageHeight: null,
        fetchedAt: new Date(),
      })
      .where(eq(linkPreviews.url, url))
    if (oldImageId) await this.store.remove('media', imageKey(oldImageId))
  }

  /**
   * A book by its ISBN, from Open Library's public catalogue: its title, authors,
   * year and cover. Null when it is not there or cannot be asked; `guess` fills in
   * what the catalogue leaves out.
   */
  private async bookByIsbn(isbn: string, guess: PageMeta | null): Promise<PageMeta | null> {
    try {
      const found = await this.fetcher.get(
        `https://openlibrary.org/search.json?isbn=${isbn}&fields=title,subtitle,author_name,first_publish_year,cover_i&limit=1`,
        { accept: ['application/json'], maxBytes: 64 * 1024 },
      )
      const book = (JSON.parse(found.body.toString('utf8')) as { docs?: Record<string, unknown>[] }).docs?.[0]
      if (!book || typeof book.title !== 'string') return null
      const authors = Array.isArray(book.author_name) ? book.author_name.filter((a): a is string => typeof a === 'string').slice(0, 3) : []
      return {
        kind: 'book',
        title: cleanLine(book.title).slice(0, TITLE_MAX),
        description: authors.join(', ') || null,
        highlight: typeof book.first_publish_year === 'number' ? String(book.first_publish_year) : null,
        siteName: guess?.siteName ?? null,
        image: typeof book.cover_i === 'number' ? `https://covers.openlibrary.org/b/id/${book.cover_i}-L.jpg` : null,
      }
    } catch {
      return null
    }
  }

  private async giveUp(url: string, reason: string): Promise<void> {
    this.log.debug(`no preview for ${url}: ${reason}`)
    // A refresh that fails keeps the old card; only a first attempt leaves none.
    await this.db.execute(sql`
      update link_previews set fetched_at = now(), status = case when status = 'ready' then status else 'failed' end
      where url = ${url}`)
  }

  /** The page's picture, shrunk and stored as ours. Null when it is missing, unsuitable or blocked. */
  private async thumbnail(imageUrl: string): Promise<{ id: string; width: number; height: number } | null> {
    const got = await this.fetcher.get(imageUrl, { accept: ['image/'], maxBytes: THUMBNAIL_MAX_BYTES })
    let image: ReturnType<typeof sharp>
    try {
      image = sharp(got.body, { limitInputPixels: 25_000_000 })
      const meta = await image.metadata()
      // An allow-list: SVG, for one, is code and is not re-drawn here.
      if (!meta.format || !THUMBNAIL_FORMATS.includes(meta.format)) return null
      if ((meta.width ?? 0) < THUMBNAIL_MIN.width || (meta.height ?? 0) < THUMBNAIL_MIN.height) return null
    } catch {
      return null
    }
    if ((await this.scanner.scan(got.body)) !== 'clear') return null
    const { data, info } = await image
      .rotate()
      .resize(THUMBNAIL_EDGE, THUMBNAIL_EDGE, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 78 })
      .toBuffer({ resolveWithObject: true })
    const id = randomUUID()
    await this.store.write('media', imageKey(id), data, 'image/webp')
    return { id, width: info.width, height: info.height }
  }

  /**
   * Forgets previews no post links to and nobody has asked for in a week, with
   * their pictures. Runs hourly.
   */
  async sweep(): Promise<void> {
    const { rows } = await this.db.execute<{ image_id: string | null }>(sql`
      delete from link_previews lp
      where lp.requested_at < now() - interval '7 days'
        and not exists(select 1 from posts p where p.link_url = lp.url)
      returning lp.image_id`)
    for (const { image_id } of rows) if (image_id) await this.store.remove('media', imageKey(image_id))
  }
}

// Files that get a card of their own, by the kind the site says they are, and what to call them.
const DOCUMENTS: Record<string, string> = {
  'application/pdf': 'PDF',
  'application/msword': 'Word document',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'Word document',
  'application/vnd.ms-excel': 'Spreadsheet',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'Spreadsheet',
  'text/csv': 'Spreadsheet',
  'application/vnd.ms-powerpoint': 'Slides',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'Slides',
  'application/epub+zip': 'Ebook',
  'text/plain': 'Text file',
  'application/zip': 'ZIP file',
}

/** What to call a file of `contentType` on its card ("PDF"), or null if it gets none. */
export const documentKind = (contentType: string): string | null => (Object.hasOwn(DOCUMENTS, contentType) ? DOCUMENTS[contentType]! : null)

// The same, by the ending of the file's name in its address.
const DOCUMENT_ENDINGS: Record<string, string> = {
  pdf: 'PDF',
  doc: 'Word document',
  docx: 'Word document',
  xls: 'Spreadsheet',
  xlsx: 'Spreadsheet',
  csv: 'Spreadsheet',
  ppt: 'Slides',
  pptx: 'Slides',
  epub: 'Ebook',
  txt: 'Text file',
  zip: 'ZIP file',
}

/** What to call the file an address names ("…/report.pdf" is a "PDF"), or null if it names none. */
export function documentKindOfAddress(url: string): string | null {
  const ending = /\.([a-z0-9]{2,5})$/i.exec(new URL(url).pathname)?.[1]?.toLowerCase()
  return ending && Object.hasOwn(DOCUMENT_ENDINGS, ending) ? DOCUMENT_ENDINGS[ending]! : null
}

/** 1980819 bytes as "1.9 MB", 820000 as "801 KB". */
export function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1).replace(/\.0$/, '')} MB`
  return `${(bytes / 1024 ** 3).toFixed(1).replace(/\.0$/, '')} GB`
}

/**
 * A title for the file a link leads to, from the last part of its address, as a
 * person would write it: "Thanos_Infobox.png" is "Thanos Infobox", "comprehensive-rust.pdf"
 * is "Comprehensive rust". The site's name when the address names no file.
 */
export function fileNameOf(url: string): string {
  const address = new URL(url)
  let file = address.pathname.split('/').pop() ?? ''
  try {
    file = decodeURIComponent(file)
  } catch {
    // Left as written.
  }
  let name = file.replace(/\.[a-z0-9]{1,5}$/i, '')
  // "No.Starch.Press.The.Rust.Book" uses its dots as spaces.
  if (!/\s/.test(name) && (name.match(/\./g) ?? []).length >= 2) name = name.replace(/\./g, ' ')
  const words = cleanLine(name.replace(/[_-]+/g, ' ')).slice(0, TITLE_MAX)
  return words ? words[0]!.toUpperCase() + words.slice(1) : address.hostname.replace(/^www\./, '')
}

const isAmazon = (url: URL) => /(^|\.)amazon\.[a-z.]+$/i.test(url.hostname)

// Words shops write in capitals, which their addresses write in lower case.
const ACRONYMS = new Set(['hd', 'uhd', 'fhd', 'led', 'lcd', 'oled', 'qled', 'tv', 'usb', 'ac', 'dc', 'gb', 'tb', 'mb', 'ram', 'ssd', 'hdd', 'cpu', 'gps', 'nfc', 'xl', 'xxl', 'xs', 'pc', 'dvd', 'cd', 'uk', 'us', 'ng', '4k', '8k', '5g', '4g'])

/** A slug as words: "amani-32-hd-led-tv-6120373" is "Amani 32 HD LED TV" (its number dropped, capitals kept as written). */
function slugTitle(slug: string): string | null {
  let words: string
  try {
    words = decodeURIComponent(slug)
  } catch {
    words = slug
  }
  const parts = words.replace(/\.[a-z]{2,5}$/i, '').split(/[-_+]+/).filter(Boolean)
  // A trailing product number ("6120373", "420200006") is not part of the name.
  while (parts.length > 2 && /^\d{5,}$/.test(parts.at(-1)!)) parts.pop()
  if (parts.length < 2 || !parts.some((p) => /\p{L}{2,}/u.test(p))) return null
  const title = parts.map((p) => (ACRONYMS.has(p.toLowerCase()) ? p.toUpperCase() : p[0]!.toUpperCase() + p.slice(1))).join(' ')
  return cleanLine(title).slice(0, TITLE_MAX) || null
}

/**
 * A card from the address alone, for a shop that will not tell us about its page:
 * a product ("/product/amani-32-hd-led-tv-6120373") or, on Amazon, whatever is
 * before "/dp/" (a book when its number is an ISBN). Null when the address names nothing.
 */
export function guessFromAddress(url: string): PageMeta | null {
  const address = new URL(url)
  const segments = address.pathname.split('/').filter(Boolean)
  const site = address.hostname.replace(/^www\./, '')
  let slug: string | undefined
  let kind: PageMeta['kind'] = 'product'
  if (isAmazon(address)) {
    const dp = segments.indexOf('dp')
    slug = dp > 0 ? segments[dp - 1] : undefined
    if (dp >= 0 && /^\d{9}[\dX]$/i.test(segments[dp + 1] ?? '')) kind = 'book'
  } else {
    const at = segments.findIndex((s) => /^products?$/i.test(s))
    slug = at >= 0 ? segments[at + 1] : undefined
  }
  const title = slug ? slugTitle(slug) : null
  return title ? { kind, title, description: null, highlight: null, siteName: site, image: null } : null
}

/** A preview as a reader sees it. */
export type LinkPreview = {
  url: string
  title: string
  description: string | null
  siteName: string | null
  kind: LinkPreviewKind
  /** The one fact the card puts forward: a price, a date, an @handle, a running time. */
  highlight: string | null
  image: { src: string; width: number; height: number } | null
  /** Of a `post` (one on X) only: when it was posted, and whether it has pictures or a video to see there. */
  postedAt?: string | null
  hasMedia?: boolean
}

export type LinkPreviewRow = {
  url: string
  title: string
  description: string | null
  siteName: string | null
  kind: LinkPreviewKind
  highlight: string | null
  imageId: string | null
  imageWidth: number | null
  imageHeight: number | null
  /** A Date from the table, or as Postgres writes one in JSON. */
  postedAt: Date | string | null
  hasMedia: boolean
}

export const toLinkPreview = (row: LinkPreviewRow | null): LinkPreview | null =>
  row
    ? {
        url: row.url,
        title: row.title,
        description: row.description,
        siteName: row.siteName,
        kind: row.kind,
        highlight: row.highlight,
        image:
          row.imageId && row.imageWidth && row.imageHeight
            ? { src: linkImagePath(row.imageId), width: row.imageWidth, height: row.imageHeight }
            : null,
        ...(row.kind === 'post' ? { postedAt: row.postedAt ? new Date(row.postedAt).toISOString() : null, hasMedia: row.hasMedia } : {}),
      }
    : null

/**
 * A post's preview card as JSON, for any query with the post in scope: its first
 * address's preview, when one has been read. `linkUrl` is the post's `link_url`.
 */
export const linkPreviewOf = (linkUrl: SQL) =>
  sql<LinkPreviewRow | null>`case when ${linkUrl} is null then null else (
    select json_build_object('url', lp.url, 'title', lp.title, 'description', lp.description, 'siteName', lp.site_name, 'kind', lp.kind, 'highlight', lp.highlight,
      'imageId', lp.image_id, 'imageWidth', lp.image_width, 'imageHeight', lp.image_height, 'postedAt', lp.posted_at, 'hasMedia', lp.has_media)
    from link_previews lp where lp.url = ${linkUrl} and lp.status = 'ready') end`
