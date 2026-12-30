import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Suspense } from 'react'
import { PolicyPage } from '@/app/ui/policy-page'
import { PostsSkeleton } from '@/app/ui/post-item'
import { getSources } from '@/lib/api'
import { sitePicturePreview } from '@/lib/previews-server'
import { sourceHref } from '@/lib/sources'
import { AboutCopy, SourcesFooter, SourcesNotice } from './_parts'

/** Not found, and so not described, while the flag is off. */
export async function generateMetadata(): Promise<Metadata> {
  if ((await getSources()).length === 0) return { robots: { index: false } }
  return {
    title: 'What Keke quotes from',
    description:
      'The documents Keke, HeyNaija’s help bot, quotes when it answers. Each is kept section by section, with where the copy came from and whether a person has checked it.',
    ...(await sitePicturePreview('sources', { url: '/sources' })),
  }
}

/**
 * Keke's sources: the documents Keke quotes, one card each (the API's sources,
 * apps/api/src/keke/sources.ts). Not found while their flag is off, which the API
 * says by listing none.
 */
export default function SourcesPage() {
  return (
    <Suspense fallback={<PostsSkeleton />}>
      <Sources />
    </Suspense>
  )
}

async function Sources() {
  const sources = await getSources()
  if (sources.length === 0) notFound()

  return (
    <PolicyPage
      eyebrow="Keke’s sources"
      title="What Keke quotes from"
      summary="Keke is HeyNaija’s help bot. It answers some questions by quoting a document. It names the section and links to its exact words on these pages. Each copy says where it came from and whether a person has checked it."
      draft={false}
      contents={sources.length > 1}
      numbered={false}
      notice={<SourcesNotice sources={sources} />}
      footer={<SourcesFooter list />}
      sections={sources.map((source) => ({
        id: source.id,
        title: source.title,
        body: (
          <>
            <AboutCopy source={source} />
            <p>
              <Link href={sourceHref(source.id)}>Read the contents</Link>. It lists all {source.units} sections
              {source.kind === 'history' ? '' : ' and parts'}, each with its own page.
            </p>
          </>
        ),
      }))}
    />
  )
}
