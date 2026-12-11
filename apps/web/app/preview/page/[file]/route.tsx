import { connection } from 'next/server'
import { PAGE_COPY, type PageCard as PageName } from '@/lib/previews'
import { wordmark } from '@/lib/preview-cards/assets'
import { PageCard } from '@/lib/preview-cards/cards'
import { fileStem, noPicture, previewJpeg } from '@/lib/preview-cards/render'

/** A day: the words are fixed, and the address changes with the design (PREVIEW_DESIGN). */
const KEEP_SECONDS = 86_400

/** The picture of one of the site's own pages (/preview/page/<name>.jpg), from PAGE_COPY alone. */
export async function GET(_request: Request, { params }: RouteContext<'/preview/page/[file]'>) {
  await connection()
  const name = fileStem((await params).file)
  if (!name || !Object.hasOwn(PAGE_COPY, name)) return noPicture()
  const copy = PAGE_COPY[name as PageName]
  return previewJpeg(<PageCard wordmark={await wordmark()} eyebrow={copy.eyebrow} title={copy.title} line={copy.line} />, KEEP_SECONDS)
}
