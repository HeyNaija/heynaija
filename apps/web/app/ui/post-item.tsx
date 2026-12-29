import { reportPostHref } from '@/lib/report-href'
import { gistReplyHref, replyQuery, type ReplyOrder } from '@/lib/thread-state'
import Link from 'next/link'
import type { ReactNode } from 'react'
import { deletePost, hideGistReply, setBlock, setBookmark, setCommunityPin, setMute, setProfilePin, setReplyAudience, setSensitive } from '@/app/actions'
import { getViewer, type Post } from '@/lib/api'
import { currentDataSaver } from '@/lib/low-data-server'
import { textParts } from '@/lib/mentions'
import { previewParts } from '@/lib/post-length'
import { storyUpdateHref } from '@/lib/story-fold'
import { excerpt } from '@/lib/previews'
import { REPLY_AUDIENCES } from '@/lib/reply-audience'
import { replyContextView } from '@/lib/reply-context'
import { canMarkSensitive } from '@/lib/sensitive'
import { circleHref } from '@/lib/circles'
import { Avatar } from './avatar'
import { EmptyState } from './empty-state'
import type { FeedSource } from './feed-source'
import { FounderBadge } from './founder-badge'
import { OfficialBadge } from './official-badge'
import { BookmarkIcon, BubbleIcon, DotsIcon, HeartIcon, LockIcon, PinIcon, RepostIcon } from './icons'
import { LikeButton } from './like-button'
import { LinkCard } from './link-card'
import { ModeratorLabelNote } from './moderator-label'
import { LocalTime } from './local-time'
import { LongPostText } from './long-post-text'
import { Menu } from './menu'
import { MorePosts } from './more-posts'
import { ComposeLink } from './new-post-link'
import { PollCard } from './poll-card'
import { MediaCover } from './media-cover'
import { PostGif } from './post-gif'
import { PostImages } from './post-images'
import { PostVideo } from './post-video'
import { PostPermalink } from './post-permalink'
import { PostText } from './post-text'
import { QuotedPostCard } from './quoted-post'
import { ReplyLink } from './reply-link'
import { RepostButton } from './repost-button'
import { ShareButton } from './share-button'
import { StoryStart } from './story'
import { SubmitButton } from './submit-button'
import { ThreadAuthorLabel } from './thread-author'

/** The shared surface for forms, cases and other distinct objects. */
export const card = 'square-card'

/** What someone the reader follows did, in Discover's reason line. */
const VIA_ACTION: Record<NonNullable<Post['via']>['action'], string> = {
  replied: 'replied',
  quoted: 'quoted this',
  reposted: 'reposted',
}

const REPLY_AUDIENCE_LABEL = {
  everyone: 'Everyone can reply',
  following: 'People you follow can reply',
  mentioned: 'Only people mentioned can reply',
} satisfies Record<Post['replyAudience'], string>

/** The note under a limited conversation's first post, worded for whoever reads it. */
const replyAudienceNote = (post: Post, viewerId: string | null) =>
  post.replyAudience === 'following' && post.authorId !== viewerId
    ? `People @${post.authorHandle} follows can reply`
    : REPLY_AUDIENCE_LABEL[post.replyAudience]

// The media a post carries is held back for readers saving data. Each reads that
// choice itself (cookie and Save-Data header), so PostItem and its callers stay as they were.
async function SaverImages({ images }: { images: Post['images'] }) {
  return <PostImages images={images} saver={await currentDataSaver()} />
}
async function SaverVideo({ video }: { video: NonNullable<Post['video']> }) {
  return <PostVideo video={video} held={await currentDataSaver()} />
}
async function SaverGif({ gif }: { gif: NonNullable<Post['gif']> }) {
  return <PostGif gif={gif} held={await currentDataSaver()} />
}
async function SaverQuote({ quote, now }: { quote: NonNullable<Post['quote']>; now: number }) {
  return <QuotedPostCard quote={quote} now={now} saver={await currentDataSaver()} />
}
async function SaverLinkCard({ preview, now }: { preview: NonNullable<Post['linkPreview']>; now: number }) {
  return <LinkCard preview={preview} now={now} saver={await currentDataSaver()} />
}

