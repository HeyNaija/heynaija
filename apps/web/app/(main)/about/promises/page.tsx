import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Suspense } from 'react'
import { DraftNotice, PromisesFooter } from '@/app/(main)/promises/_parts'
import { ContactEmail, PolicyPage } from '@/app/ui/policy-page'
import { PostsSkeleton } from '@/app/ui/post-item'
import { getPromiseBook } from '@/lib/api'
import { sitePicturePreview } from '@/lib/previews-server'
import { formatDate, isShown, PROMISE_BOOK } from '@/lib/promise-book'

const TITLE = 'How the Promise Book works'
const DESCRIPTION =
  'What counts as a promise, where each one comes from, how disputes and trackers’ ratings are shown, what happens around the 2027 elections, and how to send a reply or a correction.'

/** Not found, and so not described, while the Promise Book is closed or this page may not show. */
export async function generateMetadata(): Promise<Metadata> {
  const signal = await getPromiseBook()
  if (!isShown(PROMISE_BOOK.method, signal)) return { robots: { index: false } }
  return {
    title: TITLE,
    description: DESCRIPTION,
    ...(PROMISE_BOOK.method.checked ? {} : { robots: { index: false } }),
    ...(await sitePicturePreview('promises', { title: TITLE, description: DESCRIPTION, url: '/about/promises' })),
  }
}

/**
 * The Promise Book's method page (promise-book-plan.md): the selection rule, the
 * source rules, disputes, trackers, the quiet days, who writes it, replies and
 * the corrections log. Keke answers from this page (apps/api/src/keke/knowledge.ts,
 * FLAGGED_PAGES), so every sentence must be one HeyNaija stands behind. Keke
 * never reads the leader pages. When this page changes, it is checked again and
 * `method.checked` in content/promise-book.json moves with it.
 */
export default function PromisesMethodPage() {
  return (
    <Suspense fallback={<PostsSkeleton />}>
      <Method />
    </Suspense>
  )
}

