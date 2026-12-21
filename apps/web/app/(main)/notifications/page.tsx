import type { Metadata } from 'next'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { type ReactNode, Suspense } from 'react'
import { Avatar } from '@/app/ui/avatar'
import { EmptyState } from '@/app/ui/empty-state'
import { FounderBadge } from '@/app/ui/founder-badge'
import { BellIcon, BellRingIcon, BubbleIcon, ChessIcon, FlagIcon, FollowIcon, HeartIcon, IdeaIcon, LiveIcon, MegaphoneIcon, MentionIcon, QuoteIcon, RepostIcon, ShieldIcon, StoryIcon } from '@/app/ui/icons'
import { LocalTime } from '@/app/ui/local-time'
import { MarkRead } from '@/app/ui/mark-read'
import { PostsSkeleton } from '@/app/ui/post-item'
import { getNotifications, getViewer, type Notification } from '@/lib/api'
import { ideaNews } from '@/lib/ideas'
import { notificationTarget } from '@/lib/notification-target'
import { schoolTieText } from '@/lib/schools'
import { signInUrl } from '@/lib/auth/server'
import { siteOrigin } from '@/lib/previews'

export const metadata: Metadata = { title: 'Notifications' }

export default function NotificationsPage({ searchParams }: PageProps<'/notifications'>) {
  return (
    <div className="page-stack">
      <header className="page-intro">
        <p className="page-eyebrow">Stay in the conversation</p>
        <h1 className="page-title">Notifications</h1>
        <p className="page-description">Replies, mentions, follows and updates from your corner of HeyNaija.</p>
      </header>
      <Suspense fallback={<PostsSkeleton />}>
        <Notifications searchParams={searchParams} />
      </Suspense>
    </div>
  )
}

async function Notifications({ searchParams }: Pick<PageProps<'/notifications'>, 'searchParams'>) {
  const viewer = await getViewer()
  // Signed out: sign in, then back here (docs/deployment/app-links.md). Signed in but refused: /login says why.
  if (viewer.state === 'anonymous') redirect(signInUrl(new URL('/notifications', siteOrigin).href))
  if (viewer.state !== 'member') redirect('/login')

  const { cursor } = await searchParams
  const page = typeof cursor === 'string' ? cursor : undefined
  const data = await getNotifications(page)
  if (!data) redirect('/login')
  const now = Date.now()
  const newestUnread = page ? undefined : data.notifications.find((n) => !n.read)

  if (data.notifications.length === 0) {
    return (
      <div className="content-panel">
        <EmptyState icon={<BellIcon size={24} />} title={page ? 'No older notifications' : 'You’re all caught up'}>
          {page ? null : 'When people reply to you, mention you, like, repost or quote your posts, or follow you, you’ll hear about it here.'}
        </EmptyState>
      </div>
    )
  }

  return (
    <>
      {/* Newest first, so the first unread one is the newest the member has now seen. */}
      {newestUnread ? <MarkRead upTo={data.notifications[0]!.id} /> : null}
      <ul className="post-list">
        {data.notifications.map((n) => (
          <li key={n.id}>
            <NotificationRow notification={n} now={now} />
          </li>
        ))}
      </ul>
      {data.cursor ? (
        <Link href={`/notifications?cursor=${encodeURIComponent(data.cursor)}`} className="btn btn-secondary btn-block mt-4">
          Older notifications
        </Link>
      ) : null}
    </>
  )
}

// How a report reason reads after "removed your post for".
const REASONS: Record<string, string> = {
  spam: 'spam',
  harassment: 'harassment',
  hate: 'hate speech',
  scam: 'being a scam',
  child_safety: 'child sexual abuse or exploitation',
  illegal: 'illegal content',
  needs_label: 'sensitive content that was not marked',
  false_election_info: 'false election information',
  other: 'breaking the community rules',
}

