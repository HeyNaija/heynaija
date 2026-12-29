import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { Suspense } from 'react'
import { resolveReport, restorePost, unlabelPost, unlabelUnverified } from '@/app/actions'
import { Avatar } from '@/app/ui/avatar'
import { CommunityMark } from '@/app/ui/community-mark'
import { EmptyState } from '@/app/ui/empty-state'
import { ShieldIcon } from '@/app/ui/icons'
import { LocalTime } from '@/app/ui/local-time'
import { ModeratorLabelLine } from '@/app/ui/moderator-label'
import { ModeratorRoster } from '@/app/ui/moderator-roster'
import { NewCommunityForm } from '@/app/ui/new-community-form'
import { PromiseBookDesk } from '@/app/ui/promise-book-desk'
import { FeaturedCommunitiesForm } from '@/app/ui/featured-communities-form'
import { PostGif } from '@/app/ui/post-gif'
import { gifProvider } from '@/lib/gif/providers'
import { PostImages } from '@/app/ui/post-images'
import { PostsSkeleton } from '@/app/ui/post-item'
import { SubmitButton } from '@/app/ui/submit-button'
import { FlagControls } from '@/app/ui/flag-controls'
import { KekeMonthPanel } from '@/app/ui/keke-month'
import { KekeNewsPanel } from '@/app/ui/keke-news'
import {
  getCommunities,
  getFlags,
  getKekeMonth,
  getKekeNews,
  getLabelledPosts,
  getModeration,
  getPromiseBook,
  getPromiseBookDesk,
  getViewer,
  type LabelledPost,
  type LogEntry,
  type QueueItem,
} from '@/lib/api'
import { unposted } from '@/lib/promise-book'
import { signInUrl } from '@/lib/auth/server'
import { siteOrigin } from '@/lib/previews'

export const metadata: Metadata = { title: 'Moderation' }

const REASONS: Record<string, string> = {
  spam: 'Spam',
  harassment: 'Harassment',
  hate: 'Hate speech',
  scam: 'Scam',
  child_safety: 'Child sexual abuse or exploitation',
  illegal: 'Illegal content',
  needs_label: 'Not marked sensitive',
  false_election_info: 'False election information',
  other: 'Other',
  appeal: 'Appeal',
}

const ACTIONS: Record<string, string> = {
  remove_post: 'removed a post',
  restore_post: 'restored a post',
  suspend_member: 'suspended',
  reinstate_member: 'reinstated',
  dismiss_report: 'dismissed a report',
  remove_avatar: 'removed the profile photo of',
  clear_profile: 'cleared the name and bio of',
  remove_community_photo: 'removed the community photo',
  create_community: 'created the community',
  feature_community: 'featured the community',
  unfeature_community: 'stopped featuring the community',
  grant_community_moderator: 'made a moderator:',
  revoke_community_moderator: 'removed as moderator:',
  end_gist: 'ended the Gist',
  label_post: 'marked sensitive a post',
  unlabel_post: 'took the sensitive mark off a post',
  label_unverified: 'added the Unverified result label to a post',
  unlabel_unverified: 'took the Unverified result label off a post',
  close_report: 'closed a safety concern as dealt with',
  lock_school: 'locked the details of the school',
  unlock_school: 'unlocked the details of the school',
  undo_school_change: 'used Undo now on a change to the school',
  promise_book_entry: 'posted a Promise Book entry',
  promise_book_update: 'added an update to a Promise Book entry',
  promise_book_close_replies: 'closed replies on every Promise Book post',
  promise_book_open_replies: 'opened replies on every Promise Book post',
}

/** Actions whose note is a count the API wrote, not a moderator's words. */
const PROMISE_BOOK_COUNTS = new Set(['promise_book_close_replies', 'promise_book_open_replies'])

const GIST_ROLES: Record<string, string> = { host: 'Host', cohost: 'Co-host', speaker: 'Speaker', listener: 'Listener' }

export default function ModerationPage() {
  return (
    <div className="page-stack">
      <header className="page-intro">
        <p className="page-eyebrow">Care for the community</p>
        <h1 className="page-title">Moderation</h1>
        <p className="page-description">Review reports, hear appeals, and keep a clear record of every decision.</p>
      </header>
      <Suspense fallback={<PostsSkeleton />}>
        <Moderation />
      </Suspense>
    </div>
  )
}

