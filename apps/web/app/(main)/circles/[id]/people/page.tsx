import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Suspense } from 'react'
import { PostsSkeleton } from '@/app/ui/post-item'
import { HiddenNotices, SchoolPersonRow } from '@/app/ui/schools/school-people'
import { circlePeopleHref, isCircleId } from '@/lib/circles'
import { getCircle, getCirclePeople } from '@/lib/circles-server'
import { orNotFound, schoolsMember } from '../../../schools/_components/gate'
import { CircleHeader, CircleRefused } from '../../_components/circle-parts'

type Props = PageProps<'/circles/[id]/people'>

const HANDLE = /^[a-z0-9_]{3,20}$/
/** People per page; "More people" opens the next. */
const PAGE = 30

// Members of the circle only, never indexed (docs/adr/0053).
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params
  const circle = isCircleId(id) ? await getCircle(id).catch(() => null) : null
  return { title: circle && !('refused' in circle) ? `People · ${circle.name}` : 'Circle', robots: { index: false } }
}

/** A circle's people (docs/adr/0053), the newest to add the school first. */
export default function CirclePeoplePage(props: Props) {
  return (
    <div className="page-stack">
      <Suspense fallback={<PostsSkeleton />}>
        <CirclePeopleView {...props} />
      </Suspense>
    </div>
  )
}

async function CirclePeopleView({ params, searchParams }: Props) {
  const [{ id }, query] = await Promise.all([params, searchParams])
  if (!isCircleId(id)) notFound()
  const here = circlePeopleHref(id)
  await schoolsMember(here)
  const circle = await orNotFound(getCircle(id))
  if ('refused' in circle) return <CircleRefused code={circle.refused} />
  if (!circle.joined) return <CircleHeader circle={circle} done={query.done} tab="people" />

  const cursor = typeof query.cursor === 'string' && query.cursor.length <= 200 ? query.cursor : undefined
  const page = await orNotFound(getCirclePeople(circle.id, PAGE, cursor))
  if ('refused' in page) return <CircleRefused code={page.refused} />
  const justHid = typeof query.hidden === 'string' && HANDLE.test(query.hidden) ? query.hidden : null

  return (
    <>
      <CircleHeader circle={circle} done={query.done} tab="people" />
      <section id="people" className="content-panel flex flex-col gap-3" aria-label={`People in ${circle.name}`}>
        <HiddenNotices slug={circle.school.slug} back={here} hidden={0} justHid={justHid} shown={query.shown === '1'} />
        {page.total !== null ? (
          <p className="text-sm text-muted">
            {page.total === 0 ? 'No one else yet' : page.total === 1 ? '1 other person' : `${page.total.toLocaleString('en-NG')} other people`}
          </p>
        ) : null}
        {page.members.length ? (
          <ul className="follow-list" aria-label={`People in ${circle.name}`}>
            {page.members.map((person) => (
              <SchoolPersonRow key={person.handle} person={person} slug={circle.school.slug} back={here} />
            ))}
          </ul>
        ) : null}
        <p className="field-hint">
          “I don’t know this person” hides someone from your lists at {circle.school.name}, here included. Nobody is told.
        </p>
        {page.cursor ? (
          <Link href={`${here}?cursor=${encodeURIComponent(page.cursor)}`} prefetch={false} className="btn btn-secondary btn-block">
            More people
          </Link>
        ) : cursor ? (
          <Link href={here} prefetch={false} className="text-sm font-semibold text-accent-strong hover:underline">
            Back to the start of the list
          </Link>
        ) : null}
      </section>
    </>
  )
}