function describe(n: Notification): { icon: ReactNode; text: ReactNode } {
  const who = (
    <>
      <strong className="font-semibold">{n.actor ? n.actor.displayName ?? `@${n.actor.handle}` : 'A member'}</strong>
      {n.actor?.founder ? <> <FounderBadge plain /></> : null}
    </>
  )
  // Something in one of your circles (docs/adr/0053) says which one.
  const inCircle = n.post?.circle ? <> in {n.post.circle.name}</> : null
  switch (n.kind) {
    case 'reply':
      return { icon: <BubbleIcon size={18} />, text: <>{who} {n.post?.gistId ? 'replied in a Gist' : 'replied to your post'}{inCircle}</> }
    case 'like':
      return { icon: <HeartIcon size={18} filled />, text: <>{who} liked your post{inCircle}</> }
    case 'repost':
      return { icon: <RepostIcon size={18} />, text: <>{who} reposted your post</> }
    case 'quote':
      return { icon: <QuoteIcon size={17} />, text: <>{who} quoted your post</> }
    case 'mention':
      return { icon: <MentionIcon size={18} />, text: <>{who} mentioned you{n.post?.gistId ? ' in a Gist' : inCircle}</> }
    case 'follow':
      return { icon: <FollowIcon size={18} />, text: <>{who} followed you</> }
    case 'story_update':
      return { icon: <StoryIcon size={18} />, text: <>{who} added to their story{inCircle}</> }
    case 'community_announcement':
      return { icon: <MegaphoneIcon size={18} />, text: <>{who} posted an announcement in {n.community?.name ?? 'a community'}</> }
    case 'new_post':
      return { icon: <BellIcon size={18} />, text: <>{who} posted</> }
    case 'post_removed':
      return {
        icon: <ShieldIcon size={20} />,
        text: <>A moderator removed your post for {REASONS[n.detail ?? ''] ?? REASONS.other}.</>,
      }
    case 'post_restored':
      return { icon: <ShieldIcon size={18} />, text: <>A moderator restored your post.</> }
    case 'post_labelled':
      return {
        icon: <ShieldIcon size={18} />,
        text: <>A moderator marked your post as sensitive. People under 18 won’t see it, and its pictures and video show behind a warning.</>,
      }
    case 'post_unverified':
      return {
        icon: <ShieldIcon size={18} />,
        text: <>A moderator labelled your post as an unverified result. It stays up. Readers see a link to INEC’s IReV to check the figures.</>,
      }
    case 'report_resolved': {
      // Report a safety concern names no post or account.
      if (n.detail?.startsWith('concern_')) {
        return {
          icon: <FlagIcon size={20} />,
          text:
            n.detail === 'concern_actioned'
              ? 'Thanks for reporting a safety concern. The people who handle safety looked into it and took action.'
              : 'Thanks for reporting a safety concern. The people who handle safety looked into it and found nothing more to do.',
        }
      }
      const gist = n.detail?.startsWith('gist_') ?? false
      const about = gist ? 'a Gist' : n.subjectHandle ? `@${n.subjectHandle}` : n.community ? `the photo of ${n.community.name}` : 'a post'
      return {
        icon: <FlagIcon size={20} />,
        text:
          n.detail === 'actioned' || n.detail === 'gist_actioned'
            ? `Thanks for your report about ${about}. A moderator took action.`
            : `Thanks for your report about ${about}. A moderator looked and found no rule was broken.`,
      }
    }
    case 'avatar_removed':
      return {
        icon: <ShieldIcon size={20} />,
        text: 'A moderator removed your profile photo because it broke the community rules. You can add a different one.',
      }
    case 'profile_cleared':
      return {
        icon: <ShieldIcon size={20} />,
        text: 'A moderator cleared your name and bio because they broke the community rules. You can write new ones.',
      }
    case 'moderator_granted':
      return {
        icon: <ShieldIcon size={20} />,
        text: <>You are now a moderator of {n.community?.name ?? 'a community'}. Reports about its posts will reach you.</>,
      }
    case 'moderator_revoked':
      return {
        icon: <ShieldIcon size={20} />,
        text: <>You are no longer a moderator of {n.community?.name ?? 'a community'}.</>,
      }
    case 'account_reinstated':
      return { icon: <ShieldIcon size={18} />, text: 'Your account is active again. A moderator lifted the suspension.' }
    case 'idea_status':
      return { icon: <IdeaIcon size={18} />, text: <>{ideaNews(n.idea ?? { kind: 'idea', yours: false }, n.detail)}.</> }
    case 'chess_challenge':
      return { icon: <ChessIcon size={18} />, text: <>{who} challenged you to {n.challenge?.phrase ?? 'a game of chess'}.</> }
    case 'chess_game_started':
      return { icon: <ChessIcon size={18} />, text: <>{who} accepted your challenge. Your game has started.</> }
    case 'keke_news':
      return { icon: <ShieldIcon size={18} />, text: KEKE_NEWS[n.detail ?? ''] ?? 'Keke’s news for today.' }
    case 'gist_reminder': {
      // A scheduled Gist the member asked to be reminded of (ADR 0017). The push says the same (apps/api/src/email/digest.ts).
      const title = n.gist?.title ? <>: {n.gist.title}</> : null
      switch (n.detail) {
        case 'started':
          return { icon: <LiveIcon size={18} />, text: <>{who}’s Gist has started{title}</> }
        case 'moved':
          return {
            icon: <BellRingIcon size={18} />,
            text: n.gist?.scheduledFor ? (
              <>
                {who} moved their Gist to <LocalTime at={n.gist.scheduledFor} as="starts" />
                {title}
              </>
            ) : (
              <>{who} moved their Gist{title}</>
            ),
          }
        case 'cancelled':
          return { icon: <BellIcon size={18} />, text: <>{who} cancelled their Gist{title}</> }
        default:
          return { icon: <BellIcon size={18} />, text: <>{who}’s Gist did not take place{title}</> }
      }
    }
  }
}