async function Moderation() {
  // Signed out (a moderator opening Keke's news from the app or an email): sign in, then back here.
  if ((await getViewer()).state === 'anonymous') redirect(signInUrl(new URL('/mod', siteOrigin).href))
  const data = await getModeration()
  // To anyone who is not a moderator this page does not exist.
  if (!data) notFound()
  // Site moderators only: everyone else gets null.
  const [flags, keke, news, labelled, promiseDesk, promiseSignal, communities] = data.roster
    ? await Promise.all([getFlags(), getKekeMonth(), getKekeNews(), getLabelledPosts(), getPromiseBookDesk(), getPromiseBook(), getCommunities()])
    : [null, null, undefined, null, null, null, null]
  const now = Date.now()

  return (
    <>
      <section aria-label="Open reports" className="flex flex-col gap-3">
        <h2 className="section-title px-1">
          Open reports <span className="font-normal text-muted">({data.queue.length})</span>
        </h2>
        {data.queue.length === 0 ? (
          <EmptyState icon={<ShieldIcon size={22} />} title="The queue is clear">
            New reports and appeals will show up here.
          </EmptyState>
        ) : (
          data.queue.map((item) => <Report key={item.id} item={item} now={now} siteWide={data.roster !== null} />)
        )}
      </section>

      {labelled && labelled.length > 0 ? <LabelledPosts posts={labelled} now={now} /> : null}

      {promiseDesk && promiseSignal ? (
        <section aria-labelledby="promise-book-title" className="content-panel">
          <h2 id="promise-book-title" className="section-title">Promise Book</h2>
          <p className="mt-1 text-sm text-muted">
            Post as @promisebook. Every entry and update is public, and the moderation log records who posted it. Add an update
            in the form “[Source] reported on [date] that [fact].” Never say whether a promise was kept.{' '}
            <Link href="/about/promises" className="font-semibold text-accent-strong hover:underline">
              How the Promise Book works
            </Link>
          </p>
          <div className="mt-4">
            <PromiseBookDesk desk={promiseDesk} drafts={unposted(promiseSignal)} />
          </div>
        </section>
      ) : null}

      {data.roster ? (
        <section aria-labelledby="new-community-title" className="content-panel">
          <h2 id="new-community-title" className="section-title">New community</h2>
          <p className="mt-1 text-sm text-muted">
            Make a community for a group, such as a department, a club or a city. It is public: anyone can find it, read it and
            join it.
          </p>
          <div className="mt-3">
            <NewCommunityForm />
          </div>
        </section>
      ) : null}

      {communities ? (
        <section aria-labelledby="featured-communities-title" className="content-panel">
          <h2 id="featured-communities-title" className="section-title">Featured communities</h2>
          <p className="mt-1 text-sm text-muted">
            Up to five, in order. They come first when new members choose communities, first under Find your community
            beside the feed, and first on the communities page. Nobody is joined to them: new members still choose.
          </p>
          <div className="mt-3">
            <FeaturedCommunitiesForm communities={communities.map(({ slug, name, featured }) => ({ slug, name, featured: !!featured }))} />
          </div>
        </section>
      ) : null}

      {data.roster ? (
        <section aria-label="Community moderators" className="content-panel">
          <h2 className="section-title">Community moderators</h2>
          <div className="mt-3">
            <ModeratorRoster roster={data.roster} />
          </div>
        </section>
      ) : null}

      {flags ? (
        <section aria-label="Games competitions" className="content-panel">
          <h2 className="section-title">Games competitions</h2>
          <p className="mt-1 text-sm text-muted">
            Site moderators run competitions in Games: Keno for now, chess with Lichess tournaments later. Results are posted
            by The Arbiter in Game Night.
          </p>
          <p className="mt-3 flex flex-wrap gap-2">
            <Link href="/games/competitions/new" className="btn btn-primary">New competition</Link>
            <Link href="/games/competitions" className="btn btn-secondary">All competitions</Link>
          </p>
        </section>
      ) : null}

      {flags ? (
        <section aria-label="Feature flags" className="content-panel">
          <h2 className="section-title">Feature flags</h2>
          <p className="mt-1 text-sm text-muted">
            This is the {flags.env} environment. A change reaches every server within seconds and is kept in the log below.
          </p>
          <div className="mt-3">
            <FlagControls flags={flags} />
          </div>
        </section>
      ) : null}

      {news !== undefined ? (
        <section id="keke-news" aria-labelledby="keke-news-title" className="content-panel">
          <h2 id="keke-news-title" className="section-title">Keke&rsquo;s news for today</h2>
          <p className="mt-1 text-sm text-muted">
            Headlines carried by three or more outlets, drafted at 05:30. Edit a sentence, untick a headline to leave it out,
            then approve; or skip today.{' '}
            <Link href="/about/keke#news" className="font-semibold text-accent-strong hover:underline">The rule</Link>
          </p>
          <KekeNewsPanel draft={news} />
        </section>
      ) : null}

      {keke ? (
        <section aria-label="Keke this month" className="content-panel">
          <h2 className="section-title">Keke this month</h2>
          <KekeMonthPanel month={keke} />
        </section>
      ) : null}

      <section aria-label="Recent decisions" className="content-panel">
        <h2 className="section-title">Recent decisions</h2>
        {data.log.length === 0 ? (
          <p className="mt-2 text-sm text-muted">No decisions yet.</p>
        ) : (
          <ul className="mt-3 flex flex-col gap-3 text-sm">
            {data.log.map((entry) => (
              <Decision key={entry.id} entry={entry} now={now} siteWide={data.roster !== null} />
            ))}
          </ul>
        )}
      </section>
    </>
  )
}

