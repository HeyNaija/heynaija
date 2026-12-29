import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Suspense } from 'react'
import { PostItem, PostsSkeleton } from '@/app/ui/post-item'
import { ThreadConversation } from '@/app/ui/thread-conversation'
import { renderThreadRow } from '@/app/ui/thread-row'
import { IdeaPanel } from '@/app/ui/idea-panel'
import { getIdea, getReplies, getStoryUpdates, getThread, getViewer, type Post } from '@/lib/api'
import { defaultPreviewImage, postDescription, postImage, postShareTitle, postTitle, siteOpenGraph, siteOrigin } from '@/lib/previews'
import { storyUpdateHref } from '@/lib/story-fold'
import { jsonLd, postStructuredData } from '@/lib/structured-data'
import type { ReplyOrder } from '@/lib/thread-state'
import { ChevronIcon } from '@/app/ui/icons'
import { ThreadAuthorProvider } from '@/app/ui/thread-author'
import { BackToFeed } from '@/app/ui/back-to-feed'
import { composerOffersMark } from '@/lib/sensitive'
import { StoryBar, StoryNew, StoryStart } from '@/app/ui/story'
import { StorySpine } from '@/app/ui/story-spine'
import { Composer } from '@/app/ui/composer'
import { gifSearchNames } from '@/lib/gif/settings'

type Props = PageProps<'/p/[id]'>

/** How many posts above the parent stay open before the rest fold into one disclosure. */
const CHAIN_OPEN = 12

/** Pages of a story's updates read for "show them all": 100 each. */
const STORY_PAGES_MAX = 10

/** Every update of a story, oldest first, up to STORY_PAGES_MAX pages. */
async function allUpdates(id: string): Promise<Post[]> {
  const all: Post[] = []
  let cursor: string | undefined
  for (let i = 0; i < STORY_PAGES_MAX; i++) {
    const page = await getStoryUpdates(id, cursor)
    if (!page) break
    all.push(...page.posts)
    if (!page.cursor) break
    cursor = page.cursor
  }
  return all
}

/**
 * What a link to the post shows when pasted into WhatsApp or X. It asks the API
 * exactly as the page does (the fetch is shared), so a post the visitor cannot
 * see (deleted, removed, by someone blocked) gets a generic title and no text.
 * Preview fetchers and search engines are signed out, so they get what any
 * visitor would: nothing of a post marked sensitive or of a minor's (ADR 0020),
 * which the API sends them as missing, and the page is kept out of search.
 */
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params
  const thread = await getThread(id)
  const post = thread?.post
  // Only a circle's people ever get its posts (docs/adr/0053); even so, nothing of one
  // goes into the page's preview, and it is kept out of search.
  if (!thread || !post || post.deleted || post.circle) {
    return {
      title: 'Post',
      robots: { index: false },
      openGraph: { ...siteOpenGraph, type: 'website', images: [defaultPreviewImage] },
      twitter: { card: 'summary_large_image' },
    }
  }

  const parent = thread.ancestors.find((p) => p.id === post.replyParentId && !p.deleted)
  const replyingTo = parent?.authorHandle ?? null
  const url = `/p/${post.id}`
  const title = postShareTitle(post)
  const description = postDescription(post, replyingTo)
  const image = postImage(post, replyingTo)

  return {
    // The tab and search results carry the words, as X's do; previews put them under the name.
    title: { absolute: postTitle(post) },
    description,
    alternates: { canonical: url },
    robots: { index: true, follow: true, 'max-image-preview': 'large' },
    openGraph: {
      ...siteOpenGraph,
      type: 'article',
      url,
      title,
      description,
      publishedTime: post.createdAt,
      ...(post.editedAt ? { modifiedTime: post.editedAt } : {}),
      authors: [`/u/${post.authorHandle}`],
      images: [image],
    },
    twitter: { card: 'summary_large_image', title, description, images: [image] },
  }
}

export default function ThreadPage(props: Props) {
  return (
    <Suspense fallback={<PostsSkeleton />}>
      <ThreadView {...props} />
    </Suspense>
  )
}