/** keke_news (ADR 0030): how the morning's draft went, for site moderators. The push and email say the same (apps/api/src/email/digest.ts). */
const KEKE_NEWS: Record<string, string> = {
  waiting: 'Keke’s news for today is ready to check. Nothing is posted unless a site moderator approves it by 08:00.',
  ready: 'Keke’s news for today is ready. It is posted at 08:00 as Keke wrote it, unless a site moderator changes or skips it.',
  too_few: 'No news from Keke today: fewer than three headlines were carried by three or more outlets.',
  failed: 'Keke could not draft today’s news: the model gave no usable answer.',
  over_budget: 'Keke did not draft today’s news: it has reached this month’s spending cap.',
}

function NotificationRow({ notification: n, now }: { notification: Notification; now: number }) {
  const { icon, text } = describe(n)
  const href = notificationTarget(n)
  const body = (
    <>
      <div className="notification-header">
        {n.actor ? (
          // What happened rides on the corner of who did it.
          <span className="notification-avatar">
            <Avatar handle={n.actor.handle} src={n.actor.avatar} size={36} />
            <span className={`notification-icon is-badge is-${n.kind}`}>{icon}</span>
          </span>
        ) : (
          <span className={`notification-icon is-${n.kind}`}>{icon}</span>
        )}
        <div className="min-w-0 flex-1">
          <p className="break-words text-sm leading-6">{text}</p>
          <LocalTime at={n.createdAt} now={now} className="mt-0.5 block text-xs text-muted" />
        </div>
        {n.read ? null : (
          <span className="notification-dot">
            <span className="sr-only">Unread</span>
          </span>
        )}
      </div>
      {n.post?.excerpt ? <p className="line-clamp-2 break-words text-[13px] leading-5 text-muted">{n.post.excerpt}</p> : null}
      {n.kind === 'follow' && n.school ? <p className="break-words text-[13px] leading-5 text-muted">{schoolTieText(n.school)}</p> : null}
      {href ? <span className="notification-destination">{n.kind === 'reply' ? 'View reply' : n.kind === 'quote' ? 'View quote' : n.kind === 'mention' ? 'View mention' : n.kind === 'story_update' ? 'View update' : n.kind === 'community_announcement' ? 'View announcement' : n.kind === 'follow' ? 'View profile' : n.kind === 'chess_challenge' ? 'View challenge' : n.kind === 'chess_game_started' ? 'Play' : n.kind === 'keke_news' ? 'View the news' : n.kind === 'gist_reminder' ? (n.detail === 'started' && n.gist?.status === 'live' ? 'Join the Gist' : 'View the Gist') : n.post ? 'View post' : 'View details'} →</span> : null}
    </>
  )
  const className = `notification-row ${n.read ? '' : 'is-unread'}`
  return href ? (
    <Link href={href} className={className}>
      {body}
    </Link>
  ) : (
    <div className={className}>{body}</div>
  )
}
