import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Suspense } from 'react'
import { PolicyPage } from '@/app/ui/policy-page'
import { PostsSkeleton } from '@/app/ui/post-item'
import { getPromiseBook } from '@/lib/api'
import { sitePicturePreview } from '@/lib/previews-server'
import {
  formatDate,
  isShown,
  type Leader,
  leaderPage,
  type Military,
  MILITARY_SLUG,
  nigerianDay,
  PROMISE_BOOK,
  type PromiseBookSignal,
  storyOf,
} from '@/lib/promise-book'
import { DraftNotice, PromisesFooter, QuoteOnlyNotice, SourceLine } from '../_parts'

type Params = { params: Promise<{ leader: string }> }

const MILITARY_TITLE = 'Military handover pledges, 1966–1999'

/** What a page is, while it may be shown; null for anything else, which is not found. */
async function pageFor(slug: string): Promise<{ signal: PromiseBookSignal; leader: Leader } | { signal: PromiseBookSignal; military: Military } | null> {
  const signal = await getPromiseBook()
  if (!signal.open) return null
  if (slug === MILITARY_SLUG) return isShown(PROMISE_BOOK.military, signal) ? { signal, military: PROMISE_BOOK.military } : null
  const leader = leaderPage(slug, signal)
  return leader ? { signal, leader } : null
}

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { leader: slug } = await params
  const page = await pageFor(slug)
  if (!page) return { robots: { index: false } }
  const title = 'leader' in page ? `${page.leader.name}: Promise Book` : `${MILITARY_TITLE}: Promise Book`
  const description =
    'leader' in page
      ? `What ${page.leader.name} promised as ${page.leader.office}, quoted word for word, each with its date and a source. HeyNaija quotes and links. It does not rate any promise.`
      : 'When each military ruler of Nigeria said power would go to an elected government, and what happened, with a source for each.'
  return {
    title,
    description,
    // Not to search engines until two people have checked it.
    ...(('leader' in page ? page.leader.checked : page.military.checked) ? {} : { robots: { index: false } }),
    ...(await sitePicturePreview('promises', { title, description, url: `/promises/${slug}` })),
  }
}

/**
 * One leader's page, all on one template in the same order (the report's "What
 * a leader page contains"), or the military handover table. Not found while the
 * Promise Book is closed, for a page production may not show yet, and for any
 * other address.
 */
export default function LeaderPage({ params }: Params) {
  return (
    <Suspense fallback={<PostsSkeleton />}>
      <Page params={params} />
    </Suspense>
  )
}

async function Page({ params }: Params) {
  const { leader: slug } = await params
  const page = await pageFor(slug)
  if (!page) notFound()
  return 'leader' in page ? <LeaderBody leader={page.leader} signal={page.signal} /> : <MilitaryBody military={page.military} signal={page.signal} />
}

