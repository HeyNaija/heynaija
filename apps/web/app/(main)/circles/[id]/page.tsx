import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { Suspense } from 'react'
import { Composer } from '@/app/ui/composer'
import { PostList, PostsSkeleton } from '@/app/ui/post-item'
import { circleHref, circlePlaceholder, isCircleId } from '@/lib/circles'
import { getCircle, getCirclePosts } from '@/lib/circles-server'
import { gifSearchNames } from '@/lib/gif/settings'
import { composerOffersMark } from '@/lib/sensitive'
import { orNotFound, schoolsMember } from '../../schools/_components/gate'
import { CircleHeader, CircleRefused } from '../_components/circle-parts'

type Props = PageProps<'/circles/[id]'>

// Members of the circle only, never indexed (docs/adr/0053).
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params
  const circle = isCircleId(id) ? await getCircle(id).catch(() => null) : null
  return { title: circle && !('refused' in circle) ? circle.name : 'Circle', robots: { index: false } }
}

/** A circle's page (docs/adr/0053): who can see it, its posts, and a box to post to it. */
export default function CirclePage(props: Props) {
  return (
    <div className="page-stack">
      <Suspense fallback={<PostsSkeleton />}>
        <CircleView {...props} />
      </Suspense>
    </div>
  )
}

async function CircleView({ params, searchParams }: Props) {
  const [{ id }, query] = await Promise.all([params, searchParams])
  if (!isCircleId(id)) notFound()
  const me = await schoolsMember(circleHref(id))
  const circle = await orNotFound(getCircle(id))
  if ('refused' in circle) return <CircleRefused code={circle.refused} />
  if (!circle.joined) return <CircleHeader circle={circle} done={query.done} tab="posts" />

  const cursor = typeof query.cursor === 'string' && query.cursor.length <= 200 ? query.cursor : undefined
  const feed = await orNotFound(getCirclePosts(circle.id, cursor))
  // Left, or taken out by a change of years, between the two reads.
  if ('refused' in feed) return <CircleRefused code={feed.refused} />
  const now = Date.now()

  return (
    <>
      <CircleHeader circle={circle} done={query.done} tab="posts" />
      <Composer
        handle={me.handle}
        avatar={me.avatar}
        polls={me.features?.polls ?? false}
        gifs={gifSearchNames(me.features)}
        replyControls={me.features?.replyControls ?? false}
        replyAudiences={me.replyAudiences}
        videoLimits={me.videoLimits ?? null}
        sensitiveLabels={composerOffersMark(me)}
        placeholder={circlePlaceholder(circle)}
        circle={{ id: circle.id, name: circle.name }}
      />
      <section aria-label={`Posts in ${circle.name}`} className="flex flex-col gap-3">
        <PostList
          posts={feed.posts}
          viewerId={me.id}
          now={now}
          hideCircle
          empty={
            cursor
              ? { title: 'No older posts' }
              : {
                  title: 'Nothing posted yet',
                  detail: 'Start it off: a memory, an old photo, or a plan to meet up.',
                }
          }
          more={{ source: { kind: 'circle', id: circle.id }, cursor: feed.cursor }}
        />
      </section>
    </>
  )
}
