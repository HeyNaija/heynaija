import type { ProfileFilter } from '@/lib/api'
import { hashtagHref } from '@/lib/hashtags'

/** Which list of posts a page shows, so more of the same list can be loaded onto it. */
export type FeedSource =
  | { kind: 'latest' }
  | { kind: 'following' }
  | { kind: 'discover' }
  | { kind: 'community'; slug: string }
  | { kind: 'circle'; id: string }
  | { kind: 'hashtag'; tag: string }
  | { kind: 'member'; handle: string; filter: ProfileFilter }
  | { kind: 'bookmarks' }

/** The plain link to the next page: what "Older posts" does without JavaScript. */
export function olderHref(source: FeedSource, cursor: string) {
  const c = `cursor=${encodeURIComponent(cursor)}`
  switch (source.kind) {
    case 'latest':
      return `/?feed=latest&${c}`
    case 'following':
      return `/?feed=following&${c}`
    case 'discover':
      return `/?feed=discover&${c}`
    case 'community':
      return `/c/${encodeURIComponent(source.slug)}?${c}`
    case 'circle':
      return `/circles/${encodeURIComponent(source.id)}?${c}`
    case 'hashtag':
      return `${hashtagHref(source.tag)}?${c}`
    case 'member':
      return `/u/${encodeURIComponent(source.handle)}?${source.filter === 'posts' ? '' : `tab=${source.filter}&`}${c}`
    case 'bookmarks':
      return `/bookmarks?${c}`
  }
}