function LeaderBody({ leader, signal }: { leader: Leader; signal: PromiseBookSignal }) {
  return (
    <PolicyPage
      eyebrow="Promise Book"
      title={leader.name}
      summary={
        <>
          {leader.office}, {formatDate(leader.from)} to {formatDate(leader.to)}. {leader.came}
        </>
      }
      updated={leader.checked ? formatDate(leader.checked) : undefined}
      updatedLabel="Checked on"
      draft={false}
      numbered={false}
      notice={
        <>
          {leader.checked ? null : <DraftNotice />}
          <QuoteOnlyNotice />
        </>
      }
      footer={<PromisesFooter />}
      sections={[
        {
          id: 'documents',
          title: 'Documents used',
          body: (
            <ul>
              {leader.documents.map((source) => (
                <li key={source.url}>
                  <SourceLine source={source} />
                </li>
              ))}
            </ul>
          ),
        },
        {
          id: 'chosen',
          title: 'How entries were chosen',
          body: (
            <>
              {leader.selection.map((paragraph) => (
                <p key={paragraph}>{paragraph}</p>
              ))}
              <p>{leader.pool}</p>
              <p>
                The rule is the same for every leader: <Link href="/about/promises#rule">what counts as a promise</Link>.
              </p>
            </>
          ),
        },
        {
          id: 'entries',
          title: 'Entries',
          body:
            leader.entries.length === 0 ? (
              <p>No entry yet.</p>
            ) : (
              <ol className="promise-entries">
                {leader.entries.map((entry) => {
                  const story = storyOf(entry.post, signal)
                  return (
                    <li key={entry.id} id={entry.id}>
                      <strong className="block">{entry.label}</strong>
                      <span className="block">
                        Promised {entry.promised.length === 10 ? 'on' : 'in'} {formatDate(entry.promised)}: {entry.occasion}.
                      </span>
                      {entry.disputed ? <span className="block">{entry.disputed}</span> : null}
                      <span className="block text-muted">
                        {story ? (
                          <>
                            <Link href={`/p/${story.id}`}>Open the story</Link>.{' '}
                            {story.lastUpdateAt ? `Latest update ${nigerianDay(story.lastUpdateAt)}.` : 'No update yet.'}
                          </>
                        ) : (
                          'Not posted yet.'
                        )}
                      </span>
                    </li>
                  )
                })}
              </ol>
            ),
        },
        {
          id: 'trackers',
          title: 'What trackers say',
          body: (
            <>
              {leader.trackersNote ? <p>{leader.trackersNote}</p> : null}
              {leader.trackers.length ? (
                <ul>
                  {leader.trackers.map((line) => (
                    <li key={`${line.who}${line.source.url}`}>
                      <strong>{line.side === 'government' ? `${line.who} (the government’s own claim)` : line.who}:</strong> {line.said}{' '}
                      <SourceLine source={line.source} />
                    </li>
                  ))}
                </ul>
              ) : null}
            </>
          ),
        },
        {
          id: 'not-promised',
          title: 'Said to be promised, but sources say not',
          body: leader.notPromised.length ? (
            <ul>
              {leader.notPromised.map((item) => (
                <li key={item.claim}>
                  <strong>{item.claim}</strong> {item.finding} <SourceLine source={item.source} />
                </li>
              ))}
            </ul>
          ) : (
            <p>None found.</p>
          ),
        },
        {
          id: 'not-found',
          title: 'What we could not find',
          body: leader.notFound.length ? (
            <ul>
              {leader.notFound.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          ) : (
            <p>Nothing is missing that we know of.</p>
          ),
        },
        {
          id: 'checked',
          title: 'Last checked',
          body: <Checked date={leader.checked} />,
        },
      ]}
    />
  )
}

function MilitaryBody({ military, signal }: { military: Military; signal: PromiseBookSignal }) {
  const story = storyOf(military.post, signal)
  return (
    <PolicyPage
      eyebrow="Promise Book"
      title={MILITARY_TITLE}
      summary={military.intro[0]}
      updated={military.checked ? formatDate(military.checked) : undefined}
      updatedLabel="Checked on"
      draft={false}
      numbered={false}
      notice={
        <>
          {military.checked ? null : <DraftNotice />}
          <QuoteOnlyNotice stories={false} />
        </>
      }
      footer={<PromisesFooter />}
      sections={[
        {
          id: 'pledges',
          title: 'The pledges',
          body: (
            <>
              {military.intro.slice(1).map((paragraph) => (
                <p key={paragraph}>{paragraph}</p>
              ))}
              {/* One block per ruler, not a table: four columns of long text left the names
                  a few letters wide on a computer and ran off the screen on a phone. */}
              <ol className="promise-rulers">
                {military.rows.map((row) => (
                  <li key={row.ruler}>
                    <h3 className="promise-ruler">
                      {row.ruler}{' '}
                      <span className="block font-normal text-muted">{row.held}</span>
                    </h3>
                    <dl className="promise-ruler-facts">
                      <div>
                        <dt>The pledge</dt>
                        <dd>{row.pledge}</dd>
                      </div>
                      <div>
                        <dt>What happened</dt>
                        <dd>{row.outcome}</dd>
                      </div>
                      <div className="promise-ruler-sources">
                        <dt>Sources</dt>
                        <dd>
                          <ul className="promise-cites">
                            {row.sources.map((source) => (
                              <li key={source.url}>
                                <SourceLine source={source} />
                              </li>
                            ))}
                          </ul>
                        </dd>
                      </div>
                    </dl>
                  </li>
                ))}
              </ol>
              {story ? (
                <p>
                  Corrections to this page go in one story: <Link href={`/p/${story.id}`}>open it</Link>.
                </p>
              ) : null}
            </>
          ),
        },
        {
          id: 'documents',
          title: 'Documents used',
          body: (
            <ul>
              {military.documents.map((source) => (
                <li key={source.url}>
                  <SourceLine source={source} />
                </li>
              ))}
            </ul>
          ),
        },
        {
          id: 'not-found',
          title: 'What we could not find',
          body: military.notFound.length ? (
            <ul>
              {military.notFound.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          ) : (
            <p>Nothing is missing that we know of.</p>
          ),
        },
        { id: 'checked', title: 'Last checked', body: <Checked date={military.checked} /> },
      ]}
    />
  )
}

function Checked({ date }: { date: string | null }) {
  return date ? (
    <p>Two people checked every link and every quote on this page on {formatDate(date)}.</p>
  ) : (
    <p>Not checked yet. Two people check every link and every quote before a page goes up.</p>
  )
}
