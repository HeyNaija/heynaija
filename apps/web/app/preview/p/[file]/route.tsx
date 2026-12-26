import type { ReactElement, ReactNode } from 'react'
import { connection } from 'next/server'
import type { Post, Thread } from '@/lib/api'
import { gifMedia, gifShow } from '@/lib/gif/providers'
import { excerpt, linkTitle, mayShowMedia, memberName, previewText } from '@/lib/previews'
import { backdrop, contain, cover, ownPicture, wordmark } from '@/lib/preview-cards/assets'
import { asVisitor } from '@/lib/visitor-api'
import { LinkBox, MediaPostCard, PollBox, type PollView, QuoteBox, TextPostCard, type Tile } from '@/lib/preview-cards/cards'
import { fileStem, noPicture, previewJpeg } from '@/lib/preview-cards/render'
import { isUuid } from '@/lib/uuid'

/** A minute: a post deleted, hidden or marked sensitive stops showing its picture within one. */
const KEEP_SECONDS = 60

const when = (iso: string) =>
  new Intl.DateTimeFormat('en-NG', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Africa/Lagos' }).format(new Date(iso))

const duration = (ms: number) => {
  const s = Math.max(1, Math.round(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

const plural = (n: number, one: string) => `${n.toLocaleString('en-NG')} ${n === 1 ? one : `${one}s`}`

/**
 * The picture a link to a post shows (/preview/p/<id>.jpg): its pictures or its
 * video's frame when it has them, otherwise its words on a card. Drawn from what a
 * visitor is sent, so a post a visitor cannot see (deleted, removed, marked
 * sensitive, a minor's, in a sensitive community) has no picture at all.
 */
export async function GET(_request: Request, { params }: RouteContext<'/preview/p/[file]'>) {
  await connection()
  const id = fileStem((await params).file)
  if (!id || !isUuid(id)) return noPicture()
  const thread = await asVisitor<Thread>(`/v1/posts/${id}`)
  const post = thread?.post
  if (!thread || !post || post.deleted || post.unavailable) return noPicture()
  const parent = thread.ancestors.find((p) => p.id === post.replyParentId && !p.deleted)
  return previewJpeg(await postCard(post, parent?.authorHandle ?? null), KEEP_SECONDS)
}

async function postCard(post: Post, replyingTo: string | null): Promise<ReactElement> {
  const name = memberName(post.authorName, post.authorHandle)
  const avatarBytes = post.authorAvatar ? await ownPicture(`${post.authorAvatar}/256.webp`) : null
  const avatar = avatarBytes ? await cover(avatarBytes, 176, 176) : null
  const media = mayShowMedia(post)

  // Pictures, video and a GIF fill the picture, as on X.
  if (media && (post.images.length > 0 || post.video || post.gif)) {
    const tiles = await mediaTiles(post)
    if (tiles) {
      return (
        <MediaPostCard
          tiles={tiles.tiles}
          backdrop={tiles.backdrop}
          video={post.video && post.images.length === 0 ? { duration: duration(post.video.durationMs) } : null}
          label={tiles.label}
          author={{ avatar, name }}
          note={post.moderatorLabel?.title ?? null}
        />
      )
    }
  }

  // Everything else: the words, with what the post carries under them.
  const text = previewText(post)
  const context: string[] = []
  if (replyingTo) context.push(`Replying to @${replyingTo}`)
  if (post.story && post.story.number > 0) context.push(`Update ${post.story.number} of ${post.story.updates}`)
  else if (post.story && post.story.updates > 0) context.push(`Story · ${plural(post.story.updates, 'update')}`)
  if (post.community && context.length < 2) context.push(post.community.name)
  // A GIF whose provider gives its addresses only to the reader's browser (KLIPY).
  if (media && post.gif && gifShow(post.gif)) context.push(gifShow(post.gif)!.provider.credit)

  let extra: ReactNode = null
  let extraSize: 'none' | 'small' | 'large' = 'none'
  if (post.poll) {
    extra = <PollBox poll={pollView(post.poll)} />
    extraSize = post.poll.options.length > 2 ? 'large' : 'small'
  } else if (post.quote && !post.quote.unavailable) {
    const q = post.quote
    const first = !q.coverMedia ? q.images[0] : undefined
    const qBytes = first ? await ownPicture(`${first.src}/${first.animated ? 'still' : '640'}.webp`) : null
    const what = q.images.length > 1 ? `${q.images.length} photos` : q.images.length === 1 ? 'A photo' : q.hasVideo ? 'A video' : q.gif ? 'A GIF' : 'A post'
    extra = <QuoteBox name={memberName(q.authorName, q.authorHandle)} handle={q.authorHandle} text={excerpt(q.text || what, 140)} picture={qBytes ? await cover(qBytes, 240, 240) : null} />
    extraSize = 'small'
  } else if (post.linkPreview) {
    const card = post.linkPreview
    const big = !text
    const bytes = card.image && media ? await ownPicture(`${card.image.src}/640.webp`) : null
    const picture = bytes ? await cover(bytes, big ? 1084 : 440, big ? 250 : 300) : null
    extra = <LinkBox site={(card.kind === 'post' ? null : card.siteName) ?? new URL(card.url).hostname} title={linkTitle(card)} picture={picture} big={big} />
    extraSize = big ? 'large' : 'small'
  }

  return (
    <TextPostCard
      wordmark={await wordmark()}
      avatar={avatar}
      name={name}
      handle={post.authorHandle}
      when={when(post.createdAt)}
      context={context.slice(0, 3)}
      text={excerpt(text, 300)}
      extra={extra}
      extraSize={extraSize}
      note={post.moderatorLabel?.title ?? null}
    />
  )
}

/**
 * The post's pictures (up to four, in X's grid), its video's frame or its GIF's
 * first frame, ready to draw, with the label that goes on them. Null when they
 * cannot be read: the post's words are drawn instead.
 */
async function mediaTiles(post: Post): Promise<{ tiles: Tile[]; backdrop: string | null; label: string | null } | null> {
  const whole = async (picture: Buffer | null, label: string | null) =>
    picture ? { tiles: [await contain(picture, 1200, 630)], backdrop: await backdrop(picture, 1200, 630), label } : null
  if (post.images.length === 0 && post.video) return whole(await ownPicture(post.video.posterUrl), null)
  if (post.images.length === 0 && post.gif) {
    const gif = gifMedia(post.gif)
    return gif ? whole(await ownPicture(gif.stillUrl), gif.provider.credit) : null
  }
  const shown = post.images.slice(0, 4)
  const size = shown.length === 1 ? '1600' : '640'
  const files = await Promise.all(shown.map((i) => ownPicture(`${i.src}/${i.animated ? 'still' : size}.webp`)))
  if (files.some((f) => !f)) return null
  const pictures = files as Buffer[]
  if (pictures.length === 1) return whole(pictures[0]!, shown[0]!.animated ? 'GIF' : null)
  // Each cell: half the width; full height for the first of 2 or 3, half for the rest.
  const cells = pictures.length === 2 ? [[596, 630], [596, 630]] : pictures.length === 3 ? [[596, 630], [596, 311], [596, 311]] : [[596, 311], [596, 311], [596, 311], [596, 311]]
  const tiles = await Promise.all(pictures.map(async (p, i) => ({ src: await cover(p, cells[i]![0]!, cells[i]![1]!), width: cells[i]![0]!, height: cells[i]![1]! })))
  return { tiles, backdrop: null, label: post.images.length > 4 ? `${post.images.length} photos` : null }
}

function pollView(poll: NonNullable<Post['poll']>): PollView {
  const total = poll.totalVotes
  const top = Math.max(0, ...poll.options.map((o) => o.voteCount))
  const options = [...poll.options]
    .sort((a, b) => a.position - b.position)
    .slice(0, 4)
    .map((o) => ({ text: o.text, votes: o.voteCount, share: total > 0 ? (o.voteCount / total) * 100 : 0, leading: total > 0 && o.voteCount === top }))
  const state = poll.closed ? 'Final results' : poll.expiresAt ? `Open until ${when(poll.expiresAt)}` : 'Open'
  return { options, footer: `${plural(total, 'vote')} · ${state}` }
}
