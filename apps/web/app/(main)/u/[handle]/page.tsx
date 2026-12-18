import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { Suspense } from 'react'
import { setBell, setBlock, setFollow, setMute } from '@/app/actions'
import { LichessLine } from '@/app/(main)/games/chess/_components/lichess-line'
import { Avatar } from '@/app/ui/avatar'
import { FounderBadge } from '@/app/ui/founder-badge'
import { OfficialBadge } from '@/app/ui/official-badge'
import { officialAccountLabel } from '@/lib/automated'
import { IdentityBadge } from '@/app/ui/identity-badge'
import { BellPlusIcon, BellRingIcon, DotsIcon } from '@/app/ui/icons'
import { LocalTime } from '@/app/ui/local-time'
import { Menu } from '@/app/ui/menu'
import { PostItem, PostList, PostsSkeleton } from '@/app/ui/post-item'
import { SubmitButton } from '@/app/ui/submit-button'
import { findProfile, getMemberPosts, getViewer, PROFILE_FILTERS, type ProfileFilter } from '@/lib/api'
import { listHref } from '@/lib/follow-lists'
import { profileDescription, profileImage, profileTitle, siteOpenGraph, siteOrigin } from '@/lib/previews'
import { jsonLd, profileStructuredData } from '@/lib/structured-data'

type Props = PageProps<'/u/[handle]'>

/**
 * The bio describes the member in link previews; their photo, if they have one,
 * is the picture. A profile with no posts to show is kept out of search: for a
 * signed-out visitor, a search engine included, that is every minor's (ADR
 * 0020), so it looks like anyone's who has not posted yet.
 */
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { handle } = await params
  const profile = await findProfile(handle)
  if (!profile || 'movedTo' in profile) return { title: `@${handle}`, robots: { index: false } }
  const url = `/u/${profile.handle}`
  const title = profileTitle(profile)
  const description = profileDescription(profile)
  const image = profileImage(profile)
  return {
    // The tab and search results read like X's: "Ada Obi (@ada)".
    title: { absolute: title },
    description,
    alternates: { canonical: url },
    robots: profile.postCount === 0 ? { index: false } : { index: true, follow: true, 'max-image-preview': 'large' },
    openGraph: { ...siteOpenGraph, type: 'profile', username: profile.handle, url, title, description, images: [image] },
    twitter: { card: 'summary_large_image', title, description, images: [image] },
    // Slack shows these two under the card, as it does for X profiles.
    other: {
      'twitter:label1': 'Posts',
      'twitter:data1': profile.postCount.toLocaleString('en-NG'),
      'twitter:label2': 'Followers',
      'twitter:data2': profile.followerCount.toLocaleString('en-NG'),
    },
  }
}

export default function ProfilePage(props: Props) {
  return (
    <Suspense fallback={<PostsSkeleton />}>
      <ProfileView {...props} />
    </Suspense>
  )
}

const count = (n: number, one: string, many: string) => (
  <span>
    <span className="font-semibold text-ink">{n.toLocaleString('en-NG')}</span> {n === 1 ? one : many}
  </span>
)

/** A count that opens its list of people (docs/adr/0046), as on X. A visitor is asked to sign in first. */
const countLink = (href: string, n: number, one: string, many: string) => (
  <Link href={href} prefetch={false} className="profile-count">
    <span className="font-semibold text-ink">{n.toLocaleString('en-NG')}</span> {n === 1 ? one : many}
  </Link>
)

const TABS: Record<ProfileFilter, { label: string; listLabel: string; none: string; older: string }> = {
  posts: { label: 'Posts', listLabel: 'Posts and reposts', none: 'has not posted yet', older: 'No older posts' },
  replies: { label: 'Replies', listLabel: 'Replies', none: 'has not replied to anyone yet', older: 'No older replies' },
  media: { label: 'Media', listLabel: 'Posts with images, videos or GIFs', none: 'has not posted any images, videos or GIFs yet', older: 'No older posts' },
}

