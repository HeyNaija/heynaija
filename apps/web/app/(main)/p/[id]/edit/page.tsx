import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { Suspense } from 'react'
import { editPost } from '@/app/actions'
import { Composer } from '@/app/ui/composer'
import { LocalTime } from '@/app/ui/local-time'
import { PostGif } from '@/app/ui/post-gif'
import { PostImages } from '@/app/ui/post-images'
import { PostsSkeleton } from '@/app/ui/post-item'
import { PostVideo } from '@/app/ui/post-video'
import { QuotedPostCard } from '@/app/ui/quoted-post'
import { getPost, getViewer, type Post } from '@/lib/api'
import { currentDataSaver } from '@/lib/low-data-server'

export const metadata: Metadata = { title: 'Edit post', robots: { index: false } }

type Props = PageProps<'/p/[id]/edit'>

export default function EditPage(props: Props) {
  return (
    <Suspense fallback={<PostsSkeleton />}>
      <EditView {...props} />
    </Suspense>
  )
}

/** Changing the words of your own post, for 60 minutes after posting it (docs/adr/0059). */
async function EditView({ params }: Props) {
  const { id } = await params
  const [viewer, post] = await Promise.all([getViewer(), getPost(id)])
  if (viewer.state !== 'member') redirect(viewer.state === 'anonymous' ? '/login' : '/')
  // Someone else's post has no page here, whatever its state, and nobody has one while editing is off.
  if (!post || post.deleted || post.authorId !== viewer.me.id || !viewer.me.features?.postEdits) notFound()

  if (!post.viewerEdit) {
    return (
      <div className="page-stack">
        <header className="page-intro">
          <p className="page-eyebrow">Edit post</p>
          <h1 className="page-title">This post can’t be edited</h1>
          <p className="page-description">
            You can edit a post up to 5 times in the 60 minutes after posting it. Replies, polls and ideas can’t be edited.
          </p>
        </header>
        <Link href={`/p/${post.id}`} prefetch={false} className="btn btn-secondary self-start">
          Back to the post
        </Link>
      </div>
    )
  }

  const { until, left } = post.viewerEdit
  const media = post.images.length > 0 || post.video !== null || post.gif !== null
  return (
    <div className="page-stack">
      <header className="page-intro">
        <p className="page-eyebrow">Edit post</p>
        <h1 className="page-title">Change what it says</h1>
        <p className="page-description">
          You can edit this post until <LocalTime at={until} as="clock" />. {left === 1 ? 'This is your last edit.' : `You have ${left} edits left.`}
          {media ? ' Its pictures and video stay as you posted them.' : ''}
        </p>
      </header>
      <Composer
        handle={viewer.me.handle}
        avatar={viewer.me.avatar}
        media={false}
        polls={false}
        replyControls={false}
        placeholder="What does it say?"
        submitAction={editPost}
        circle={post.circle ? { name: post.circle.name } : undefined}
        edit={{
          id: post.id,
          text: post.text,
          links: post.links.filter((link) => link.words).map(({ start, length, url }) => ({ start, length, url })),
          attached: media || post.quote ? <Attached post={post} /> : undefined,
          media,
        }}
      />
      <Link prefetch={false} href={`/p/${post.id}`} className="self-start text-sm font-medium text-muted hover:text-ink hover:underline">
        Cancel
      </Link>
    </div>
  )
}

/** What the post carries and keeps: its pictures, video or GIF, and the post it quotes. */
async function Attached({ post }: { post: Post }) {
  const saver = await currentDataSaver()
  return (
    <>
      {post.images.length ? <PostImages images={post.images} saver={saver} /> : null}
      {post.video ? <PostVideo video={post.video} held={saver} /> : null}
      {post.gif ? <PostGif gif={post.gif} held={saver} /> : null}
      {post.quote ? <QuotedPostCard quote={post.quote} now={Date.now()} saver={saver} /> : null}
    </>
  )
}