/**
 * The author's own sensitive mark (ADR 0020): offered while they may mark posts,
 * and taking their own mark off always works. A moderator's mark, or the one a
 * community marked sensitive gives all its posts, is not theirs to change.
 */
async function SensitiveMenuItem({ post }: { post: Post }) {
  if (post.sensitive === 'moderator' || post.sensitive === 'community') return null
  const marked = post.sensitive === 'author'
  if (!marked) {
    const viewer = await getViewer()
    if (viewer.state !== 'member' || !canMarkSensitive(viewer.me)) return null
  }
  return (
    <form action={setSensitive}>
      <input type="hidden" name="id" value={post.id} />
      <input type="hidden" name="on" value={marked ? '0' : '1'} />
      <SubmitButton className="menu-item">{marked ? 'Remove sensitive mark' : 'Mark as sensitive'}</SubmitButton>
    </form>
  )
}

/** Edit, for the author, while the post can still be edited (docs/adr/0059). */
async function EditMenuItem({ post }: { post: Post }) {
  if (!post.viewerEdit) return null
  const viewer = await getViewer()
  if (viewer.state !== 'member' || !viewer.me.features?.postEdits) return null
  return (
    <Link prefetch={false} href={`/p/${post.id}/edit#compose`} className="menu-item">
      Edit post
    </Link>
  )
}

/** The author's choices of who may reply, as far as the API lets them go: a minor's never include everyone (ADR 0020). */
async function ReplyAudienceMenuItems({ post }: { post: Post }) {
  const viewer = await getViewer()
  const allowed = viewer.state === 'member' ? (viewer.me.replyAudiences ?? REPLY_AUDIENCES) : REPLY_AUDIENCES
  return REPLY_AUDIENCES.filter((audience) => allowed.includes(audience)).map((audience) => (
    <form action={setReplyAudience} key={audience}>
      <input type="hidden" name="id" value={post.id} />
      <input type="hidden" name="audience" value={audience} />
      <SubmitButton className="menu-item" pressed={post.replyAudience === audience}>
        {REPLY_AUDIENCE_LABEL[audience]}
      </SubmitButton>
    </form>
  ))
}

