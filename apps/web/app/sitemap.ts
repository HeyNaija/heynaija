import type { MetadataRoute } from 'next'
import { connection } from 'next/server'
import type { Community } from '@/lib/api'
import { siteOrigin } from '@/lib/previews'
import { SITEMAP_PAGES } from '@/lib/search'
import { isSourceContents, sourceHref, unitHref, type SourceSummary } from '@/lib/sources'
import { asVisitor } from '@/lib/visitor-api'

/**
 * The pages search engines are pointed to: the site's own pages, every community,
 * and each section of Keke's sources while they are open. Members' posts and
 * profiles are found through the links on these and on each other. Asked of the
 * API as a visitor, so it lists only what anyone may see, the same for whoever asks.
 */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  await connection()
  const at = (path: string) => ({ url: new URL(path, siteOrigin).toString() })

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

  return [
    ...SITEMAP_PAGES.map(at),
    ...(guides?.election ? [at('/election')] : []),
    // The API lists a visitor no community marked sensitive (ADR 0020).
    ...(communities ?? []).map((c) => at(`/c/${encodeURIComponent(c.slug)}`)),
    ...(contents.some(Boolean) ? [at('/sources')] : []),
    ...contents.flatMap((source) =>
      source ? [at(sourceHref(source.id)), ...source.contents.map((unit) => at(unitHref(source.id, unit.slug)))] : [],
    ),
  ]
}
