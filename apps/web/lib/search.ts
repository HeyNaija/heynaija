// What search engines are told: robots.txt (app/robots.ts) and the sitemap, an
// index (app/sitemap.xml/route.ts) of the sitemaps at /sitemap/<id>.xml
// (app/sitemap/[file]/route.ts). Kept free of Next so that tests/search.test.mjs
// can load it.

import type { MetadataRoute } from 'next'

/**
 * The one address search engines may index. Staging and copies on a laptop ask
 * them to stay out, or their pages would compete with the real ones in results.
 * The web server is told only its address (WEB_PUBLIC_URL), so the address decides.
 */
export const SEARCH_ORIGIN = 'https://heynaija.ng'

export const inSearch = (origin: URL) => origin.origin === SEARCH_ORIGIN

/**
 * The fetchers that draw link previews, by the names they look for in robots.txt.
 * They may read every page wherever the site runs, staging too, so a link shared
 * from there still shows its preview. (iMessage's fetcher calls itself
 * facebookexternalhit and Twitterbot; Bluesky's and Mastodon's do not read robots.txt.)
 */
export const PREVIEW_FETCHERS = [
  'Twitterbot',
  'facebookexternalhit',
  'Facebot',
  'meta-externalfetcher',
  'WhatsApp',
  'TelegramBot',
  'Slackbot',
  'Slackbot-LinkExpanding',
  'Discordbot',
  'LinkedInBot',
  'Pinterestbot',
  'redditbot',
  'Embedly',
  'Iframely',
  'SkypeUriPreview',
] as const

/**
 * What search engines are asked to leave alone on the real site: the API and
 * Kratos, pages for members only, and search results (Google asks sites to keep
 * their own search results out of its own).
 */
export const NOT_FOR_SEARCH = ['/api/', '/kratos/', '/settings', '/notifications', '/bookmarks', '/mod', '/report', '/welcome', '/logout', '/search'] as const

/** robots.txt for the site at `origin`. */
export function robotsFor(origin: URL): MetadataRoute.Robots {
  const preview = { userAgent: [...PREVIEW_FETCHERS], allow: '/' }
  if (!inSearch(origin)) return { rules: [preview, { userAgent: '*', disallow: '/' }] }
  return {
    rules: [preview, { userAgent: '*', allow: '/', disallow: [...NOT_FOR_SEARCH] }],
    sitemap: new URL('/sitemap.xml', origin).toString(),
  }
}

/**
 * The site's own pages in the sitemap: open to everyone, in search, and there
 * whatever the flags say. Flagged pages (the election guide, Keke's sources) are
 * added by lib/sitemap.ts when the API says they are open.
 */
export const SITEMAP_PAGES = [
  '/',
  '/about',
  '/about/discover',
  '/about/highlights',
  '/about/keke',
  '/c',
  '/rules',
  '/terms',
  '/privacy',
  '/charter',
  '/child-safety',
  '/licence',
  '/governance',
  '/governance/constitution',
  '/governance/membership',
  '/governance/verification',
  '/ideas',
  '/progress',
] as const

/**
 * How many pages of posts and of profiles the API lists for the sitemap (GET
 * /v1/sitemap, docs/adr/0045). Each page holds at most 50,000 addresses, the most
 * one sitemap may hold.
 */
export type SitemapPages = { posts: number; profiles: number }

/** One sitemap: the site's own pages, or a page of the API's posts or profiles. */
export type SitemapPart = { kind: 'pages' } | { kind: 'posts' | 'profiles'; page: number }

const pageIds = (kind: 'posts' | 'profiles', pages: number) => Array.from({ length: pages }, (_, i) => `${kind}-${i + 1}`)

/**
 * The sitemaps the index names, each served at /sitemap/<id>.xml: the site's own
 * pages first, then the posts' pages, then the profiles'.
 */
export const sitemapIds = (pages: SitemapPages): string[] => ['pages', ...pageIds('posts', pages.posts), ...pageIds('profiles', pages.profiles)]

/** Which sitemap an id names; null for one the site never names. */
export function sitemapPart(id: string): SitemapPart | null {
  if (id === 'pages') return { kind: 'pages' }
  const page = /^(posts|profiles)-([1-9][0-9]{0,5})$/.exec(id)
  return page ? { kind: page[1] as 'posts' | 'profiles', page: Number(page[2]) } : null
}

const escapeXml = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

/** A sitemap: each address, with when it last changed where that is known. */
export function urlSet(entries: readonly { url: string; lastModified?: string }[]): string {
  const urls = entries.map(
    (entry) => `<url>\n<loc>${escapeXml(entry.url)}</loc>\n${entry.lastModified ? `<lastmod>${escapeXml(entry.lastModified)}</lastmod>\n` : ''}</url>\n`,
  )
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('')}</urlset>\n`
}

/** /sitemap.xml for the site at `origin`: a sitemap index naming each of `ids`. */
export function sitemapIndex(origin: URL, ids: readonly string[]): string {
  const sitemaps = ids.map((id) => `<sitemap>\n<loc>${escapeXml(new URL(`/sitemap/${id}.xml`, origin).toString())}</loc>\n</sitemap>\n`)
  return `<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${sitemaps.join('')}</sitemapindex>\n`
}
