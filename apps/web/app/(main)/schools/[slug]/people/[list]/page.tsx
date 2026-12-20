import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { Suspense } from 'react'
import { PreviousIcon } from '@/app/ui/icons'
import { PostsSkeleton } from '@/app/ui/post-item'
import { HiddenNotices, PeopleRows } from '@/app/ui/schools/school-people'
import { PEOPLE_LISTS, type PeopleList, peopleHref, peopleListHint, peopleListsFor, peopleListTitle, setYearOf } from '@/lib/schools'
import { getSchool, getSchoolPeople } from '@/lib/schools-server'
import { orNotFound, schoolsMember } from '../../../_components/gate'

const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/
const HANDLE = /^[a-z0-9_]{3,20}$/
/** People per page; "More people" opens the next. */
const PAGE = 30

const listOf = (value: string): PeopleList | null => ((PEOPLE_LISTS as readonly string[]).includes(value) ? (value as PeopleList) : null)

// Members only, never indexed (docs/adr/0051).
export async function generateMetadata({ params }: PageProps<'/schools/[slug]/people/[list]'>): Promise<Metadata> {
  const { slug, list } = await params
  const which = listOf(list)
  const school = SLUG.test(slug) && which ? await getSchool(slug).catch(() => null) : null
  const title = school && which && school.mine ? `${peopleListTitle(which, setYearOf(school.mine) ?? school.mine.endYear)} · ${school.name}` : 'Find your set'
  return { title, robots: { index: false } }
}

/** One list of people at one of your schools, a page at a time (docs/adr/0051). */
export default function PeopleListPage({ params, searchParams }: PageProps<'/schools/[slug]/people/[list]'>) {
  return (
    <div className="page-stack">
      <Suspense fallback={<PostsSkeleton />}>
        <PeopleListView params={params} searchParams={searchParams} />
      </Suspense>
    </div>
  )
}

async function PeopleListView({ params, searchParams }: Pick<PageProps<'/schools/[slug]/people/[list]'>, 'params' | 'searchParams'>) {
  const { slug, list: raw } = await params
  const list = listOf(raw)
  if (!SLUG.test(slug) || slug.length > 80 || !list) notFound()
  const here = peopleHref(slug, list)
  await schoolsMember(here)
  const school = await orNotFound(getSchool(slug))
  if (!school) notFound()
  const schoolHref = `/schools/${encodeURIComponent(school.slug)}`
  // Not yours, Only me, or a list you do not get: the school's page says why.
  if (!school.mine || school.mine.findable === 'only_me' || !peopleListsFor(school.mine).includes(list)) redirect(`${schoolHref}#people`)
  const query = await searchParams
  const cursor = typeof query.cursor === 'string' && query.cursor.length <= 200 ? query.cursor : undefined
  const answer = await orNotFound(getSchoolPeople(school.slug, list, PAGE, cursor))
  if ('refused' in answer && answer.refused !== 'busy') redirect(`${schoolHref}#people`)
  const justHid = typeof query.hidden === 'string' && HANDLE.test(query.hidden) ? query.hidden : null
  const setYear = setYearOf(school.mine) ?? school.mine.endYear
  const title = peopleListTitle(list, setYear)

  return (
    <>
      <header className="page-intro">
        <Link href={schoolHref} prefetch={false} className="inline-flex items-center gap-1 text-sm font-medium text-muted hover:text-ink hover:underline">
          <PreviousIcon size={16} /> {school.name}
        </Link>
        <h1 className="page-title mt-3">{title}</h1>
        <p className="page-description">{peopleListHint(list)} You and they see each other, or neither does.</p>
      </header>
      <section id="people" className="content-panel flex flex-col gap-3" aria-label={title}>
        <HiddenNotices slug={school.slug} back={here} hidden={school.mine.hidden} justHid={justHid} shown={query.shown === '1'} />
        {'refused' in answer ? (
          <p className="field-hint">Too many lists were opened in a short time. Wait a minute and reload the page.</p>
        ) : (
          <>
            {answer.total !== null ? (
              <p className="text-sm text-muted">{answer.total === 1 ? '1 person' : `${answer.total.toLocaleString('en-NG')} people`}</p>
            ) : null}
            <PeopleRows people={answer.members} list={list} setYear={setYear} slug={school.slug} back={here} />
            {answer.cursor ? (
              <Link href={peopleHref(school.slug, list, answer.cursor)} prefetch={false} className="btn btn-secondary btn-block">
                More people
              </Link>
            ) : cursor ? (
              <Link href={here} prefetch={false} className="text-sm font-semibold text-accent-strong hover:underline">
                Back to the start of the list
              </Link>
            ) : null}
          </>
        )}
      </section>
    </>
  )
}
