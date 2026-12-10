import { connection } from 'next/server'
import { siteOrigin } from '@/lib/previews'
import { sitemapIds, sitemapIndex } from '@/lib/search'
import { sitemapPages, xmlResponse } from '@/lib/sitemap'

/**
 * /sitemap.xml, the address robots.txt gives: an index of the sitemaps at
 * /sitemap/<id>.xml (app/sitemap/[file]/route.ts), the site's own pages and the
 * pages of posts and profiles (docs/adr/0045). Per request, as they are.
 */
export async function GET() {
  await connection()
  return xmlResponse(sitemapIndex(siteOrigin, sitemapIds(await sitemapPages())))
}
