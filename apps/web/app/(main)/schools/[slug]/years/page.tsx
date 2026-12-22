import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { Suspense } from 'react'
import { PostsSkeleton } from '@/app/ui/post-item'
import { SchoolEntryForm } from '@/app/ui/schools/school-entry-form'
import { yearsHref } from '@/lib/schools'
import { getSchool } from '@/lib/schools-server'
import { lagosYear, orNotFound, schoolsMember } from '../../_components/gate'

const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/

export const metadata: Metadata = { title: 'Your years', robots: { index: false } }

/**
 * Your years at one of your schools, who can find you there and how people there knew
 * you (docs/adr/0050, 0051, 0055), and Remove. The school's page shows them in a line
 * that opens this. A school that is not yours asks for your years on its own page.
 */
export default function SchoolYearsPage({ params }: PageProps<'/schools/[slug]/years'>) {
  return (
    <div className="page-stack">
      <Suspense fallback={<PostsSkeleton />}>
        <Years params={params} />
      </Suspense>
    </div>
  )
}

async function Years({ params }: Pick<PageProps<'/schools/[slug]/years'>, 'params'>) {
  const { slug } = await params
  if (!SLUG.test(slug) || slug.length > 80) notFound()
  await schoolsMember(`/schools/${slug}/years`)
  const school = await orNotFound(getSchool(slug))
  if (!school) notFound()
  if (school.mergedInto) redirect(yearsHref(school.mergedInto))
  const schoolHref = `/schools/${encodeURIComponent(school.slug)}`
  if (!school.mine) redirect(schoolHref)
  return (
    <>
      <header className="page-intro">
        <p className="page-eyebrow [overflow-wrap:anywhere]">
          <Link href={schoolHref} className="hover:underline">
            {school.name}
          </Link>
        </p>
        <h1 className="page-title">Your years here</h1>
        <p className="page-description">You can change your years 3 times a month at each school.</p>
      </header>
      <section className="content-panel" aria-label="Your years here">
        <SchoolEntryForm slug={school.slug} kind={school.kind} places={school.places} thisYear={lagosYear()} mine={school.mine} />
      </section>
    </>
  )
}