async function ThreadView({ params, searchParams }: Props) {
  const [{ id }, query] = await Promise.all([params, searchParams])
  const order: ReplyOrder = query.replies === 'oldest' ? 'oldest' : 'newest'
  const [thread, viewer, idea] = await Promise.all([getThread(id, order), getViewer(), getIdea(id).catch(() => null)])
  if (!thread) notFound()

  const viewerId = viewer.state === 'member' ? viewer.me.id : null
  const now = Date.now()
  // Plain pagination links keep branch reading available without JavaScript.
  const page = typeof query.repliesCursor === 'string'
    ? await getReplies(id, query.repliesCursor, order).catch(() => null)
    : null
  const replies = page?.replies ?? thread.replies
  const cursor = page ? page.cursor : thread.replyCursor
  const parent = thread.ancestors.find((post) => post.id === thread.post.replyParentId)
  const older = thread.ancestors.filter((post) => post.id !== parent?.id)
  // Older posts are shown in full, down to the parent; a very long chain (the API
  // sends up to 50) keeps its nearest posts open and folds the rest away.
  const folded = older.slice(0, Math.max(0, older.length - CHAIN_OPEN))
  const shown = older.slice(folded.length)
  const chain = older.length > 0 || parent !== undefined || thread.ancestorsTruncated || !!thread.post.replyParentId
  // A truncated or unavailable root must not make the focused reply's author
  // look like the original poster. Only identify a visible top-level post.
  const original = [...thread.ancestors, thread.post].find((post) => !post.replyParentId && !post.deleted)
  // Its author writes the next update at the end, where it will go. Any other
  // top-level post of theirs gets the same box from Add update in its menu
  // (?add=update), and becomes a story with the first.
  const me = viewer.state === 'member' && viewer.me.id === thread.post.authorId ? viewer.me : null
  // A conversation in a circle stays there (docs/adr/0053): its replies and updates too.
  const conversationCircle = thread.post.circle?.name
  // A story's first post shows its updates under it (docs/adr/0024): the first
  // few, the rest folded after them, or all of them once asked. Its author always
  // sees them all, so the update they just added shows above their box.
  const story = thread.post.story
  const storyPage = story?.number === 0
  const everyUpdate = storyPage && (query.updates === 'all' || !!me) && story.updates > thread.updates.length
  const updates = everyUpdate ? await allUpdates(id) : thread.updates
  const foldedUpdates = storyPage ? Math.max(0, story.updates - updates.length) : 0
  const starting = !!me && !story && query.add === 'update' && !thread.post.replyParentId && !thread.post.deleted
  const writer = me && (storyPage || starting) ? (
    <Composer
      handle={me.handle}
      avatar={me.avatar}
      polls={me.features?.polls ?? false}
      gifs={gifSearchNames(me.features)}
      // An update starts with the first post's reply setting; it is changed from the post's menu.
      replyControls={false}
      videoLimits={me.videoLimits ?? null}
      sensitiveLabels={composerOffersMark(me)}
      placeholder={`Add update ${(story?.updates ?? 0) + 1}…`}
      story={{ id }}
      circle={conversationCircle ? { name: conversationCircle } : undefined}
    />
  ) : null
  const storyParts = storyPage || starting ? (
    <>
      {storyPage ? <StoryBar post={thread.post} viewerId={viewerId} /> : <StoryNew />}
      <StorySpine story={thread.post} updates={updates} folded={foldedUpdates} viewerId={viewerId} now={now} writer={writer} />
    </>
  ) : undefined

  // For search engines: the post, its author and the replies shown under it (lib/structured-data.ts).
  const structured = thread.post.deleted || thread.post.circle
    ? null
    : postStructuredData(thread.post, siteOrigin, { replies: replies.filter((reply) => !reply.unavailable) })

  return (
    <ThreadAuthorProvider authorId={original?.authorId ?? null}>
    <div className={`thread-view flex flex-col${parent ? ' has-chain' : ''}`}>
      {structured ? <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLd(structured) }} /> : null}
      <BackToFeed className="self-start text-sm font-medium text-muted hover:text-ink hover:underline" />

      {idea ? <IdeaPanel idea={idea} member={viewer.state === 'member'} /> : null}

      {story && story.number > 0 ? (
        <div className="story-context">
          <StoryStart story={story} />
          <p className="thread-context-note">
            Update {story.number} of {story.updates} ·{' '}
            <Link prefetch={false} href={storyUpdateHref(story.id, { id: thread.post.id, number: story.number, updates: story.updates })}>Read the whole story</Link>
          </p>
        </div>
      ) : null}

      {/* The conversation so far, each post leading down to the one in focus. Short
          lines between the cards join them (decorative: the order and the "Replying
          to" line say the same in words). */}
      {chain ? (
        <div className="thread-lineage">
          {thread.ancestorsTruncated ? (
            <p className="thread-context-note">
              Earlier posts are outside this view.
              {thread.earlierAncestorId ? <> <Link prefetch={false} href={`/p/${thread.earlierAncestorId}`}>Continue earlier conversation</Link></> : null}
            </p>
          ) : null}
          {folded.length ? (
            <details className="thread-context">
              <summary className="menu">
                <span>Show {folded.length} earlier {folded.length === 1 ? 'post' : 'posts'}</span>
                <ChevronIcon size={16} />
              </summary>
              <ol aria-label="Earlier in this conversation" className="thread-chain">
                {folded.map((post) => (
                  <li key={post.id}>
                    <PostItem post={post} viewerId={viewerId} now={now} inThread />
                  </li>
                ))}
              </ol>
            </details>
          ) : null}
          {shown.length || parent ? (
            <ol aria-label={folded.length ? 'Recent posts in this conversation' : 'Earlier in this conversation'} className="thread-chain">
              {shown.map((post) => (
                <li key={post.id}>
                  <PostItem post={post} viewerId={viewerId} now={now} inThread />
                </li>
              ))}
              {parent ? (
                <li key={parent.id} className="is-parent">
                  <PostItem post={parent} viewerId={viewerId} now={now} inThread />
                </li>
              ) : null}
            </ol>
          ) : null}
          {thread.post.replyParentId ? (
            <p className="thread-recipient">
              {parent && !parent.deleted ? `Replying to @${parent.authorHandle}` : 'Replying to an earlier post'}
            </p>
          ) : null}
        </div>
      ) : null}

      <ThreadConversation
        key={`${viewerId ?? 'visitor'}:${id}:${order}`}
        focus={{ id, parentId: thread.post.replyParentId, handle: thread.post.authorHandle, depth: 0 }}
        member={viewer.state === 'member' && thread.post.viewerCanReply ? { handle: viewer.me.handle, avatar: viewer.me.avatar, sensitiveLabels: composerOffersMark(viewer.me), gifs: gifSearchNames(viewer.me.features), circle: conversationCircle } : null}
        limited={viewer.state === 'member' && !thread.post.viewerCanReply}
        initialRows={replies.map((post) => renderThreadRow(post, viewerId, now, 1, thread.post.authorHandle))}
        cursor={cursor}
        order={order}
        version={now}
      >
        {renderThreadRow(thread.post, viewerId, now, 0, parent && !parent.deleted ? parent.authorHandle : null, true, undefined, storyParts).node}
      </ThreadConversation>
    </div>
    </ThreadAuthorProvider>
  )
}