async function Method() {
  const signal = await getPromiseBook()
  if (!isShown(PROMISE_BOOK.method, signal)) notFound()
  const { checked } = PROMISE_BOOK.method
  const corrections = [...PROMISE_BOOK.corrections].sort((a, b) => b.date.localeCompare(a.date))

  return (
    <PolicyPage
      eyebrow="How HeyNaija works"
      title={TITLE}
      summary="The Promise Book records what Nigeria’s leaders promised. Each promise is quoted in the leader’s own words, with its date, the occasion and a link to the source. HeyNaija does not say whether a promise was kept."
      updated={checked ? formatDate(checked) : undefined}
      updatedLabel="Checked on"
      draft={false}
      notice={checked ? undefined : <DraftNotice />}
      footer={<PromisesFooter />}
      sections={[
        {
          id: 'what',
          title: 'What the Promise Book is',
          body: (
            <>
              <p>
                The Promise Book has <Link href="/promises">a page for each leader</Link>. Every page follows the same template, with
                the same headings in the same order.
              </p>
              <p>
                Each entry on a page is a story. The story’s first post is the promise. Each later post is an update, with one dated
                fact and one named source.
              </p>
              <p>
                Open an entry and tap <strong>Follow story</strong> to be told of each update, in the app, by push and by email, as for
                any story.
              </p>
              <p>
                HeyNaija does not rate promises. It quotes what others reported about the outcome. Each report is named, dated and
                linked.
              </p>
            </>
          ),
        },
        {
          id: 'who',
          title: 'Who is in it',
          body: (
            <ul>
              <li>Each president since 1979 who has left office. Pages go up one at a time, each after two people have checked it.</li>
              <li>The military rulers from 1966 to 1999, in one table of the dates each gave for handing over to an elected government.</li>
              <li>
                The sitting President’s page waits until INEC declares the result of the presidential election of 16 January 2027.
                After that, the President INEC declares elected has a page.
              </li>
              <li>The First Republic (1960 to 1966) has no page. No speech or manifesto with a promise that can be checked has been found yet.</li>
              <li>
                Governors have no pages yet. To ask for one, post on the <Link href="/ideas">ideas board</Link>.
              </li>
            </ul>
          ),
        },
        {
          id: 'rule',
          title: 'What counts as a promise',
          body: (
            <>
              <ul>
                <li>A promise is a statement about a future action or result.</li>
                <li>It must be specific enough to check.</li>
                <li>The leader must have made it, in their own words, or in a document their campaign or party published.</li>
                <li>It must have a date.</li>
                <li>A promise made in office counts if it comes from an official speech or a State House statement.</li>
                <li>A general aim does not count. “A better Nigeria” is not a promise.</li>
              </ul>
              <p>
                Not every promise is listed. Each page says how many promises its documents hold and how many are entries. So no page
                reads as a full record.
              </p>
              <p>The number of entries differs from leader to leader. The same rule is applied to each.</p>
            </>
          ),
        },
        {
          id: 'sources',
          title: 'Where each promise and update comes from',
          body: (
            <>
              <p>The sources for a promise, best first:</p>
              <ol>
                <li>An official transcript or recording.</li>
                <li>A party manifesto.</li>
                <li>A named newspaper’s report of a speech.</li>
              </ol>
              <ul>
                <li>An update from the news must have been carried by three or more outlets.</li>
                <li>
                  Three kinds of source are enough on their own: official statistics (such as NBS, CBN, NERC and NISO), court and
                  legislative records, and named fact-checkers and trackers. An official statistic is given as the agency’s figure.
                </li>
                <li>Opinion columns are not used for outcomes.</li>
                <li>Each link goes to the original while it works. Where a link may vanish, or has, the entry also links to an archive copy.</li>
                <li>A recording is linked at the broadcaster’s own upload, never as a clip shared on social media.</li>
              </ul>
            </>
          ),
        },
        {
          id: 'entry',
          title: 'What an entry holds',
          body: (
            <>
              <p>The first post of an entry holds five things, in this order:</p>
              <ol>
                <li>A short label, such as “Promise: 6,000 MW by December 2009”.</li>
                <li>The leader’s own words, in quotation marks.</li>
                <li>The date and the occasion.</li>
                <li>The link to the source.</li>
                <li>A line that starts “Disputed:”, only when the promise itself is disputed.</li>
              </ol>
              <p>
                An update always takes the same form: “[Source] reported on [date] that [fact].” It never adds HeyNaija’s view.
              </p>
              <p>
                When the government or the leader’s side says something about the outcome, it goes in as its own update, marked as
                theirs. When an independent check of that claim exists, it goes in too.
              </p>
            </>
          ),
        },
        {
          id: 'disputes',
          title: 'When a promise is disputed',
          body: (
            <dl>
              <dt>The leader or their party says the promise was never made.</dt>
              <dd>
                The entry has a line under the quote: “Disputed: [who] says [what], [date].” Then it quotes the other side, also
                named.
              </dd>
              <dt>The words themselves are disputed.</dt>
              <dd>Both versions are shown, each with its source, and where the original recording is, if that is known.</dd>
              <dt>Fact-checkers found the promise was never made.</dt>
              <dd>It is not an entry. It is listed under “Said to be promised, but sources say not”, with the fact-check.</dd>
              <dt>The only source is a weak one.</dt>
              <dd>It is left out.</dd>
            </dl>
          ),
        },
        {
          id: 'trackers',
          title: 'How trackers’ ratings are quoted',
          body: (
            <ul>
              <li>HeyNaija never rates a promise.</li>
              <li>
                A rating by a tracker or a fact-checker is quoted as theirs: their name, the date, and their own label in quotation
                marks.
              </li>
              <li>When HeyNaija has not seen the tracker’s own report, it names the outlet that reported the rating.</li>
              <li>
                On each page, “What trackers say” lists each tracker’s own figures side by side. The government’s own claim is listed
                beside them. None of them is given as the answer.
              </li>
              <li>A tracker’s table is never copied. A sentence or two is quoted, with a link.</li>
            </ul>
          ),
        },
        {
          id: 'elections',
          title: 'Around the 2027 elections',
          body: (
            <>
              <p>No entry and no update is added to any page:</p>
              <ul>
                <li>from 00:00 on Wednesday 13 January 2027 until INEC declares the result of the presidential election;</li>
                <li>from 00:00 on Wednesday 3 February 2027 to 23:59 on Sunday 7 February 2027.</li>
              </ul>
              <p>
                Pages stay readable at those times. Replies to Promise Book posts are closed. No entry is pinned, announced, or used
                in Trivia or a Gist.
              </p>
              <p>No candidate’s 2027 campaign promises are added before INEC declares the result.</p>
            </>
          ),
        },
        {
          id: 'writers',
          title: 'Who writes it',
          body: (
            <>
              <p>
                Entries and updates are posted by <Link href="/u/promisebook">@promisebook</Link>, an official HeyNaija account.
                Nobody signs in to it. HeyNaija’s site moderators post as it from the moderation page. Each post is recorded in the
                moderation log with the name of the moderator who posted it.
              </p>
              <p>Two people check every page before it goes up:</p>
              <ul>
                <li>The first opens every link, compares each quote word for word with its source, and opens each archive copy.</li>
                <li>
                  The second reads only for neutrality: no adjective, no verdict, and no update without a named source.
                </li>
              </ul>
              <p>A checked page shows the date it was checked. A change to a page is checked again.</p>
              <p>HeyNaija takes no money from any party, any candidate or any government.</p>
              <p>
                Keke, HeyNaija’s help bot, answers questions about this page. It does not read the leaders’ pages.{' '}
                <Link href="/about/keke">How Keke answers</Link>
              </p>
            </>
          ),
        },
        {
          id: 'corrections',
          title: 'Replies and corrections',
          body: (
            <>
              <ul>
                <li>
                  Anyone named in an entry can send a response, a leader’s office or party included. Write to <ContactEmail />.
                  HeyNaija answers within three working days.
                </li>
                <li>A response goes in as its own update, named: “The Presidency said on [date] that…”.</li>
                <li>
                  To point out a mistake, write to the same address. While replies are open, you can also reply under the entry.
                </li>
                <li>
                  A correction is a new update: “Correction, [date]: the update of [date] said X. The source says Y.” Nothing is
                  deleted or changed without a note.
                </li>
                <li>Every correction is listed below, with its date.</li>
              </ul>
            </>
          ),
        },
        {
          id: 'log',
          title: 'Corrections log',
          body: corrections.length ? (
            <ul>
              {corrections.map((c) => (
                <li key={`${c.date}${c.text}`}>
                  <strong>{formatDate(c.date)}</strong> ({c.page}): {c.text}
                </li>
              ))}
            </ul>
          ) : (
            <p>No corrections yet.</p>
          ),
        },
      ]}
    />
  )
}