export function PostItem({
  post,
  viewerId,
  now,
  focused = false,
  inThread = false,
  hideCommunity = false,
  hideCircle = false,
  explain = false,
  replyAction,
  threadToggle,
  pinned,
  gist,
}: {
  post: Post
  /** Null for visitors who are not signed-in members. */
  viewerId: string | null
  now: number
  /** The post a thread page is about: shown larger. */
  focused?: boolean
  /** On a thread page the conversation is already on screen, so replies need no pointer to it. */
  inThread?: boolean
  /** On a community's own page, every post is from it; the label would be noise. */
  hideCommunity?: boolean
  /** On a circle's own page, likewise for its circle (docs/adr/0053). */
  hideCircle?: boolean
  /** Home feeds say why every post is there, not only the ones the Following feed picked. */
  explain?: boolean
  /** A thread supplies an in-place target picker; ordinary feeds retain navigation. */
  replyAction?: ReactNode
  /** A thread's control for the replies under this one, after the counts. */
  threadToggle?: ReactNode
  /** Shown above the list as the profile's or the community's pinned post. */
  pinned?: 'profile' | 'community'
  /** A reply in this Gist's comment section: read, liked and hidden through the Gist, never reposted, saved or shared. */
  gist?: { id: string; viewerIsHost: boolean; order?: ReplyOrder }
}) {
  if (post.deleted) {
    return <p className="post-card text-sm italic text-muted">This post is no longer available.</p>
  }

  const href = gist ? gistReplyHref(gist.id, post.id, replyQuery(gist.order ?? 'newest', null)) : `/p/${post.id}`
  const compact = inThread && !focused
  const openLabel = `Open ${post.replyParentId ? 'reply' : 'post'} by @${post.authorHandle}`
  const parts = textParts(post.text, post.mentions, post.links, post.hashtags)
  // A long post shows only its start in a list, and Show more shows the rest in place;
  // its own page shows all of it.
  // Keke's daily news is shown whole in lists too: five headlines read at once (docs/adr/0030).
  const shown = focused || post.wholeInLists ? { parts, cut: false } : previewParts(parts)
  // Text with links of its own cannot sit inside the post's permalink.
  const rich = parts.some((part) => part.handle || part.tag || part.href)
  const likes = post.likeCount === 1 ? '1 like' : `${post.likeCount} likes`
  const reposts = post.repostCount === 1 ? '1 repost' : `${post.repostCount} reposts`
  const community = post.community ? (
    <Link prefetch={false} href={`/c/${post.community.slug}`} className="font-semibold text-accent-strong hover:underline">
      {post.community.name}
    </Link>
  ) : null
  // A post in a circle (docs/adr/0053) shows a lock and the circle's name, wherever it is shown.
  const circle = post.circle ? (
    <Link prefetch={false} href={circleHref(post.circle.id)} className="font-semibold text-accent-strong hover:underline">
      {post.circle.name}
    </Link>
  ) : null
  const reposter = post.reason === 'repost' ? post.repostedBy : null
  const why =
    pinned ? (
      <span className="inline-flex items-center gap-1.5">
        <PinIcon size={13} />
        {pinned === 'community' ? 'Pinned by the moderators' : 'Pinned'}
      </span>
    ) : reposter ? (
      <span className="inline-flex items-center gap-1.5">
        <RepostIcon size={13} />
        {reposter.id === viewerId ? (
          'You reposted'
        ) : (
          <span>
            <Link prefetch={false} href={`/u/${reposter.handle}`} className="font-semibold text-accent-strong hover:underline">
              @{reposter.handle}
            </Link>{' '}
            reposted
          </span>
        )}
      </span>
    ) : post.reason === 'network' && post.via ? (
      <span>
        <Link prefetch={false} href={`/u/${post.via.handle}`} className="font-semibold text-accent-strong hover:underline">
          @{post.via.handle}
        </Link>{' '}
        {VIA_ACTION[post.via.action]}
        {post.via.others ? `, and ${post.via.others === 1 ? '1 other' : `${post.via.others} others`} you follow joined in` : null}
      </span>
    ) : post.reason === 'own' && explain ? (
      <>Your post</>
    ) : post.reason === 'active' ? (
      <>Active on HeyNaija</>
    ) : post.reason === 'recent' ? (
      <>New on HeyNaija</>
    ) : post.reason === 'following' ? (
      <>You follow @{post.authorHandle}</>
    ) : post.reason === 'community' && community ? (
      <>From {community}, which you joined</>
    ) : post.reason === 'circle' && circle ? (
      <span className="inline-flex items-center gap-1.5">
        <LockIcon size={13} />
        <span>From your circle {circle}</span>
      </span>
    ) : explain && community ? (
      <>Posted in {community}</>
    ) : null
  // A community's moderators keep one post at its top; the menu offers it to them anywhere.
  const communityPin =
    post.viewerCanPinInCommunity && post.community ? (
      <form action={setCommunityPin}>
        <input type="hidden" name="id" value={post.id} />
        <input type="hidden" name="on" value={post.pinnedInCommunity ? '0' : '1'} />
        <SubmitButton className="menu-item">
          {post.pinnedInCommunity ? `Unpin from ${post.community.name}` : `Pin to the top of ${post.community.name}`}
        </SubmitButton>
      </form>
    ) : null
  // The reason line already links the community when it names it; a chip would say it twice.
  const namesOther = post.reason !== null && post.reason !== 'community'
  const showChip = post.community && !hideCommunity && !compact && !(why && !namesOther && !reposter)
  // In a thread only the post in focus says which circle; every post around it is in the same one.
  const showCircle = post.circle && !hideCircle && post.reason !== 'circle' && (!inThread || focused)

  // In a list, a reply says whom it answers and shows the start of that post, joined to
  // it by a line; a thread already shows the conversation.
  const context = inThread || focused ? ({ kind: 'none' } as const) : replyContextView(post)
  const replyPreview =
    context.kind === 'parent' ? (
      <Link prefetch={false} href={context.href} tabIndex={-1} className="reply-parent">
        <span className="reply-parent-avatar"><Avatar handle={context.handle} src={context.avatar} size={24} /></span>
        <span className="reply-parent-text">
          <span className="reply-parent-who">
            <span className="truncate font-semibold text-ink">{context.name ?? `@${context.handle}`}</span>
            {context.name ? <span className="truncate">@{context.handle}</span> : null}
          </span>
          <span className="reply-parent-excerpt">{context.excerpt || 'Post with pictures'}</span>
        </span>
      </Link>
    ) : null
  const replyLabel =
    context.kind === 'parent' ? (
      <p className="reply-to">
        Replying to{' '}
        <Link prefetch={false} href={context.href} className="font-semibold text-accent-strong hover:underline">@{context.handle}</Link>
      </p>
    ) : context.kind === 'gone' ? (
      <p className="reply-to">{context.label}</p>
    ) : context.kind === 'link' ? (
      <Link prefetch={false} href={context.href} className="reply-to block hover:underline">{context.label}</Link>
    ) : null

  const card = (
    <article id={`post-${post.id}`} className={`post-card ${focused ? 'is-focused' : 'is-clickable'}${compact ? ' is-reply' : ''}`}>
      {why ? <p className="post-context">{why}</p> : null}

      {replyPreview}

      <div className="post-header flex gap-3">
        <Link prefetch={false} href={`/u/${post.authorHandle}`} tabIndex={-1} aria-hidden="true" className="h-fit rounded-full">
          <Avatar handle={post.authorHandle} src={post.authorAvatar} size={compact ? 32 : 42} />
        </Link>

        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-2">
            <div className="post-identity min-w-0">
              <p className="post-author flex items-center gap-1 text-[14px] leading-5">
                <Link prefetch={false} href={`/u/${post.authorHandle}`} className="block min-w-0 max-w-full truncate hover:underline">
                  <span className="truncate font-semibold">{post.authorName ?? `@${post.authorHandle}`}</span>
                </Link>
                {post.authorFounder ? <FounderBadge /> : null}
                {/* HeyNaija's own accounts carry the official tick; tapping it says they are automated (docs/adr/0028). */}
                {post.authorAutomated ? <OfficialBadge handle={post.authorHandle} /> : null}
              </p>
              {compact ? <ThreadAuthorLabel authorId={post.authorId} /> : null}
              <p className="post-meta">
                {post.authorName && !compact ? <><span className="truncate">@{post.authorHandle}</span><span aria-hidden="true">·</span></> : null}
                <Link prefetch={false} href={href} className="shrink-0 hover:underline">
                  {focused ? <LocalTime at={post.createdAt} as="posted" title /> : <LocalTime at={post.createdAt} now={now} title />}
                </Link>
                {/* Everyone can see that its words changed, and read what they were (docs/adr/0059). */}
                {post.editedAt ? (
                  <>
                    <span aria-hidden="true">·</span>
                    <Link prefetch={false} href={`/p/${post.id}/history`} className="shrink-0 hover:underline">
                      Edited<span className="sr-only">. See what it said before.</span>
                    </Link>
                  </>
                ) : null}
                {focused && inThread ? <ThreadAuthorLabel authorId={post.authorId} separator /> : null}
                {/* A story's first post in focus has the story bar under it instead. */}
                {post.story && (post.story.number > 0 || !focused) ? (
                  <>
                    <span aria-hidden="true">·</span>
                    {post.story.number > 0 ? (
                      <Link prefetch={false} href={storyUpdateHref(post.story.id, { id: post.id, number: post.story.number, updates: post.story.updates })} className="story-label shrink-0 hover:underline">
                        Update {post.story.number}
                      </Link>
                    ) : (
                      <span className="story-label shrink-0">Story</span>
                    )}
                  </>
                ) : null}
              </p>
              {showChip ? (
                <Link prefetch={false} href={`/c/${post.community!.slug}`} className="chip mt-1.5">
                  {post.community!.name}
                </Link>
              ) : null}
              {showCircle ? (
                <Link prefetch={false} href={circleHref(post.circle!.id)} className="chip circle-chip mt-1.5">
                  <LockIcon size={12} />
                  <span className="min-w-0 truncate">
                    <span className="sr-only">Only for </span>
                    {post.circle!.name}
                  </span>
                </Link>
              ) : null}
            </div>

            {viewerId ? (
              <Menu label="Post options" trigger={<DotsIcon />} className="-mr-2 -mt-1.5">
                {compact && !gist ? (
                  <form action={setBookmark}>
                    <input type="hidden" name="id" value={post.id} />
                    <input type="hidden" name="on" value={post.viewerBookmarked ? '0' : '1'} />
                    <SubmitButton className="menu-item" pressed={post.viewerBookmarked}>
                      <BookmarkIcon size={18} />
                      {post.viewerBookmarked ? 'Remove bookmark' : 'Bookmark'}
                    </SubmitButton>
                  </form>
                ) : null}
                {post.authorId === viewerId ? (
                  <>
                    <EditMenuItem post={post} />
                    {post.replyParentId || gist ? null : (
                      <>
                        {/* Any of your top-level posts becomes a story with its first update (docs/adr/0024),
                            written in the box at the end of the story. */}
                        <ComposeLink
                          prefetch={false}
                          href={post.story ? `/p/${post.story.id}#add-update` : `/p/${post.id}?add=update#add-update`}
                          label="Add update"
                          className="menu-item"
                        >
                          Add update
                        </ComposeLink>
                        {/* A circle's post can't be pinned to a profile, where others would see it. */}
                        {post.circle ? null : (
                          <form action={setProfilePin}>
                            <input type="hidden" name="id" value={post.id} />
                            <input type="hidden" name="on" value={post.pinnedOnProfile ? '0' : '1'} />
                            <SubmitButton className="menu-item">
                              {post.pinnedOnProfile ? 'Unpin from your profile' : 'Pin to your profile'}
                            </SubmitButton>
                          </form>
                        )}
                        <ReplyAudienceMenuItems post={post} />
                      </>
                    )}
                    {communityPin}
                    {gist ? null : <SensitiveMenuItem post={post} />}
                    <form action={deletePost}>
                      <input type="hidden" name="id" value={post.id} />
                      <SubmitButton
                        className="menu-item menu-item-danger"
                        confirmMessage="Delete this post? This cannot be undone."
                        confirmLabel="Delete post"
                      >
                        Delete post
                      </SubmitButton>
                    </form>
                  </>
                ) : (
                  <>
                    {communityPin}
                    {gist?.viewerIsHost ? (
                      <form action={hideGistReply}>
                        <input type="hidden" name="gist" value={gist.id} />
                        <input type="hidden" name="id" value={post.id} />
                        <input type="hidden" name="on" value="1" />
                        <SubmitButton className="menu-item">Hide reply</SubmitButton>
                      </form>
                    ) : null}
                    <Link prefetch={false} href={reportPostHref(post.id, gist?.id)} className="menu-item">
                      Report post
                    </Link>
                    <form action={setMute}>
                      <input type="hidden" name="handle" value={post.authorHandle} />
                      <input type="hidden" name="on" value="1" />
                      <SubmitButton className="menu-item">Mute @{post.authorHandle}</SubmitButton>
                    </form>
                    <form action={setBlock}>
                      <input type="hidden" name="handle" value={post.authorHandle} />
                      <input type="hidden" name="on" value="1" />
                      <SubmitButton
                        className="menu-item menu-item-danger"
                        confirmMessage={`Block @${post.authorHandle}? You will stop seeing each other's posts.`}
                        confirmLabel={`Block @${post.authorHandle}`}
                      >
                        Block @{post.authorHandle}
                      </SubmitButton>
                    </form>
                  </>
                )}
              </Menu>
            ) : null}
          </div>
        </div>
      </div>

      {replyLabel}

      {shown.cut ? (
        // Its start, and Show more for the rest in the same card.
        <LongPostText
          id={post.id}
          href={href}
          label={openLabel}
          rich={rich}
          start={shown.parts}
          whole={parts}
          of={` of this ${post.replyParentId ? 'reply' : 'post'} by @${post.authorHandle}`}
        />
      ) : post.text ? (
        <p className={`mt-3 whitespace-pre-wrap break-words ${focused ? 'text-base leading-relaxed' : 'post-body'}`}>
          {focused ? (
            <PostText parts={parts} />
          ) : rich ? (
            <PostPermalink href={href} label={openLabel} beside>
              <PostText parts={parts} />
            </PostPermalink>
          ) : (
            <PostPermalink href={href}>{post.text}</PostPermalink>
          )}
        </p>
      ) : !focused ? <PostPermalink href={href} label={openLabel}><span className="sr-only">Open conversation</span></PostPermalink> : null}
      {post.poll ? <PollCard postId={post.id} poll={post.poll} member={viewerId !== null} /> : null}
      {post.images.length ? (
        <div className="mt-3">
          <MediaCover covered={post.coverMedia}>
            <SaverImages images={post.images} />
          </MediaCover>
        </div>
      ) : null}
      {post.video ? (
        <div className="mt-3">
          <MediaCover covered={post.coverMedia}>
            <SaverVideo video={post.video} />
          </MediaCover>
        </div>
      ) : null}
      {post.gif ? (
        <div className="mt-3">
          <MediaCover covered={post.coverMedia}>
            <SaverGif gif={post.gif} />
          </MediaCover>
        </div>
      ) : null}
      {post.quote ? (
        <div className="mt-3">
          <SaverQuote quote={post.quote} now={now} />
        </div>
      ) : null}
      {/* A card for the first address, unless the post already has pictures or a quote to show.
          On a post marked sensitive, a card with a picture is covered as the post's own pictures are. */}
      {post.linkPreview && !post.images.length && !post.video && !post.gif && !post.quote ? (
        <div className="mt-3">
          <MediaCover covered={post.coverMedia && post.linkPreview.image !== null}>
            <SaverLinkCard preview={post.linkPreview} now={now} />
          </MediaCover>
        </div>
      ) : null}
      {/* A moderator's label (ADR 0049): under everything the post shows, above its buttons. */}
      {post.moderatorLabel ? <ModeratorLabelNote label={post.moderatorLabel} /> : null}
      {!post.replyParentId && post.replyAudience !== 'everyone' ? (
        <p className="reply-audience-note"><BubbleIcon size={14} /> {replyAudienceNote(post, viewerId)}</p>
      ) : null}

      <div className="post-actions">
        {replyAction ?? <ReplyLink id={post.id} href={`${href}#compose`} count={post.replyCount} disabled={viewerId !== null && !post.viewerCanReply} />}

        {/* A circle's post can't be reposted or quoted: it stays in its circle. */}
        {gist || post.circle ? null : viewerId ? (
          <RepostButton id={post.id} reposted={post.viewerReposted} count={post.repostCount} />
        ) : (
          <span className="icon-btn pointer-events-none">
            <RepostIcon size={18} />
            <span aria-hidden="true" className="tabular-nums">{post.repostCount}</span>
            <span className="sr-only">{reposts}</span>
          </span>
        )}

        {viewerId ? (
          <LikeButton id={post.id} liked={post.viewerLiked} count={post.likeCount} gistId={gist?.id} />
        ) : (
          <span className="icon-btn pointer-events-none">
            <HeartIcon size={18} />
            <span aria-hidden="true" className="tabular-nums">{post.likeCount}</span>
            <span className="sr-only">{likes}</span>
          </span>
        )}

        {threadToggle}

        <div className="post-actions-end">
          {viewerId && !compact && !gist ? (
            <form action={setBookmark}>
              <input type="hidden" name="id" value={post.id} />
              <input type="hidden" name="on" value={post.viewerBookmarked ? '0' : '1'} />
              <SubmitButton
                className="icon-btn"
                label={post.viewerBookmarked ? 'Remove bookmark' : 'Bookmark'}
                pressed={post.viewerBookmarked}
              >
                <BookmarkIcon size={18} filled={post.viewerBookmarked} />
              </SubmitButton>
            </form>
          ) : null}
          {/* Sharing sends the post's words to other apps, so a circle's post has no Share. */}
          {gist || post.circle ? null : <ShareButton id={post.id} handle={post.authorHandle} name={post.authorName} avatar={post.authorAvatar} text={excerpt(post.text)} />}
        </div>
      </div>
    </article>
  )
  // An update away from its story shows where it comes from: a story is shown once
  // in feeds, as its newest update, with its first post above it (docs/adr/0024).
  if (post.story && post.story.number > 0 && !inThread && !focused) {
    return (
      <div className="story-entry">
        <StoryStart story={post.story} />
        {card}
      </div>
    )
  }
  return card
}

