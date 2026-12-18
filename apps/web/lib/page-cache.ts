// Signed-out pages kept for 30 seconds by the proxy container in front of the web app
// (docs/adr/0043, infra/deploy/proxy/nginx.conf). The proxy keeps a page only when the
// request had no cookie (Cloudflare's own aside) and the web app marked the answer.
// This file says which pages are marked, and is kept free of Next so it can be tested
// (tests/page-cache.test.mjs, which also checks that nginx.conf agrees with it).

/** The mark, and its only value. The proxy removes it before the page leaves. */
export const CACHEABLE_HEADER = 'X-HeyNaija-Cacheable'
export const CACHEABLE_VALUE = 'signed-out'

/** Kratos's session cookie (infra/kratos/kratos.yml). A request with it is never marked. */
export const SESSION_COOKIE = 'hn_session'

/**
 * The pages that may be kept, in Next.js's `headers()` path syntax: where a shared link
 * lands, and the site's own pages. Each one is drawn the same for every visitor with no
 * cookie: no nonce, no token, nothing of a member's, no cookie set (checked 9 December
 * 2026, docs/adr/0043). Left out on purpose:
 * - sign-in and sign-up (Kratos's flows and its CSRF cookie), Settings and every page
 *   for members only;
 * - /search, whose answer for a visitor can be the "too many searches" error of the
 *   address that asked;
 * - /games and /gists, whose gate (proxy.ts) asks the API on every request and turns a
 *   slow answer into "page not found".
 * Before adding a page here, check it the same way.
 */
export const KEPT_PAGES = [
  '/',
  '/p/:id',
  '/u/:handle',
  '/c',
  '/c/:slug',
  '/hashtag/:tag',
  '/ideas',
  '/topics',
  '/election',
  '/promises',
  '/promises/:leader',
  '/progress',
  '/about',
  '/about/:page',
  '/rules',
  '/terms',
  '/privacy',
  '/charter',
  '/child-safety',
  '/licence',
  '/governance',
  '/governance/:page',
  '/sources',
  '/sources/:source',
  '/sources/:source/:unit',
] as const

/** The rules for next.config.ts's `headers()`: mark these pages when there is no session cookie. */
export function keptPageHeaders() {
  return KEPT_PAGES.map((source) => ({
    source,
    missing: [{ type: 'cookie' as const, key: SESSION_COOKIE }],
    headers: [{ key: CACHEABLE_HEADER, value: CACHEABLE_VALUE }],
  }))
}

/** Next.js 16.4's own list of the fetchers below (next/dist/shared/lib/router/utils/is-bot). */
export const NEXT_HTML_LIMITED_BOTS =
  '[\\w-]+-Google|Google-[\\w-]+|Chrome-Lighthouse|Slurp|DuckDuckBot|baiduspider|yandex|sogou|bitlybot|tumblr|vkShare|quora link preview|redditbot|ia_archiver|Bingbot|BingPreview|applebot|facebookexternalhit|facebookcatalog|Twitterbot|LinkedInBot|Slackbot|Discordbot|WhatsApp|SkypeUriPreview|Yeti|googleweblight'

/**
 * Link-preview fetchers Next.js's list leaves out, which read only <head> too:
 * Telegram's, Bluesky's (Cardyb), Mastodon's (each server fetches a link once a
 * post with it reaches it), Pinterest's, Embedly's and Iframely's (behind many
 * sites' embeds) and Snapchat's. Names their apps' own browsers do not carry, so
 * members reading in those apps still get pages that stream.
 */
export const MORE_PREVIEW_FETCHERS = 'TelegramBot|Bluesky|Mastodon|Pinterestbot|Embedly|Iframely|Snap URL Preview'

/**
 * The link-preview fetchers and search robots that Next.js gives the page's title and
 * preview inside <head>, drawn before anything is sent, instead of after it: they read
 * only what the first HTML holds. Every other visitor gets them after <head>. So the
 * page differs, and the proxy keeps the two apart, matching the same list
 * ($heynaija_preview_bot in nginx.conf). Next.js's own list and ours, given to it as
 * `htmlLimitedBots` so that a Next.js upgrade cannot change it without this file.
 */
export const HTML_LIMITED_BOTS = new RegExp(`${NEXT_HTML_LIMITED_BOTS}|${MORE_PREVIEW_FETCHERS}`, 'i')

type FailedRequest = { path: string; method: string; headers: Record<string, string | string[] | undefined> }

/**
 * The path to forget when drawing a page failed, or null. Next.js sends a page's status
 * before it draws it, so a page that failed part way still comes as a 200 and the proxy
 * would keep it. Only a visitor's page (GET or HEAD with no session cookie) can be kept.
 * The path is as it came, without its query: the proxy forgets every page under it.
 */
export function pathToForget(request: FailedRequest, routeType: string): string | null {
  if (routeType !== 'render') return null
  if (request.method !== 'GET' && request.method !== 'HEAD') return null
  const cookie = request.headers.cookie
  const cookies = Array.isArray(cookie) ? cookie.join('; ') : (cookie ?? '')
  if (cookies.split(';').some((part) => part.trim().startsWith(`${SESSION_COOKIE}=`))) return null
  const path = request.path.split('?')[0]
  return path.startsWith('/') ? path : null
}

/**
 * Tells the proxy to forget a visitor's page that failed (POST /pages/forget on its
 * port 8081, PAGE_CACHE_FORGET_URL in compose.yml). Unset where no proxy runs:
 * development and CI. Never throws: the page has failed already.
 */
export async function forgetFailedPage(request: FailedRequest, routeType: string): Promise<void> {
  const url = process.env.PAGE_CACHE_FORGET_URL
  const path = url ? pathToForget(request, routeType) : null
  if (!url || !path) return
  try {
    const res = await fetch(url, { method: 'POST', body: path, signal: AbortSignal.timeout(2000) })
    await res.body?.cancel()
  } catch {
    // The proxy keeps the page at most 30 seconds.
  }
}