/** Log entries that name the community itself, linked, rather than "in" it. */
const COMMUNITY_NAMED = new Set(['create_community', 'feature_community', 'unfeature_community'])

const button = 'btn btn-secondary btn-sm'
const danger = 'btn btn-danger btn-sm'

/** Decisions about a post, which name its author after "by". */
const ABOUT_A_POST = new Set(['remove_post', 'restore_post', 'label_post', 'unlabel_post', 'label_unverified', 'unlabel_unverified'])

/** What the queue says over a reported GIF. A provider this app does not know is named as stored: it is one of ours, checked by the API and the database. */
function gifNote(name: string) {
  const provider = gifProvider(name)
  return provider
    ? `GIF from ${provider.label}, not scanned by us. It loads from ${provider.label}.`
    : `GIF from a provider this app cannot show (${name}), not scanned by us. Remove the post if its words or description break the rules.`
}

function Report({ item, now, siteWide }: { item: QueueItem; now: number; siteWide: boolean }) {
  const isAppeal = item.reason === 'appeal'
  // Every button submits the same form; its value is the decision.
  return (
    <form action={resolveReport} className="content-panel flex flex-col gap-4">
      <input type="hidden" name="id" value={item.id} />

      <p className="flex flex-wrap items-center gap-x-2 text-sm">
        <span className="chip">
          {REASONS[item.reason] ?? item.reason}
        </span>
        {item.concern ? <span className="chip">Safety concern</span> : null}
        {item.school ? <span className="chip">School</span> : null}
        <span className="text-muted">
          {item.reporterHandle ? `${isAppeal ? 'from' : 'reported by'} @${item.reporterHandle}` : 'flagged by the upload scanner'} · <LocalTime at={item.createdAt} now={now} />
          {item.reportCount > 1 ? ` · ${item.reportCount} reports` : ''}
        </span>
      </p>

      {item.post ? (
        <blockquote className="rounded-lg bg-panel p-4 text-sm">
          <Link href={`/u/${item.post.authorHandle}`} className="font-semibold hover:underline">
            @{item.post.authorHandle}
          </Link>
          {item.post.communityName ? <span className="text-muted"> in {item.post.communityName}</span> : null}
          {item.post.textWhenReported != null ? (
            <>
              <p className="mt-1 font-medium">When it was reported</p>
              <p className="whitespace-pre-wrap break-words">{item.post.textWhenReported || 'No words'}</p>
              <p className="mt-2 font-medium">Now, after an edit</p>
            </>
          ) : null}
          {item.post.text ? <p className="mt-1 whitespace-pre-wrap break-words">{item.post.text}</p> : null}
          {item.post.images.length ? (
            <div className="mt-2">
              <PostImages images={item.post.images} compact />
            </div>
          ) : null}
          {item.post.gif ? (
            <div className="mt-2">
              <p className="font-medium">{gifNote(item.post.gif.provider)}</p>
              <PostGif gif={item.post.gif} />
            </div>
          ) : null}
          {item.post.hasVideo ? (
            <p className="mt-2 font-medium">This post has a video. It is not shown here; a video reported as illegal is already hidden from readers.</p>
          ) : null}
        </blockquote>
      ) : item.gist ? (
        <div className="rounded-lg bg-panel p-4 text-sm">
          <p>
            <span className="font-semibold">{item.gist.title}</span>
            <span className="text-muted">
              {' '}
              · a Gist hosted by{' '}
              <Link href={`/u/${item.gist.hostHandle}`} className="hover:underline">
                @{item.gist.hostHandle}
              </Link>
              {item.gist.communityName ? ` in ${item.gist.communityName}` : ''} · {item.gist.status === 'ended' ? 'ended' : item.gist.status}
              {item.gist.startedAt ? (
                <>
                  {' '}
                  · started <LocalTime at={item.gist.startedAt} now={now} />
                </>
              ) : null}
            </span>
          </p>
          {/* No audio is kept: who was in the room when it was reported is the record. */}
          <p className="mt-2 text-muted">In the room when reported:</p>
          {item.gist.participants.length ? (
            <ul className="mt-1 flex flex-wrap gap-x-3 gap-y-1">
              {item.gist.participants.map((p) => (
                <li key={p.handle}>
                  <Link href={`/u/${p.handle}`} className="font-medium hover:underline">
                    @{p.handle}
                  </Link>{' '}
                  <span className="text-muted">{GIST_ROLES[p.role] ?? p.role}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-1">Nobody but the reporter.</p>
          )}
        </div>
      ) : item.member ? (
        // The account as others see it: photo, name and bio are what get reported.
        <div className="flex gap-3 rounded-lg bg-panel p-4 text-sm">
          <Avatar handle={item.member.handle} src={item.member.avatar} size={48} />
          <div className="min-w-0">
            <p>
              {item.member.displayName ? <span className="font-semibold">{item.member.displayName} </span> : null}
              <Link href={`/u/${item.member.handle}`} className="text-muted hover:underline">
                @{item.member.handle}
              </Link>
              {item.member.active ? '' : ' (suspended)'}
            </p>
            {item.member.bio ? <p className="mt-1 whitespace-pre-wrap break-words">{item.member.bio}</p> : null}
          </div>
        </div>
      ) : item.concern ? (
        // Sent from Settings: no post or account is attached, so what they wrote is all there is.
        <p className="rounded-lg bg-panel p-4 text-sm text-muted">
          Sent with Report a safety concern, so it is not about one post or account. Act from the posts and accounts it names,
          then close it here.
        </p>
      ) : item.school ? (
        // Find your set (docs/adr/0052): a school is dealt with on its History page (Lock, Undo now), then closed here.
        <div className="rounded-lg bg-panel p-4 text-sm">
          <p className="[overflow-wrap:anywhere]">
            <Link href={`/schools/${encodeURIComponent(item.school.slug)}/history`} className="font-semibold hover:underline">
              {item.school.name}
            </Link>
            <span className="text-muted"> · a school on Find your set{item.school.locked ? ' · its details are locked' : ''}</span>
          </p>
          <p className="mt-1 text-muted">
            Lock its details or undo changes on its History page, then close this report as dealt with, or dismiss it.
          </p>
        </div>
      ) : item.communityPhoto ? (
        <div className="flex items-center gap-3 rounded-lg bg-panel p-4 text-sm">
          <CommunityMark slug={item.communityPhoto.slug} photo={item.communityPhoto.photo} large />
          <p>
            <Link href={`/c/${item.communityPhoto.slug}`} className="font-semibold hover:underline">
              {item.communityPhoto.name}
            </Link>
            <span className="text-muted"> community photo{item.communityPhoto.photo ? '' : ' (since replaced or removed)'}</span>
          </p>
        </div>
      ) : null}

      {item.details ? (
        <p className="text-sm">
          {item.reporterHandle ? <span className="text-muted">{isAppeal ? 'They say: ' : 'Reporter says: '}</span> : null}
          {item.details}
        </p>
      ) : null}

      {item.post?.moderatorLabel ? (
        <p className="flex flex-wrap items-center gap-x-2 text-sm">
          <span className="text-muted">Labelled:</span>
          <ModeratorLabelLine label={item.post.moderatorLabel} />
        </p>
      ) : null}

      {item.reason === 'needs_label' && item.post && !item.post.markable ? (
        <p className="text-sm text-muted">Its author isn’t counted as an adult, so it can’t be marked sensitive. Remove it if it needs a mark.</p>
      ) : null}

      <label className="flex flex-col gap-1 text-sm">
        <span className="field-label">
          Note for the record <span className="font-normal text-muted">(optional)</span>
        </span>
        <input name="note" maxLength={500} className="field" />
      </label>

      <div className="flex flex-wrap gap-2">
        {isAppeal ? (
          <SubmitButton name="resolution" value="reinstate_member" className={button}>
            Reinstate account
          </SubmitButton>
        ) : item.concern || item.school ? (
          <SubmitButton name="resolution" value="handled" className={button}>
            Dealt with
          </SubmitButton>
        ) : (
          <>
            {item.post?.markable ? (
              <SubmitButton name="resolution" value="label_post" className={button}>
                Mark sensitive
              </SubmitButton>
            ) : null}
            {/* Kept up with a label instead of removed (ADR 0049): for figures nobody has checked. */}
            {item.post && !item.post.moderatorLabel ? (
              <SubmitButton name="resolution" value="label_unverified" className={button}>
                Label as unverified result
              </SubmitButton>
            ) : null}
            {item.post ? (
              <SubmitButton name="resolution" value="remove_post" className={danger}>
                Remove post
              </SubmitButton>
            ) : null}
            {item.communityPhoto && siteWide ? (
              <SubmitButton name="resolution" value="remove_community_photo" className={danger}>
                Remove photo
              </SubmitButton>
            ) : null}
            {item.gist && item.gist.status !== 'ended' ? (
              <SubmitButton
                name="resolution"
                value="end_gist"
                className={danger}
                confirmMessage="End this Gist now? Everyone in it is disconnected and its link stops working."
                confirmLabel="End the Gist"
              >
                End the Gist
              </SubmitButton>
            ) : null}
            {item.gist && item.gist.status === 'ended' ? (
              <SubmitButton name="resolution" value="end_gist" className={button}>
                Uphold (already ended)
              </SubmitButton>
            ) : null}
            {item.member && !item.post && siteWide && item.member.avatar ? (
              <SubmitButton name="resolution" value="remove_avatar" className={button}>
                Remove photo
              </SubmitButton>
            ) : null}
            {item.member && !item.post && siteWide && (item.member.displayName || item.member.bio) ? (
              <SubmitButton name="resolution" value="clear_profile" className={button}>
                Clear name and bio
              </SubmitButton>
            ) : null}
            {/* A Gist or community photo report names no account; suspending someone is done from a report about them. */}
            {item.gist || item.communityPhoto ? null : (
              <SubmitButton
                name="resolution"
                value="suspend_member"
                className={danger}
                confirmMessage="Suspend this account? They will not be able to post until reinstated."
                confirmLabel="Suspend account"
              >
                Suspend account
              </SubmitButton>
            )}
          </>
        )}
        <SubmitButton name="resolution" value="dismiss" className={button}>
          {isAppeal ? 'Reject appeal' : item.concern ? 'Nothing to do' : 'Dismiss'}
        </SubmitButton>
      </div>
    </form>
  )
}

/** What a log entry says was done; a report about a school says so, and the school follows. */
function actionText(entry: LogEntry): string {
  if (entry.schoolName && entry.action === 'close_report') return 'dealt with a report about the school'
  if (entry.schoolName && entry.action === 'dismiss_report') return 'dismissed a report about the school'
  return ACTIONS[entry.action] ?? entry.action
}

function Decision({ entry, now, siteWide }: { entry: LogEntry; now: number; siteWide: boolean }) {
  return (
    <li className="flex flex-wrap items-baseline gap-x-2">
      <span>
        <span className="font-semibold">@{entry.actorHandle}</span> {actionText(entry)}
        {entry.memberHandle && entry.action !== 'dismiss_report' ? (
          <>
            {ABOUT_A_POST.has(entry.action) ? ' by ' : ' '}
            <span className="font-medium">@{entry.memberHandle}</span>
          </>
        ) : null}
        {COMMUNITY_NAMED.has(entry.action) && entry.communityName ? (
          <>
            {' '}
            {entry.communitySlug ? (
              <Link href={`/c/${entry.communitySlug}`} className="font-medium hover:underline">
                {entry.communityName}
              </Link>
            ) : (
              <span className="font-medium">{entry.communityName}</span>
            )}
          </>
        ) : entry.communityName ? (
          ` in ${entry.communityName}`
        ) : null}
        {entry.gistTitle ? <> “{entry.gistTitle}”</> : null}
        {/* Find your set (docs/adr/0052): the school, linked to its History page, where locks and undos are. */}
        {entry.schoolName && entry.schoolSlug ? (
          <>
            {' '}
            <Link href={`/schools/${encodeURIComponent(entry.schoolSlug)}/history`} className="font-medium hover:underline">
              {entry.schoolName}
            </Link>
          </>
        ) : null}
        {/* The Promise Book's posts are public: the log links them. Its reply changes count the posts they changed. */}
        {entry.action.startsWith('promise_book_') && entry.postId ? (
          <>
            {' '}
            <Link href={`/p/${entry.postId}`} className="font-medium hover:underline">
              Open it
            </Link>
          </>
        ) : null}
        {PROMISE_BOOK_COUNTS.has(entry.action) && entry.note ? ` (${entry.note})` : null}
      </span>
      <LocalTime at={entry.createdAt} now={now} className="text-muted" />
      {entry.note && !PROMISE_BOOK_COUNTS.has(entry.action) ? <span className="w-full text-muted">“{entry.note}”</span> : null}
      {entry.action === 'remove_post' && entry.postId ? (
        <form action={restorePost} className="w-full">
          <input type="hidden" name="id" value={entry.postId} />
          <SubmitButton className="text-xs font-semibold text-accent-strong hover:underline">Restore this post</SubmitButton>
        </form>
      ) : null}
      {entry.action === 'label_post' && entry.postId ? (
        <form action={unlabelPost} className="w-full">
          <input type="hidden" name="id" value={entry.postId} />
          <SubmitButton className="text-xs font-semibold text-accent-strong hover:underline">Take the mark off</SubmitButton>
        </form>
      ) : null}
      {/* Only site moderators take a label off (ADR 0049); the list above has every label still on. */}
      {entry.action === 'label_unverified' && entry.postId && siteWide ? (
        <form action={unlabelUnverified} className="w-full">
          <input type="hidden" name="id" value={entry.postId} />
          <SubmitButton className="text-xs font-semibold text-accent-strong hover:underline">Take the label off</SubmitButton>
        </form>
      ) : null}
    </li>
  )
}

/**
 * Every post that carries a moderator's label now (ADR 0049), newest label first,
 * for site moderators. The decision log keeps only the latest decisions, so on a
 * busy polling day a label would fall out of it within hours; here it stays until
 * it is taken off.
 */
function LabelledPosts({ posts, now }: { posts: LabelledPost[]; now: number }) {
  return (
    <section aria-labelledby="labelled-posts-title" className="content-panel">
      <h2 id="labelled-posts-title" className="section-title">
        Posts labelled Unverified result <span className="font-normal text-muted">({posts.length})</span>
      </h2>
      <p className="mt-1 text-sm text-muted">
        These posts stay up with the label and a link to INEC’s IReV. Take a label off when the figures are confirmed, or when
        it was a mistake.
      </p>
      <ul className="mt-3 flex flex-col gap-3 text-sm">
        {posts.map((post) => (
          <li key={post.postId} className="flex flex-col gap-1 rounded-lg bg-panel p-3">
            <p>
              <Link href={`/p/${post.postId}`} className="font-semibold hover:underline">
                A post by @{post.authorHandle}
              </Link>
              {post.communityName ? <span className="text-muted"> in {post.communityName}</span> : null}
              {post.gone ? <span className="text-muted"> (deleted or removed since)</span> : null}
            </p>
            {post.text ? <p className="line-clamp-3 whitespace-pre-wrap break-words">{post.text}</p> : null}
            <p className="text-muted">
              {post.labelledBy ? `Labelled by @${post.labelledBy}` : 'Labelled'}
              {post.labelledAt ? (
                <>
                  {' · '}
                  <LocalTime at={post.labelledAt} now={now} />
                </>
              ) : null}
            </p>
            <form action={unlabelUnverified}>
              <input type="hidden" name="id" value={post.postId} />
              <SubmitButton className="text-xs font-semibold text-accent-strong hover:underline">Take the label off</SubmitButton>
            </form>
          </li>
        ))}
      </ul>
    </section>
  )
}
