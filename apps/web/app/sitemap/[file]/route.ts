import { connection } from 'next/server'
import { sitemapPart, urlSet } from '@/lib/search'
import { sitemapEntries, xmlResponse } from '@/lib/sitemap'

/**
 * One of the sitemaps /sitemap.xml names (docs/adr/0045): /sitemap/pages.xml for
 * the site's own pages, /sitemap/posts-<n>.xml and /sitemap/profiles-<n>.xml for
 * pages of members' posts and profiles, at most 50,000 addresses each. Any other
 * name, or a page past the last, is not found. Per request, because one build
 * serves staging and production and only the server knows its address.
 */
export async function GET(_request: Request, { params }: RouteContext<'/sitemap/[file]'>) {
  await connection()
  const { file } = await params
  const part = file.endsWith('.xml') ? sitemapPart(file.slice(0, -'.xml'.length)) : null
  const entries = part && (await sitemapEntries(part))
  if (!entries) return new Response('Not Found', { status: 404, headers: { 'Cache-Control': 'no-store' } })
  return xmlResponse(urlSet(entries))
}
