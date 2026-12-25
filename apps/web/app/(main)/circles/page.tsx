import type { Metadata } from 'next'
import Link from 'next/link'
import { Suspense } from 'react'
import { joinCircle } from '@/app/circle-actions'
import { EmptyState } from '@/app/ui/empty-state'
import { LockIcon } from '@/app/ui/icons'
import { LocalTime } from '@/app/ui/local-time'
import { PostsSkeleton } from '@/app/ui/post-item'
import { SubmitButton } from '@/app/ui/submit-button'
import { type Circle, circleDoneText, circleHref, circleMembersText, sortCircles } from '@/lib/circles'
import { getMyCircles } from '@/lib/circles-server'
import { orNotFound, schoolsMember } from '../schools/_components/gate'

// Members only, and only while the `findYourSet` flag is on for them (docs/adr/0053).
export const metadata: Metadata = { title: 'Your circles', robots: { index: false } }

/** Your circles (docs/adr/0053): every circle your schools put you in, newest post first. */
export default function CirclesPage({ searchParams }: PageProps<'/circles'>) {
  return (
    <div className="page-stack">
      <header className="page-intro">
        <p className="page-eyebrow">Find your set</p>
        <h1 className="page-title">Your circles</h1>
        <p className="page-description">
          A circle is a private place for the people from one of your schools: your set, the class you were in, and
          everyone from the school. Only the people in a circle see what is posted there.
        </p>
      </header>
      <Suspense fallback={<PostsSkeleton />}>
        <YourCircles searchParams={searchParams} />
      </Suspense>
    </div>
  )
}

async function YourCircles({ searchParams }: Pick<PageProps<'/circles'>, 'searchParams'>) {
  await schoolsMember('/circles')
  const [circles, query] = await Promise.all([orNotFound(getMyCircles()), searchParams])
  const { joined, left } = sortCircles(circles)
  const notice = circleDoneText(query.done)
  const now = Date.now()

  return (
    <>
      {notice ? (
        <p role="status" className="notice">
          {notice}
        </p>
      ) : null}
      {joined.length ? (
        <section className="content-panel flex flex-col gap-2" aria-labelledby="circles-in-heading">
          {/* Every circle comes from a school, so another school is how you get more (docs/adr/0055). */}
          <div className="section-heading">
            <h2 id="circles-in-heading" className="section-title">
              Circles you’re in
            </h2>
            <Link href="/schools#find" prefetch={false} className="inline-flex min-h-10 items-center text-sm font-semibold text-accent-strong hover:underline">
              Add another school
            </Link>
          </div>
          <ul className="circle-list">
            {joined.map((circle) => (
              <CircleRow key={circle.id} circle={circle} now={now} />
            ))}
          </ul>
        </section>
      ) : (
        <EmptyState
          icon={<LockIcon size={22} />}
          title={left.length ? 'You’re not in any circles now' : 'No circles yet'}
          action={
            <Link href="/schools" prefetch={false} className="btn btn-primary btn-sm">
              Find your set
            </Link>
          }
        >
          Add a school with your years, and choose who can find you there. My years puts you in your set’s circle; Anyone
          from this school also puts you in the circle for all its years.
        </EmptyState>
      )}

      {left.length ? (
        <section className="content-panel flex flex-col gap-3" aria-labelledby="circles-left-heading">
          <h2 id="circles-left-heading" className="section-title">
            Circles you left
          </h2>
          <ul className="circle-list">
            {left.map((circle) => (
              <li key={circle.id} className="circle-row">
                <span className="circle-mark is-small" aria-hidden="true">
                  <LockIcon size={18} />
                </span>
                {/* The button goes under the name, so a long school name keeps the row's width. */}
                <div className="min-w-0 flex-1">
                  <p className="font-semibold [overflow-wrap:anywhere]">{circle.name}</p>
                  <form action={joinCircle} className="mt-2">
                    <input type="hidden" name="id" value={circle.id} />
                    <input type="hidden" name="back" value="list" />
                    <SubmitButton className="btn btn-secondary btn-sm">
                      Join again<span className="sr-only">: {circle.name}</span>
                    </SubmitButton>
                  </form>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  )
}

function CircleRow({ circle, now }: { circle: Circle; now: number }) {
  return (
    <li className="circle-row">
      <span className="circle-mark is-small" aria-hidden="true">
        <LockIcon size={18} />
      </span>
      <div className="min-w-0 flex-1">
        <p className="font-semibold [overflow-wrap:anywhere]">
          <Link href={circleHref(circle.id)} prefetch={false} className="hover:underline">
            {circle.name}
          </Link>
        </p>
        <p className="text-sm text-muted">
          {circleMembersText(circle.members)}
          {' · '}
          {circle.lastPostAt ? (
            <>
              Last post <LocalTime at={circle.lastPostAt} now={now} />
            </>
          ) : (
            'Nothing posted yet'
          )}
          {circle.inFollowing ? null : ' · Not in your Following feed'}
        </p>
      </div>
    </li>
  )
}
