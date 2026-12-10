import type { MetadataRoute } from 'next'
import { connection } from 'next/server'
import { siteOrigin } from '@/lib/previews'
import { robotsFor } from '@/lib/search'

/**
 * robots.txt (lib/search.ts): search engines on the real site only, link-preview
 * fetchers everywhere. Per request, because one build serves staging and
 * production and only the server knows which it is. Cloudflare adds its own
 * lines above these.
 */
export default async function robots(): Promise<MetadataRoute.Robots> {
  await connection()
  return robotsFor(siteOrigin)
}
