// What a page tells search engines about itself in schema.org words (JSON-LD): a
// post is a SocialMediaPosting, a profile a ProfilePage, the home page the WebSite.
// Google reads these for its results (Discussion forum and Profile page rich
// results, the site's name above its links). Kept free of Next so that
// tests/structured-data.test.mjs can load it in plain Node.
//
// Each holds only what the page itself shows. A post marked sensitive, or whose
// media waits behind a cover, names no picture or video: the same rule as its
// link preview (mayShowMedia, ADR 0020 and 0025), whose signed addresses must
// never be stored.

import { linkTitle, mayShowMedia, memberName, previewText, type PreviewedPost } from './previews.ts'

type Origin = URL | string

/** An address on the site, or a media address, made absolute. */
const at = (path: string, origin: Origin) => new URL(path, origin).toString()

/** ISO 8601 duration: "PT1M5S". */
export function isoDuration(ms: number): string {
  const s = Math.max(1, Math.round(ms / 1000))
  const m = Math.floor(s / 60)
  return `PT${m > 0 ? `${m}M` : ''}${s % 60 > 0 || m === 0 ? `${s % 60}S` : ''}`
}

/** A counter of one kind of action: likes, replies, reposts, followers. */
const counter = (type: string, count: number) => ({
  '@type': 'InteractionCounter',
  interactionType: `https://schema.org/${type}`,
  userInteractionCount: count,
})

/** A member, as the author of a post. */
function person(handle: string, name: string | null | undefined, origin: Origin) {
  return {
    '@type': 'Person',
    name: memberName(name, handle),
    alternateName: `@${handle}`,
    url: at(`/u/${encodeURIComponent(handle)}`, origin),
  }
}

/** What structured data reads of a post: the preview's subset, and its counts. */
export type StructuredPost = PreviewedPost & {
  createdAt: string
  /** When its author last changed its words (docs/adr/0059). */
  editedAt?: string | null
  likeCount: number
  replyCount: number
  repostCount: number
  video: (NonNullable<PreviewedPost['video']> & { playlists?: { all: string } }) | null
}

/** A reply as the page lists it: enough to name it under the post. */
export type StructuredReply = Pick<PreviewedPost, 'id' | 'text' | 'authorHandle' | 'authorName' | 'sensitive'> & { createdAt: string; deleted?: boolean }

/** How many of the page's replies the post's data lists. */
export const COMMENTS_MAX = 10

/**
 * A post's page as Google's Discussion forum structured data asks for it: its
 * author, when it was posted, its words and any pictures or video it shows,
 * and the replies the page shows under it. None for a post marked sensitive,
 * which search engines are never sent (ADR 0020).
 */
export function postStructuredData(post: StructuredPost, origin: Origin, more: { replies?: StructuredReply[] } = {}) {
  if (post.sensitive) return null
  const url = at(`/p/${post.id}`, origin)
  const words = previewText(post)
  const media = mayShowMedia(post)
  const images = media ? post.images.map((i) => at(`${i.src}/${i.animated ? 'still' : '1600'}.webp`, origin)) : []
  const video = media && post.video ? post.video : null
  const replies = (more.replies ?? []).filter((r) => !r.deleted && !r.sensitive).slice(0, COMMENTS_MAX)

  return {
    '@context': 'https://schema.org',
    '@type': 'SocialMediaPosting',
    '@id': url,
    url,
    mainEntityOfPage: url,
    datePublished: post.createdAt,
    ...(post.editedAt ? { dateModified: post.editedAt } : {}),
    author: person(post.authorHandle, post.authorName, origin),
    ...(words ? { text: words } : {}),
    ...(images.length > 0 ? { image: images } : {}),
    ...(video
      ? {
          video: {
            '@type': 'VideoObject',
            name: video.description?.trim() || (words ? words.slice(0, 100) : `Video by ${memberName(post.authorName, post.authorHandle)}`),
            ...(video.description?.trim() ? { description: video.description.trim() } : {}),
            thumbnailUrl: at(video.posterUrl, origin),
            uploadDate: post.createdAt,
            duration: isoDuration(video.durationMs),
            width: video.width,
            height: video.height,
            ...(video.playlists ? { contentUrl: at(video.playlists.all, origin), encodingFormat: 'application/x-mpegURL' } : {}),
          },
        }
      : {}),
    ...(post.community ? { isPartOf: { '@type': 'WebPage', name: post.community.name, url: at(`/c/${encodeURIComponent(post.community.slug)}`, origin) } } : {}),
    ...(sharedContent(post, origin) ?? {}),
    interactionStatistic: [counter('LikeAction', post.likeCount), counter('ShareAction', post.repostCount)],
    commentCount: post.replyCount,
    ...(replies.length > 0
      ? {
          comment: replies.map((r) => {
            const text = previewText({ text: r.text })
            return {
              '@type': 'Comment',
              url: at(`/p/${r.id}`, origin),
              datePublished: r.createdAt,
              author: person(r.authorHandle, r.authorName, origin),
              ...(text ? { text } : {}),
            }
          }),
        }
      : {}),
  }
}

/** What a post passes on: the post it quotes, or the page its link card shows. */
function sharedContent(post: StructuredPost, origin: Origin) {
  const q = post.quote
  if (q && !q.unavailable) return { sharedContent: { '@type': 'SocialMediaPosting', url: at(`/p/${q.id}`, origin), author: person(q.authorHandle, q.authorName, origin) } }
  const card = post.linkPreview
  if (card) return { sharedContent: { '@type': 'WebPage', url: card.url, headline: linkTitle(card) } }
  return null
}

/** What structured data reads of a profile. */
export type StructuredProfile = {
  handle: string
  displayName: string | null
  bio: string
  avatar: string | null
  joinedAt: string
  postCount: number
  followerCount: number
  followingCount: number
}

/** A member's profile page, as Google's Profile page structured data asks for it. */
export function profileStructuredData(p: StructuredProfile, origin: Origin) {
  const url = at(`/u/${encodeURIComponent(p.handle)}`, origin)
  return {
    '@context': 'https://schema.org',
    '@type': 'ProfilePage',
    '@id': url,
    url,
    dateCreated: p.joinedAt,
    mainEntity: {
      '@type': 'Person',
      name: memberName(p.displayName, p.handle),
      alternateName: `@${p.handle}`,
      url,
      ...(p.bio.trim() ? { description: p.bio.trim() } : {}),
      ...(p.avatar ? { image: at(`${p.avatar}/256.webp`, origin) } : {}),
      // Followers are actions on them; their posts and whom they follow are theirs.
      interactionStatistic: counter('FollowAction', p.followerCount),
      agentInteractionStatistic: [counter('WriteAction', p.postCount), counter('FollowAction', p.followingCount)],
    },
  }
}

/** The site itself, on its home page: the name Google shows above its links. */
export function siteStructuredData(origin: Origin) {
  return {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    name: 'HeyNaija',
    alternateName: 'heynaija.ng',
    url: at('/', origin),
  }
}

/**
 * The text of a JSON-LD <script>. `<` is written as < so that no text of a
 * member's ("</script>…") can end the script early (the Next.js JSON-LD guide).
 */
export const jsonLd = (data: unknown) => JSON.stringify(data).replace(/</g, '\\u003c')
