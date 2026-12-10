import 'server-only'
import type { Community } from './api'
import { siteOrigin } from './previews'
import { SITEMAP_PAGES, type SitemapPages, type SitemapPart } from './search'
import { isSourceContents, sourceHref, unitHref, type SourceSummary } from './sources'
import { asVisitor } from './visitor-api'

// What the sitemaps list (docs/adr/0045), asked of the API as a visitor: what
// anyone signed out may open, the same for whoever asks. The API keeps its lists
// of posts and profiles for an hour, but working one out afresh reads every post
// once, so those are given longer than a page is.

const SITEMAP_TIMEOUT_MS = 20_000

type Entry = { url: string; lastModified?: string }

const at = (path: string) => new URL(path, siteOrigin).toString()

/** How many pages of posts and of profiles there are. */
export const sitemapPages = async (): Promise<SitemapPages> =>
  (await asVisitor<SitemapPages>('/v1/sitemap', { timeoutMs: SITEMAP_TIMEOUT_MS })) ?? { posts: 0, profiles: 0 }

/** The addresses in one sitemap; null when the API has no such page. */
export async function sitemapEntries(part: SitemapPart): Promise<Entry[] | null> {
  if (part.kind === 'pages') return sitePages()
  if (part.kind === 'posts') {
    const body = await asVisitor<{ posts: { id: string; at: string }[] }>(`/v1/sitemap/posts/${part.page}`, { timeoutMs: SITEMAP_TIMEOUT_MS })
    return body && body.posts.map((post) => ({ url: at(`/p/${post.id}`), lastModified: post.at }))
  }
  const body = await asVisitor<{ profiles: { handle: string; at: string }[] }>(`/v1/sitemap/profiles/${part.page}`, { timeoutMs: SITEMAP_TIMEOUT_MS })
  return body && body.profiles.map((profile) => ({ url: at(`/u/${encodeURIComponent(profile.handle)}`), lastModified: profile.at }))
}

/** The site's own pages, every community, and each section of Keke's sources while they are open. */
async function sitePages(): Promise<Entry[]> {
  const [communities, guides, sources] = await Promise.all([
    asVisitor<Community[]>('/v1/communities').catch(() => null),
    asVisitor<{ election: boolean }>('/v1/keke/guides').catch(() => null),
    asVisitor<{ sources: SourceSummary[] }>('/v1/keke/sources').catch(() => null),
  ])
  const contents = await Promise.all(
    (sources?.sources ?? []).map((source) =>
      asVisitor<unknown>(`/v1/keke/sources/${encodeURIComponent(source.id)}`)
        .then((body) => (isSourceContents(body) ? body : null))
        .catch(() => null),
    ),
  )
  const page = (path: string) => ({ url: at(path) })

  return [
    ...SITEMAP_PAGES.map(page),
    ...(guides?.election ? [page('/election')] : []),
    // The API lists a visitor no community marked sensitive (ADR 0020).
    ...(communities ?? []).map((c) => page(`/c/${encodeURIComponent(c.slug)}`)),
    ...(contents.some(Boolean) ? [page('/sources')] : []),
    ...contents.flatMap((source) =>
      source ? [page(sourceHref(source.id)), ...source.contents.map((unit) => page(unitHref(source.id, unit.slug)))] : [],
    ),
  ]
}

/** A sitemap or the index, as search engines fetch them: XML, drawn per request. */
export const xmlResponse = (body: string) =>
  new Response(body, { headers: { 'Content-Type': 'application/xml', 'Cache-Control': 'public, max-age=0, must-revalidate' } })
