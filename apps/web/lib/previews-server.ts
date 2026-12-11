import type { Metadata } from 'next'
import { connection } from 'next/server'
import { PAGE_COPY, type PageCard, pageCardImage, siteOpenGraph } from './previews'

/**
 * The preview of one of the site's own pages: its own picture (PAGE_COPY), on the
 * large card that shows it. For `generateMetadata`, never a `metadata` object: one
 * build serves staging and production, so a picture's address prerendered by
 * `next build` is the build machine's (http://127.0.0.1:3000/...), which no preview
 * fetcher can load. This waits for a request, when the address is the site's.
 *
 * The preview's title and description are the picture's words unless `words` gives
 * others, for a page that shares another's picture. `url` is the page's own address,
 * which previews and search engines treat as the one address of the page.
 */
export async function sitePicturePreview(
  page: PageCard = 'home',
  words: { title?: string; description?: string; url?: string } = {},
): Promise<Pick<Metadata, 'openGraph' | 'twitter' | 'alternates'>> {
  await connection()
  const image = pageCardImage(page)
  const title = words.title ?? PAGE_COPY[page].title
  const description = words.description ?? PAGE_COPY[page].line
  return {
    ...(words.url ? { alternates: { canonical: words.url } } : {}),
    openGraph: { ...siteOpenGraph, type: 'website', title, description, ...(words.url ? { url: words.url } : {}), images: [image] },
    twitter: { card: 'summary_large_image', title, description, images: [image] },
  }
}