const tabHref = (handle: string, tab: ProfileFilter) =>
  `/u/${encodeURIComponent(handle)}${tab === 'posts' ? '' : `?tab=${tab}`}`

async function ProfileView({ params, searchParams }: Props) {
  const [{ handle }, { cursor, tab: rawTab }] = await Promise.all([params, searchParams])
  const page = typeof cursor === 'string' ? cursor : undefined
  // Anything else, including a mangled ?tab=, shows the posts.
  const tab = PROFILE_FILTERS.find((t) => t === rawTab) ?? 'posts'

  const [profile, viewer] = await Promise.all([findProfile(handle), getViewer()])
  if (!profile) notFound()
  // A handle its owner gave up recently leads to the one they use now.
  if ('movedTo' in profile) redirect(`/u/${profile.movedTo}`)
  // Behind a block there is nothing to load: the API would return no posts anyway.
  const feed = profile.viewerBlocks ? { posts: [], cursor: null } : await getMemberPosts(profile.handle, tab, page)
  const viewerId = viewer.state === 'member' ? viewer.me.id : null
  const now = Date.now()

  return (
    <div className="page-stack">
      {/* For search engines, only on a profile that is in search (see generateMetadata). */}
      {profile.postCount > 0 ? (
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLd(profileStructuredData(profile, siteOrigin)) }} />
      ) : null}
      <header className="page-header profile-header">
        <p className="page-eyebrow">{profile.isSelf ? 'Your profile' : 'Member profile'}</p>
        <div className="profile-topline mt-4 flex flex-wrap items-start gap-4">
          <div className="flex min-w-0 grow basis-52 items-center gap-4">
            <Avatar handle={profile.handle} src={profile.avatar} size={64} />
            <div className="min-w-0 flex-1">
              <h1 className="page-title break-words">
                {profile.displayName ?? `@${profile.handle}`}
                {profile.identityBadge ? <> <IdentityBadge /></> : null}
                {profile.founderBadge ? <> <FounderBadge size={18} /></> : null}
                {profile.automatedBadge ? <> <OfficialBadge handle={profile.handle} size={18} onProfile /></> : null}
              </h1>
              {profile.displayName ? <p className="mt-1 break-words text-sm text-muted">@{profile.handle}</p> : null}
              {profile.automatedBadge ? <span className="chip mt-2">{officialAccountLabel(profile.handle)}</span> : null}
            </div>
          </div>

          {profile.isSelf ? (
            <Link href="/settings" className="btn btn-secondary">
              Edit profile
            </Link>
          ) : viewerId ? (
            <div className="flex shrink-0 items-center gap-1">
              {profile.viewerBlocks ? (
                <form action={setBlock}>
                  <input type="hidden" name="handle" value={profile.handle} />
                  <input type="hidden" name="on" value="0" />
                  <SubmitButton className="btn btn-secondary">Unblock</SubmitButton>
                </form>
              ) : (
                <>
                  {/* The bell (docs/adr/0047): offered only to someone who follows them, and on a minor's profile only to their circle. */}
                  {typeof profile.viewerBell === 'boolean' ? (
                    <form action={setBell}>
                      <input type="hidden" name="handle" value={profile.handle} />
                      <input type="hidden" name="on" value={profile.viewerBell ? '0' : '1'} />
                      <SubmitButton
                        pressed={profile.viewerBell}
                        label={
                          profile.viewerBell
                            ? `Bell on: you are told about each new post from @${profile.handle}. Turn it off`
                            : `Turn on the bell to be told about each new post from @${profile.handle}`
                        }
                        className="btn btn-ghost border-line profile-bell"
                      >
                        {profile.viewerBell ? <BellRingIcon size={18} /> : <BellPlusIcon size={18} />}
                      </SubmitButton>
                    </form>
                  ) : null}
                <form action={setFollow}>
                  <input type="hidden" name="handle" value={profile.handle} />
                  <input type="hidden" name="on" value={profile.viewerFollows ? '0' : '1'} />
                  <SubmitButton
                    pressed={profile.viewerFollows}
                    className={`btn ${profile.viewerFollows ? 'btn-secondary' : 'btn-primary'}`}
                  >
                    {profile.viewerFollows ? 'Following' : 'Follow'}
                  </SubmitButton>
                </form>
                </>
              )}

              <Menu label="More options" trigger={<DotsIcon />}>
                <form action={setMute}>
                  <input type="hidden" name="handle" value={profile.handle} />
                  <input type="hidden" name="on" value={profile.viewerMutes ? '0' : '1'} />
                  <SubmitButton className="menu-item">{profile.viewerMutes ? 'Unmute' : 'Mute'}</SubmitButton>
                </form>
                {profile.viewerBlocks ? null : (
                  <form action={setBlock}>
                    <input type="hidden" name="handle" value={profile.handle} />
                    <input type="hidden" name="on" value="1" />
                    <SubmitButton
                      className="menu-item menu-item-danger"
                      confirmMessage={`Block @${profile.handle}? You will stop seeing each other's posts.`}
                      confirmLabel={`Block @${profile.handle}`}
                    >
                      Block
                    </SubmitButton>
                  </form>
                )}
                <Link href={`/report?member=${profile.handle}`} className="menu-item">
                  Report account
                </Link>
              </Menu>
            </div>
          ) : null}
        </div>

        {profile.bio ? <p className="mt-5 whitespace-pre-wrap break-words text-[15px] leading-6">{profile.bio}</p> : null}
        <p className="mt-4 text-xs text-muted">
          Joined <LocalTime at={profile.joinedAt} as="month" />
        </p>
        {/* Chess (docs/adr/0028): only for members with Games, and loaded on its own so a slow answer never holds up the profile. */}
        {viewer.state === 'member' && viewer.me.features.games && !profile.viewerBlocks ? (
          <Suspense fallback={null}>
            <LichessLine handle={profile.handle} />
          </Suspense>
        ) : null}
        <p className="profile-stats mt-5 flex flex-wrap gap-x-5 gap-y-2 border-t border-line pt-4 text-sm text-muted">
          {count(profile.postCount, 'post', 'posts')}
          {countLink(listHref(profile.handle, 'followers'), profile.followerCount, 'follower', 'followers')}
          {countLink(listHref(profile.handle, 'following'), profile.followingCount, 'following', 'following')}
        </p>
      </header>

      {profile.viewerMutes && !profile.viewerBlocks ? (
        <p className="notice">You muted @{profile.handle}. Their posts only show here.</p>
      ) : null}

      {profile.viewerBlocks ? null : (
        <nav aria-label={`@${profile.handle}'s posts`} className="feed-tabs">
          {PROFILE_FILTERS.map((t) => (
            <Tab key={t} href={tabHref(profile.handle, t)} active={t === tab}>
              {TABS[t].label}
            </Tab>
          ))}
          <span className="feed-order"><span aria-hidden="true" /> Latest first</span>
        </nav>
      )}

      {/* Keyed so switching tabs starts a fresh list instead of reloading the old one's batches. */}
      <section key={tab} aria-label={`${TABS[tab].listLabel} by @${profile.handle}`} className="flex flex-col gap-3">
        {/* Only on the first page of Posts: the API sends it there and nowhere else. */}
        {feed.pinned ? <PostItem post={feed.pinned} viewerId={viewerId} now={now} pinned="profile" /> : null}
        <PostList
          posts={feed.posts}
          viewerId={viewerId}
          now={now}
          empty={
            profile.viewerBlocks
              ? { title: `You blocked @${profile.handle}`, detail: 'Unblock to see their posts.' }
              : page
                ? { title: TABS[tab].older }
                : { title: `@${profile.handle} ${TABS[tab].none}` }
          }
          more={{ source: { kind: 'member', handle: profile.handle, filter: tab }, cursor: feed.cursor }}
        />
      </section>
    </div>
  )
}

function Tab({ href, active, children }: { href: string; active: boolean; children: React.ReactNode }) {
  return (
    <Link href={href} aria-current={active ? 'page' : undefined} className="feed-tab">
      {children}
    </Link>
  )
}
