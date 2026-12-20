import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { Suspense } from 'react'
import { LockIcon, PreviousIcon } from '@/app/ui/icons'
import { PostsSkeleton } from '@/app/ui/post-item'
import { SuggestChangeForms } from '@/app/ui/schools/suggest-change-forms'
import { changeHref, historyHref } from '@/lib/schools'
import { getSchool, getSchoolPlaces } from '@/lib/schools-server'
import { lagosYear, orNotFound, schoolsMember } from '../../_components/gate'

const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/

// Members only, never indexed (docs/adr/0052).
export async function generateMetadata({ params }: PageProps<'/schools/[slug]/change'>): Promise<Metadata> {
  const { slug } = await params
  const school = SLUG.test(slug) ? await getSchool(slug).catch(() => null) : null
  return { title: school ? `Suggest a change · ${school.name}` : 'Suggest a change', robots: { index: false } }
}

/**
 * Suggest a change (docs/adr/0052): one form for each kind of change to a school's
 * names, places and details. For members who have the school on their list, while
 * it is not locked.
 */
export default function SuggestChangePage({ params }: PageProps<'/schools/[slug]/change'>) {
  return (
    <div className="page-stack">
      <Suspense fallback={<PostsSkeleton />}>
        <SuggestChange params={params} />
      </Suspense>
    </div>
  )
}

async function SuggestChange({ params }: Pick<PageProps<'/schools/[slug]/change'>, 'params'>) {
  const { slug } = await params
  if (!SLUG.test(slug) || slug.length > 80) notFound()
  await schoolsMember(changeHref(slug))
  const [school, places] = await orNotFound(Promise.all([getSchool(slug), getSchoolPlaces()]))
  if (!school) notFound()
  // Changes to a merged school are made at the school it joined.
  if (school.mergedInto) redirect(changeHref(school.mergedInto))
  const schoolHref = `/schools/${encodeURIComponent(school.slug)}`
  const historyLink = (
    <Link href={historyHref(school.slug)} prefetch={false} className="font-semibold text-accent-strong hover:underline">
      History
    </Link>
  )

  return (
    <>
      <header className="page-intro">
        <Link href={schoolHref} prefetch={false} className="inline-flex items-center gap-1 text-sm font-medium text-muted hover:text-ink hover:underline">
          <PreviousIcon size={16} /> <span className="[overflow-wrap:anywhere]">{school.name}</span>
        </Link>
        <h1 className="page-title mt-3">Suggest a change</h1>
        <p className="page-description">
          Members correct the list of schools themselves. Each form sends one change. Everything is kept on the school’s History
          page, where any change can be undone.
        </p>
      </header>

      {!school.mine ? (
        <section className="content-panel flex flex-col gap-3" aria-label="Not on your list">
          <p className="text-[15px]">Add this school to your schools to suggest changes to it.</p>
          <p>
            <Link href={schoolHref} prefetch={false} className="font-semibold text-accent-strong hover:underline">
              Back to the school
            </Link>
          </p>
        </section>
      ) : school.locked ? (
        <section className="content-panel flex flex-col gap-3" aria-label="Locked">
          <p className="flex items-start gap-2 text-[15px]">
            <span className="mt-0.5 shrink-0 text-muted" aria-hidden="true">
              <LockIcon size={16} />
            </span>
            <span>
              Site moderators locked this school’s details, so nobody can suggest changes for now. Members can still add it to their
              schools.
            </span>
          </p>
          <p className="text-sm">See what changed on its {historyLink} page.</p>
        </section>
      ) : (
        <>
          <section className="content-panel flex flex-col gap-2" aria-labelledby="change-how-heading">
            <h2 id="change-how-heading" className="section-title">
              How your change goes live
            </h2>
            {school.people === 0 ? (
              <p className="text-[15px]">
                You are the only member who has this school on their list, so your change goes live at once. Members who add it
                later can undo it.
              </p>
            ) : (
              <p className="text-[15px]">
                Other members who have this school answer first. It goes live when one of them says Yes, or after 3 days if nobody
                says No.
              </p>
            )}
            <p className="text-sm text-muted">
              Only one change at a time can wait for each name, each place and the details. Answer a waiting change on the{' '}
              {historyLink} page first.
            </p>
          </section>
          <SuggestChangeForms
            slug={school.slug}
            names={[
              ...school.names.map((n) => ({ ...n, shortForm: false })),
              ...school.shortForms.map((s) => ({ ...s, shortForm: true, fromYear: null, toYear: null })),
            ]}
            sites={school.places}
            details={{ kind: school.kind, openedYear: school.openedYear, operating: school.operating, closedYear: school.closedYear }}
            places={places}
            thisYear={lagosYear()}
          />
        </>
      )}
    </>
  )
}
