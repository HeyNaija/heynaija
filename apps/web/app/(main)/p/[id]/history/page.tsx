import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Suspense } from 'react'
import { LocalTime } from '@/app/ui/local-time'
import { PostsSkeleton } from '@/app/ui/post-item'
import { PostText } from '@/app/ui/post-text'
import { getPost, getPostVersions } from '@/lib/api'
import { textParts } from '@/lib/mentions'

export const metadata: Metadata = { title: 'Edit history', robots: { index: false } }

type Props = PageProps<'/p/[id]/history'>

export default function HistoryPage(props: Props) {
  return (
    <Suspense fallback={<PostsSkeleton />}>
      <HistoryView {...props} />
    </Suspense>
  )
}

/** What a post says now and what it said before each edit (docs/adr/0059), for anyone who can read it. */
async function HistoryView({ params }: Props) {
  const { id } = await params
  const [post, versions] = await Promise.all([getPost(id), getPostVersions(id)])
  if (!post || post.deleted || !versions) notFound()
  const media = post.images.length > 0 || post.video !== null || post.gif !== null

  return (
    <div className="page-stack">
      <div>
        <Link prefetch={false} href={`/p/${post.id}`} className="text-sm font-medium text-muted hover:text-ink hover:underline">
          Back to the post
        </Link>
        <h1 className="mt-4 text-2xl font-bold">Edit history</h1>
        <p className="mt-2 text-muted">
          {versions.length === 1
            ? `@${post.authorHandle} has not edited this post.`
            : `What this post by @${post.authorHandle} says now, and what it said before.`}
        </p>
      </div>

      <ol className="flex flex-col gap-3" aria-label="Versions, newest first">
        {versions.map((version, i) => {
          const first = i === versions.length - 1
          return (
            <li key={version.publishedAt} className="square-card p-4">
              <p className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted">
                <span className="font-semibold text-ink">{i === 0 ? 'Now' : first ? 'As first posted' : 'Before'}</span>
                <span aria-hidden="true">·</span>
                <LocalTime at={version.publishedAt} as="posted" title />
              </p>
              {version.text ? (
                <p className="mt-2 whitespace-pre-wrap break-words post-body">
                  <PostText parts={textParts(version.text, i === 0 ? post.mentions : [], version.links, version.hashtags)} />
                </p>
              ) : (
                <p className="mt-2 text-sm italic text-muted">{media ? 'No words, only what is attached.' : 'No words.'}</p>
              )}
            </li>
          )
        })}
      </ol>
      {media ? <p className="text-sm text-muted">Pictures, video and GIFs can’t be changed by an edit.</p> : null}
    </div>
  )
}
