import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Suspense } from 'react'
import { PolicyPage } from '@/app/ui/policy-page'
import { PostsSkeleton } from '@/app/ui/post-item'
import { getPromiseBook } from '@/lib/api'
import { sitePicturePreview } from '@/lib/previews-server'
import { formatDate, isShown, MILITARY_SLUG, PROMISE_BOOK, shelf, yearsOf } from '@/lib/promise-book'
import { DraftNotice, PromisesFooter, QuoteOnlyNotice } from './_parts'

const DESCRIPTION =
  'What Nigeria’s presidents since 1979 promised, in their own words, each with its date and a source. HeyNaija quotes and links. It does not rate any promise.'

/** Not found, and so not described, while the Promise Book is closed. */
export async function generateMetadata(): Promise<Metadata> {
  if (!(await getPromiseBook()).open) return { robots: { index: false } }
  return { title: 'The Promise Book', description: DESCRIPTION, ...(await sitePicturePreview('promises', { url: '/promises' })) }
}

/**
 * The shelf (promise-book-plan.md): one line per leader whose page may be
 * shown, oldest first, the military handover table, and the method page. Not
 * found while the promiseBook flag is off. A page two people have not checked is
 * listed only where drafts may show (not in production), marked as a draft.
 */
export default function PromisesPage() {
  return (
    <Suspense fallback={<PostsSkeleton />}>
      <Shelf />
    </Suspense>
  )
}

async function Shelf() {
  const signal = await getPromiseBook()
  if (!signal.open) notFound()
  const leaders = shelf(signal)
  const military = isShown(PROMISE_BOOK.military, signal) ? PROMISE_BOOK.military : null
  const method = isShown(PROMISE_BOOK.method, signal)
  const anyDraft = leaders.some((l) => !l.checked) || (military && !military.checked) || (method && !PROMISE_BOOK.method.checked)

  return (
    <PolicyPage
      eyebrow="Promise Book"
      title="The Promise Book"
      summary={DESCRIPTION}
      draft={false}
      contents={false}
      notice={
        <>
          {anyDraft ? <DraftNotice /> : null}
          <QuoteOnlyNotice />
        </>
      }
      footer={<PromisesFooter shelf={false} />}
      sections={[
        {
          id: 'presidents',
          title: 'Presidents',
          body:
            leaders.length === 0 ? (
              <p>No page is up yet. Each page goes up after two people have checked every link and quote on it.</p>
            ) : (
              <ul className="promise-shelf">
                {leaders.map((leader) => (
                  <li key={leader.slug}>
                    <Link href={`/promises/${leader.slug}`}>{leader.name}</Link>
                    <span className="block text-muted">
                      {leader.office}, {yearsOf(leader)}. {leader.entries.length} {leader.entries.length === 1 ? 'entry' : 'entries'}.
                      {leader.checked ? null : ' Draft, not checked.'}
                    </span>
                  </li>
                ))}
              </ul>
            ),
        },
        ...(military
          ? [
              {
                id: 'military',
                title: 'Military rulers',
                body: (
                  <p>
                    <Link href={`/promises/${MILITARY_SLUG}`}>Military handover pledges, 1966–1999</Link>: when each military ruler said
                    power would go to an elected government, and what happened.
                    {military.checked ? null : ' Draft, not checked.'}
                  </p>
                ),
              },
            ]
          : []),
        {
          id: 'how',
          title: 'How it works',
          body: (
            <p>
              {method ? <Link href="/about/promises">How the Promise Book works</Link> : 'How the Promise Book works'}: what counts as a
              promise, where each one comes from, how disputes are shown, and how to send a reply or a correction.
              {PROMISE_BOOK.method.checked ? <> Checked on {formatDate(PROMISE_BOOK.method.checked)}.</> : null}
            </p>
          ),
        },
      ]}
    />
  )
}