export function PostList({
  posts,
  viewerId,
  now,
  empty,
  more,
  hideCommunity,
  hideCircle,
  explain,
  end,
}: {
  posts: Post[]
  viewerId: string | null
  now: number
  /** Shown when there are no posts: a short title, optionally with more detail and a next step. */
  empty: { title: string; detail?: ReactNode; action?: ReactNode }
  /** The feed these posts come from and where they end, so older posts can load onto the list. */
  more?: { source: FeedSource; cursor: string | null }
  hideCommunity?: boolean
  hideCircle?: boolean
  explain?: boolean
  /** Said where the list ends, in place of "No older posts". */
  end?: ReactNode
}) {
  if (posts.length === 0) {
    return (
      <EmptyState icon={<BubbleIcon size={22} />} title={empty.title} action={empty.action}>
        {empty.detail}
      </EmptyState>
    )
  }
  return (
    <>
      <ul className="post-list">
        {posts.map((post) => (
          <li key={post.id}>
            <PostItem post={post} viewerId={viewerId} now={now} hideCommunity={hideCommunity} hideCircle={hideCircle} explain={explain} />
          </li>
        ))}
      </ul>
      {more ? (
        <MorePosts source={more.source} cursor={more.cursor} version={now} shown={posts.map((post) => post.id)} end={end} />
      ) : null}
    </>
  )
}

/** Placeholder shaped like the posts that are about to arrive. */
export function PostsSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading" className="post-list">
      {[72, 48, 60].map((width) => (
        <div key={width} className="post-card flex gap-3">
          <span className="skeleton size-10 shrink-0 !rounded-full" />
          <div className="flex-1 space-y-2.5 py-1">
            <span className="skeleton block h-3.5 w-28" />
            <span className="skeleton block h-3.5" style={{ width: `${width}%` }} />
            <span className="skeleton block h-3.5 w-2/5" />
          </div>
        </div>
      ))}
    </div>
  )
}
