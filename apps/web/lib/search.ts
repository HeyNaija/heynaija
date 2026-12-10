// What search engines are told: robots.txt (app/robots.ts) and the sitemap
// (app/sitemap.ts). Kept free of Next so that tests/search.test.mjs can load it.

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
 * added by app/sitemap.ts when the API says they are open.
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
