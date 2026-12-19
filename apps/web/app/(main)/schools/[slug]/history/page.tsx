import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Suspense } from 'react'
import { EmptyState } from '@/app/ui/empty-state'
import { HistoryIcon, LockIcon, PreviousIcon } from '@/app/ui/icons'
import { PostsSkeleton } from '@/app/ui/post-item'
import { FocusedStatus, LockForm } from '@/app/ui/schools/change-actions'
import { ChangeCard } from '@/app/ui/schools/change-card'
import { changeHref, doneText, historyCursor, historyHref, sameSchoolHref } from '@/lib/schools'
import { getSchool, getSchoolHistory } from '@/lib/schools-server'
import { orNotFound, schoolsMember } from '../../_components/gate'

const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/

// Members only, never indexed (docs/adr/0052).
export async function generateMetadata({ params }: PageProps<'/schools/[slug]/history'>): Promise<Metadata> {
  const { slug } = await params
  const school = SLUG.test(slug) ? await getSchool(slug).catch(() => null) : null
  return { title: school ? `History · ${school.name}` : 'History', robots: { index: false } }
}

/**
 * A school's History (docs/adr/0052): every change to its names, places and
 * details, and every merge, newest first, 30 a page. Members of the school answer
 * and undo here; site moderators lock it and undo at once.
 */
export default function SchoolHistoryPage({ params, searchParams }: PageProps<'/schools/[slug]/history'>) {
  return (
    <div className="page-stack">
      <Suspense fallback={<PostsSkeleton />}>
        <SchoolHistory params={params} searchParams={searchParams} />
      </Suspense>
    </div>
  )
}

async function SchoolHistory({ params, searchParams }: Pick<PageProps<'/schools/[slug]/history'>, 'params' | 'searchParams'>) {
  const { slug } = await params
  if (!SLUG.test(slug) || slug.length > 80) notFound()
  const query = await searchParams
  const cursor = historyCursor(query.cursor)
  await schoolsMember(historyHref(slug, cursor))
  const [history, school] = await orNotFound(Promise.all([getSchoolHistory(slug, cursor), getSchool(slug)]))
  if (!history || !school) notFound()

  const here = historyHref(history.school.slug)
  const schoolHref = `/schools/${encodeURIComponent(history.school.slug)}`
  const note = typeof query.done === 'string' ? doneText(query.done, typeof query.status === 'string' ? query.status : null) : null
  // The note sits in the card of the change it is about, when that change is on this page.
  const noteFor = typeof query.change === 'string' && history.changes.some((c) => c.id === query.change) ? query.change : null
  const now = Date.now()
  const open = history.member && !history.school.locked && !school.mergedInto

  return (
    <>
      <header className="page-intro">
        <Link href={schoolHref} prefetch={false} className="inline-flex items-center gap-1 text-sm font-medium text-muted hover:text-ink hover:underline">
          <PreviousIcon size={16} /> <span className="[overflow-wrap:anywhere]">{history.school.name}</span>
        </Link>
        <h1 className="page-title mt-3">History</h1>
        <p className="page-description">
          Every change to this school’s names, places and details, newest first. Nobody who suggested or answered a change is named.
        </p>
      </header>

      {note && !noteFor ? <FocusedStatus className="content-panel text-sm">{note}</FocusedStatus> : null}

      <section className="content-panel flex flex-col gap-3" aria-labelledby="history-how-heading">
        <h2 id="history-how-heading" className="section-title">
          How changes go live
        </h2>
        {school.mergedInto ? (
          <p className="text-[15px]">
            This school is now part of another school.{' '}
            <Link href={`/schools/${encodeURIComponent(school.mergedInto)}`} prefetch={false} className="font-semibold text-accent-strong hover:underline">
              Open the school it joined
            </Link>
          </p>
        ) : null}
        {history.school.locked ? (
          <p className="flex items-start gap-2 text-[15px]">
            <span className="mt-0.5 shrink-0 text-muted" aria-hidden="true">
              <LockIcon size={16} />
            </span>
            <span>
              Site moderators locked this school’s details. Nobody can suggest changes or merges until they unlock it. Members can
              still add it to their schools.
            </span>
          </p>
        ) : null}
        {!history.member ? (
          <p className="text-[15px]">
            Add this school to your schools to answer or suggest changes.{' '}
            <Link href={schoolHref} prefetch={false} className="font-semibold text-accent-strong hover:underline">
              Add it on its page
            </Link>
          </p>
        ) : null}
        <ul className="flex flex-col gap-1 text-sm text-muted">
          <li>A change goes live at once when nobody else at the school could answer it.</li>
          <li>Otherwise it goes live when another member says Yes and there are more Yes than No answers, or after 3 days if nobody says No.</li>
          <li>A merge needs 2 Yes answers from each school, or all of a school’s members if it has fewer. It also goes live after 7 days if nobody at either school says No.</li>
          <li>Anything still waiting after 14 days lapses.</li>
          <li>The member who suggested a change counts as a Yes.</li>
        </ul>
        {open ? (
          <p className="flex flex-wrap gap-x-5">
            <Link href={changeHref(history.school.slug)} prefetch={false} className="inline-flex min-h-10 items-center font-semibold text-accent-strong hover:underline">
              Suggest a change
            </Link>
            <Link href={sameSchoolHref(history.school.slug)} prefetch={false} className="inline-flex min-h-10 items-center font-semibold text-accent-strong hover:underline">
              Same school as another?
            </Link>
          </p>
        ) : null}
      </section>

      {history.moderator ? (
        <section className="content-panel flex flex-col gap-3" aria-labelledby="history-moderators-heading">
          <div>
            <h2 id="history-moderators-heading" className="section-title">
              For site moderators
            </h2>
            <p className="field-hint mt-1">
              {history.school.locked
                ? 'Unlock it to let members suggest changes again.'
                : 'Lock its details to stop changes and merges. Changes that are waiting lapse. Members can still add it to their schools.'}{' '}
              Each lock, unlock and Undo now is written to the moderation log.
            </p>
          </div>
          <LockForm key={String(history.school.locked)} slug={history.school.slug} locked={history.school.locked} />
        </section>
      ) : null}

      <section className="content-panel flex flex-col gap-4" aria-labelledby="history-changes-heading">
        <h2 id="history-changes-heading" className="section-title">
          {cursor ? 'Older changes' : 'Changes'}
        </h2>
        {history.changes.length ? (
          <ul className="school-results">
            {history.changes.map((change) => (
              <ChangeCard
                key={change.id}
                change={change}
                slug={history.school.slug}
                back={here}
                cursor={cursor}
                note={noteFor === change.id ? note : null}
                now={now}
                moderator={history.moderator}
              />
            ))}
          </ul>
        ) : (
          <EmptyState icon={<HistoryIcon size={24} />} title={cursor ? 'No older changes' : 'No changes yet'}>
            {cursor ? 'This is the start of its history.' : 'When members suggest changes to this school, they show here.'}
          </EmptyState>
        )}
        {history.cursor ? (
          <Link href={historyHref(history.school.slug, history.cursor)} prefetch={false} className="btn btn-secondary btn-block">
            More<span className="sr-only"> changes</span>
          </Link>
        ) : cursor ? (
          <Link href={here} prefetch={false} className="text-sm font-semibold text-accent-strong hover:underline">
            Back to the newest changes
          </Link>
        ) : null}
      </section>
    </>
  )
}
