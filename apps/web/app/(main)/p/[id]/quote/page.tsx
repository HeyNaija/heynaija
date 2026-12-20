import type { Metadata } from 'next'
import Link from 'next/link'
import { BOT_ONLY } from '@/lib/automated'
import { notFound, redirect } from 'next/navigation'
import { Suspense } from 'react'
import { createQuote } from '@/app/actions'
import { Composer } from '@/app/ui/composer'
import { PostsSkeleton } from '@/app/ui/post-item'
import { QuotedPostCard } from '@/app/ui/quoted-post'
import { getCommunities, getPost, getViewer } from '@/lib/api'
import { currentDataSaver } from '@/lib/low-data-server'
import { composerOffersMark } from '@/lib/sensitive'
import { gifSearchNames } from '@/lib/gif/settings'

export const metadata: Metadata = { title: 'Quote post' }

type Props = PageProps<'/p/[id]/quote'>

export default function QuotePage(props: Props) {
  return (
    <Suspense fallback={<PostsSkeleton />}>
      <QuoteView {...props} />
    </Suspense>
  )
}

/** Writing a quote post: your words above, the post you are quoting below. */
async function QuoteView({ params }: Props) {
  const { id } = await params
  const [viewer, post] = await Promise.all([getViewer(), getPost(id)])
  if (viewer.state !== 'member') redirect(viewer.state === 'anonymous' ? '/login' : '/')
  if (!post || post.deleted) notFound()
  // A circle's post stays in its circle (docs/adr/0053): it can't be quoted.
  if (post.circle) {
    return (
      <div className="page-stack">
        <header className="page-intro">
          <p className="page-eyebrow">Quote post</p>
          <h1 className="page-title">This post can’t be quoted</h1>
          <p className="page-description">
            It was posted in {post.circle.name}, so it stays there. Only the people in that circle can see it.
          </p>
        </header>
        <Link href={`/p/${encodeURIComponent(post.id)}`} prefetch={false} className="btn btn-secondary self-start">
          Back to the post
        </Link>
      </div>
    )
  }
  const joined = (await getCommunities()).filter((c) => c.viewerIsMember && !BOT_ONLY[c.slug])
  const saver = await currentDataSaver()

  return (
    <div className="page-stack">
      <header className="page-intro">
        <p className="page-eyebrow">Quote post</p>
        <h1 className="page-title">Add your take</h1>
        <p className="page-description">
          Your post shows @{post.authorHandle}’s post inside it. If they delete it, yours stays up with a note that it is gone.
        </p>
      </header>
      <Composer
        handle={viewer.me.handle}
        avatar={viewer.me.avatar}
        choices={joined}
        polls={viewer.me.features?.polls ?? false}
        gifs={gifSearchNames(viewer.me.features)}
        replyControls={viewer.me.features?.replyControls ?? false}
        replyAudiences={viewer.me.replyAudiences}
        sensitiveLabels={composerOffersMark(viewer.me)}
        placeholder="Add your thoughts…"
        submitAction={createQuote}
        quote={{ id: post.id, preview: <QuotedPostCard quote={{ ...post, hasVideo: post.video !== null }} now={Date.now()} saver={saver} /> }}
      />
      <Link prefetch={false} href={`/p/${post.id}`} className="self-start text-sm font-medium text-muted hover:text-ink hover:underline">
        Cancel
      </Link>
    </div>
  )
}
