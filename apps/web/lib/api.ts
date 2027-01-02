import 'server-only'
import { headers } from 'next/headers'
import { cache } from 'react'
import { getApiAuthHeaders, hasSessionCredentials } from './auth/server'
import type { PostCircle } from './circles'
import { LISTS, type ListKind } from './follow-lists'
import type { GifTag } from './gif/types.ts'
import type { GistView } from './gists'
import type { NotificationPreferences } from './notification-preferences'
import type { ReplyAudience } from './reply-audience'
import type { ReplyContext } from './reply-context'
import { CLOSED, isSignal, type PromiseBookSignal } from './promise-book'
import { isSourceContents, isSourceParam, isSourceSummary, isUnitPage, type SourceContents, type SourceSummary, type UnitPage } from './sources'
import type { VideoLimits, VideoRendition } from './video'
import type { ReplyOrder } from './thread-state'

// Server-to-server address of the NestJS API. Browsers never use this; they go
// through the /api rewrite in next.config.ts.
const API_URL = process.env.API_INTERNAL_URL ?? 'http://127.0.0.1:4000'

/** `avatar` fields are a path without the size suffix (see app/ui/avatar.tsx), or null. */
export type Me = {
  id: string
  handle: string
  displayName: string | null
  bio: string
  avatar: string | null
  /** Shown as a badge on the Notifications link. */
  unreadNotifications: number
  moderates: boolean
  /**
   * Who this member may let reply to a new post, the default first. A minor never
   * opens a conversation to everyone (ADR 0020). Missing from an older API: all of them.
   */
  replyAudiences?: ReplyAudience[]
  /** False until they finish or skip the welcome flow, which the home page sends them to. */
  onboarded: boolean
  /**
   * True until a member who joined before signup asked for a date of birth gives
   * theirs. The app shows them nothing but /birth-date until then (ADR 0020).
   */
  birthDateNeeded: boolean
  /**
   * Posts marked sensitive (ADR 0020): whether this member counts as an adult for
   * them (only then can they see or mark any), whether everything they post is
   * marked (by them, or by a moderator, which they cannot undo), and whether
   * their pictures and video are shown without a cover.
   */
  sensitive: { adult: boolean; markPosts: 'author' | 'moderator' | null; showMedia: boolean }
  /** Whether other members see this member's games on their profile (docs/adr/0028); off until they turn it on. */
  gamesOnProfile: boolean
  /**
   * What is switched on for this member: the API's feature flags by key (docs/feature-flags.md),
   * `games` among them (docs/adr/0028), and `gists` (docs/adr/0017). A missing key counts as off.
   */
  features: { gists: boolean; games?: boolean } & Record<string, boolean>
  /**
   * Whether they may start a Gist and speak in one, or only listen: under 18 and
   * no date of birth listen (ADR 0020). Never true without `features.gists`.
   */
  gistStage: boolean
  /**
   * The API's limits for a post's video while video is open to this member
   * (`features.videoPosts`, which is off under 18 and with no date of birth); null otherwise.
   */
  videoLimits?: VideoLimits | null
}

/**
 * `src` is a path without the size suffix: append `/640.webp` or `/1600.webp`. On a post marked
 * sensitive it is signed for this viewer and runs out within two hours (ADR 0025): never store it.
 */
export type PostImage = {
  src: string
  alt: string
  width: number
  height: number
  /** A GIF: `/640.webp` and `/1600.webp` move, and `/still.webp` is its first frame. */
  animated: boolean
}

/**
 * A post's one video, once it is ready (ADR 0021 section 9). Every URL is absolute on the media domain,
 * or, on a post marked sensitive, signed for this viewer on the site (ADR 0025).
 */
export type PostVideo = {
  id: string
  durationMs: number
  width: number
  height: number
  posterUrl: string
  /** HLS master playlists: every quality, and 240p to 480p. */
  playlists: { all: string; upTo480: string }
  description: string
  /** Smallest first. `height` is the short edge: 240, 360, 480 or 720; `bytes` counts its pieces. */
  renditions: VideoRendition[]
}

/**
 * A moderator's label on a post (ADR 0049 in docs/adr), with the words to show:
 * drawn as the API sends them, so the wording is the API's. `kind` is only for
 * telling labels apart; a kind this site does not know is drawn the same way.
 */
export type ModeratorLabel = {
  kind: string
  /** The first line, in bold; all a card with room for one line shows. */
  title: string
  text: string
  /** `site` is shown after the words, as for links behind words in posts. */
  link: { text: string; url: string; site: string }
}

/** The post a quote post quotes, or a placeholder when the reader cannot see it. */
export type QuotedPost =
  | {
      unavailable?: false
      id: string
      authorId: string
      authorHandle: string
      authorName: string | null
      authorAvatar: string | null
      authorFounder: boolean
      text: string
      images: PostImage[]
      /** Its GIF, if any: the card shows its first frame. */
      gif: GifTag | null
      /** It has a ready video: the card says so. */
      hasVideo: boolean
      /** Its images, GIF and video wait behind a cover (see `Post.coverMedia`). */
      coverMedia: boolean
      /** A moderator's label: the quote card shows its title. Missing from an API older than ADR 0049. */
      moderatorLabel?: ModeratorLabel | null
      createdAt: string
      /** When its author last changed its words, or null. Missing from an API older than ADR 0059. */
      editedAt?: string | null
      replyParentId: string | null
    }
  | { unavailable: true }

/**
 * An @handle in a post's text that leads to a member: where it is (in UTF-16
 * code units, as `String.prototype.slice` counts) and the handle they have now,
 * which differs from the text if they have renamed since.
 */
export type PostMention = { start: number; length: number; handle: string }

/**
 * A #hashtag in the text: where it is (UTF-16 code units) and the topic it is,
 * the key every spelling shares (lower case).
 */
export type PostHashtag = { start: number; length: number; tag: string }

/** A web address in the text: where it is (UTF-16 code units) and where it leads. Always http or https. */
/** An address in a post. `words`: put behind the author's own words with the Link button, rather than written out. */
export type PostLink = { start: number; length: number; url: string; words?: true }
export type { ReplyAudience }

export type Poll = {
  multiple: boolean
  expiresAt: string | null
  closed: boolean
  totalVotes: number
  viewerVoted: boolean
  options: { id: string; text: string; position: number; voteCount: number; viewerVoted: boolean }[]
}

export type LinkKind = 'article' | 'video' | 'image' | 'document' | 'music' | 'podcast' | 'product' | 'event' | 'book' | 'profile' | 'place' | 'post'

/** What the first web address in a post leads to, read by the server. */
export type LinkPreview = {
  url: string
  title: string
  description: string | null
  siteName: string | null
  /**
   * How the card is drawn: what the link leads to by the page's own account (an article,
   * a video, music, a podcast, a product, an event, a book, a profile or a place), a
   * picture shown whole, a file (a PDF) by name, or a `post` on X (ADR 0058): its author
   * in `title`, their @handle in `highlight` and its words, line breaks kept, in `description`.
   */
  kind: LinkKind
  /** The one fact the card puts forward: a price, a date, an @handle, a running time. */
  highlight: string | null
  /** A copy kept on our servers: append `/640.webp`. */
  image: { src: string; width: number; height: number } | null
  /** Of a `post` only: when it was posted, and whether it has pictures or a video to see on X. */
  postedAt?: string | null
  hasMedia?: boolean
}

/** The card a post being written will show (GET /v1/link-preview). `pending` while the page is read. */
export type DraftLinkPreview = { url: string | null; preview: LinkPreview | null; pending: boolean }

export type Post = {
  unavailable?: false
  id: string
  authorId: string
  authorHandle: string
  /** The author's chosen name; show the handle alone when null. */
  authorName: string | null
  authorAvatar: string | null
  /** The author has the Founder badge: one of the people who founded HeyNaija. */
  authorFounder: boolean
  /** The author is one of HeyNaija's automated accounts (The Arbiter); nobody signs in to it. */
  authorAutomated?: boolean
  text: string
  images: PostImage[]
  /** The post's video once it is ready; a held or unfinished one is never sent. */
  video: PostVideo | null
  /**
   * A GIF by its provider's name and id there, with the author's description. The reader's browser
   * loads it from that provider; a provider this app does not know shows "GIF unavailable".
   */
  gif: GifTag | null
  /**
   * Marked sensitive (ADR 0020), by its author, a moderator or its community (one
   * marked sensitive as a whole). Only adults and its author are sent such a post,
   * and only the author's own mark is theirs to take off.
   */
  sensitive: 'author' | 'moderator' | 'community' | null
  /** Its pictures and video wait behind a cover until the reader taps Show (`MediaCover`). The text never does. */
  coverMedia: boolean
  /** A moderator's label (ADR 0049), shown under the post to everyone; it hides nothing. Missing from an API older than that. */
  moderatorLabel?: ModeratorLabel | null
  /** Mentions of members the viewer can see, in order. Other @text stays plain. */
  mentions: PostMention[]
  /** Hashtags in the text, in order. */
  hashtags: PostHashtag[]
  /** Web addresses in the text, in order. */
  links: PostLink[]
  /** The card for the first address, once the server has read the page. */
  linkPreview: LinkPreview | null
  createdAt: string
  /** When its author last changed its words (docs/adr/0059), or null. Missing from an API older than that. */
  editedAt?: string | null
  /** On the viewer's own post, while they can still edit it: until when, and how many edits are left. */
  viewerEdit?: { until: string; left: number } | null
  replyParentId: string | null
  replyAudience: ReplyAudience
  viewerCanReply: boolean
  poll: Poll | null
  /** What a reply answers, in lists: a preview, or a placeholder. Null on other posts and in threads. */
  replyTo?: ReplyContext | null
  likeCount: number
  replyCount: number
  repostCount: number
  /** Thread pages also expose structural continuation through deleted intermediate rows. */
  hasReplies?: boolean
  viewerLiked: boolean
  viewerReposted: boolean
  viewerBookmarked: boolean
  /** Its author keeps it at the top of their profile. */
  pinnedOnProfile: boolean
  /** Its community's moderators keep it at the top of the community. */
  pinnedInCommunity: boolean
  /** The viewer moderates its community and may pin it there (top-level posts only). */
  viewerCanPinInCommunity: boolean
  deleted: boolean
  community: { slug: string; name: string } | null
  /**
   * The circle it was posted in (docs/adr/0053), shown with a lock: only the people
   * in that circle see it. Null for every other post.
   */
  circle: PostCircle | null
  /** A quote post's quoted post; null for other posts. */
  quote: QuotedPost | null
  /** The story it is part of (docs/adr/0024): its first post with updates, or one of them. Null for other posts. */
  story: PostStory | null
  /** Lists show it whole, with no Show more: Keke's daily news in Naija Today (docs/adr/0030). */
  wholeInLists?: true
  /**
   * Why the post is in the Following feed or Discover, or 'repost' on a profile;
   * null elsewhere. 'network', 'active' and 'recent' are Discover's; 'circle' is
   * Following's, for a post in one of the viewer's circles.
   */
  reason: 'own' | 'following' | 'community' | 'circle' | 'repost' | 'network' | 'active' | 'recent' | null
  /** Who reposted it, when `reason` is 'repost'. */
  repostedBy: { id: string; handle: string; displayName: string | null } | null
  /** In Discover, when `reason` is 'network': who the viewer follows that took part, and how many others did. */
  via?: { id: string; handle: string; displayName: string | null; action: 'replied' | 'quoted' | 'reposted'; others: number }
}

/**
 * A page of posts. The first page of a profile's posts and of a community also
 * has the post pinned above the list (null when none, or none the viewer may see).
 */
export type Feed = { posts: Post[]; cursor: string | null; pinned?: Post | null }

/** The lists on a member's profile: top-level posts, replies, and posts with images. */
export const PROFILE_FILTERS = ['posts', 'replies', 'media'] as const
export type ProfileFilter = (typeof PROFILE_FILTERS)[number]

export type UnavailableReply = {
  unavailable: true
  id: string
  replyParentId: string | null
  createdAt: string
  hasReplies: true
  /** Hidden by the Gist's host rather than deleted or taken down. */
  hiddenByHost?: true
}
export type ThreadReply = Post | UnavailableReply
export type ReplyPage = { replies: ThreadReply[]; cursor: string | null }

export type GistReplyAudience = 'everyone' | 'following' | 'mentioned' | 'off'
/** The top level of a Gist's comment section. */
export type GistReplies = ReplyPage & {
  count: number
  viewerCanReply: boolean
  viewerIsHost: boolean
  replyAudience: GistReplyAudience
}
/** A story as each of its posts carries it. */
export type PostStory = {
  /** The story's first post. */
  id: string
  /** 0 on the first post; an update's place among the live updates, from 1. */
  number: number
  updates: number
  followers: number
  following: boolean
  /** On an update, the first post (a placeholder when gone or hidden). Null on the first post. */
  start: QuotedPost | null
}

export type Thread = {
  ancestors: Post[]
  post: Post
  /** On a story's first post, its first few updates, oldest first (the rest are folded after them). Empty otherwise. */
  updates: Post[]
  replies: ThreadReply[]
  replyCursor: string | null
  ancestorsTruncated: boolean
  earlierAncestorId?: string | null
}

export type Community = {
  id: string
  slug: string
  name: string
  description: string
  memberCount: number
  /** Photo path without the size suffix; null for the subject icon. */
  photo: string | null
  viewerIsMember: boolean
  /** Featured by a site moderator: lists put featured communities first, in their order. Missing from an older API. */
  featured?: boolean
  /**
   * Announcements (docs/adr/0029). Whether the viewer may notify its members of
   * a new post: one of its moderators, while announcements are switched on.
   */
  viewerCanAnnounce?: boolean
  /** For someone who may: when its next announcement can go; null if one can go now. */
  nextAnnouncementAt?: string | null
  /** Whether the viewer is told of its announcements; null if they are not a member, or there are none to be told of. */
  viewerGetsAnnouncements?: boolean | null
}

export type CommunityDetail = Community & {
  rules: string
  /** Marked sensitive (ADR 0020): only adults are sent it, and every post in it is marked. */
  sensitive: boolean
  /** Its moderators and site moderators who count as adults may mark it, or take the mark off. */
  viewerCanMarkSensitive: boolean
  moderators: string[]
  viewerCanManagePhoto: boolean
  viewerIsSiteModerator: boolean
}

export type Profile = {
  id: string
  handle: string
  displayName: string | null
  bio: string
  avatar: string | null
  joinedAt: string
  postCount: number
  followerCount: number
  followingCount: number
  isSelf: boolean
  viewerFollows: boolean
  viewerBlocks: boolean
  viewerMutes: boolean
  /**
   * Show the green "NIN identity verified" tick. Decided by the API from a
   * reviewed, current verification the member chose to show; never inferred here.
   */
  identityBadge: boolean
  /** Show the Founder badge: one of the people who founded HeyNaija, granted by hand. */
  founderBadge: boolean
  /** One of HeyNaija's automated accounts (The Arbiter, docs/adr/0028). */
  automatedBadge?: boolean
  /**
   * The viewer's bell on this profile (docs/adr/0047): whether it is on. Null (or
   * absent) when it is not offered: signed out, your own profile, someone you do
   * not follow, or a minor who does not follow you.
   */
  viewerBell?: boolean | null
}

/**
 * Calls the API as the signed-in member by forwarding only the session cookie,
 * and the visitor's address, which nginx sets in X-Real-IP and the API counts
 * signed-out callers' rate limits by. (Requests the browser makes to /api go
 * through the rewrite in next.config.ts, which passes the header on itself.)
 */
export async function api(path: string, init: RequestInit = {}): Promise<Response> {
  const authHeaders = await getApiAuthHeaders()
  const address = (await headers()).get('x-real-ip')
  return fetch(`${API_URL}${path}`, {
    ...init,
    headers: {
      ...init.headers,
      ...authHeaders,
      ...(address ? { 'x-real-ip': address } : {}),
    },
  })
}

export type Viewer =
  | { state: 'anonymous' }
  | { state: 'member'; me: Me }
  // Signed in to Kratos, but the API refuses them: suspended, waiting for their
  // account's deletion (`deletion`), or never invited.
  | { state: 'blocked'; suspended: boolean; deletion: { scheduledFor: string } | null }

// The shell, the side rail and the page all ask who is looking; `cache` makes that
// one API call per request instead of three.
export const getViewer = cache(async (): Promise<Viewer> => {
  if (!(await hasSessionCredentials())) return { state: 'anonymous' }
  const res = await api('/v1/me')
  if (res.status === 401) return { state: 'anonymous' }
  if (res.status === 403) {
    const body = (await res.json().catch(() => ({}))) as { message?: string }
    if (body.message !== 'account_inactive') return { state: 'blocked', suspended: false, deletion: null }
    // Inactive: suspended, or waiting for deletion, which is what they need to know first.
    // Not finding out is no reason to tell them they are suspended.
    const deletion = await getAccountDeletion()
    if (!deletion) throw new Error('API /v1/me/deletion did not answer')
    return deletion.state === 'scheduled'
      ? { state: 'blocked', suspended: false, deletion: { scheduledFor: deletion.scheduledFor } }
      : { state: 'blocked', suspended: true, deletion: null }
  }
  if (!res.ok) throw new Error(`API /v1/me responded ${res.status}`)
  return { state: 'member', me: await res.json() }
})

async function getPage(path: string, cursor?: string): Promise<Feed> {
  const res = await api(cursor ? `${path}${path.includes('?') ? '&' : '?'}cursor=${encodeURIComponent(cursor)}` : path)
  // A mangled cursor in the URL should fall back to the first page, not crash.
  if (res.status === 400 && cursor) return getPage(path)
  if (!res.ok) throw new Error(`API ${path} responded ${res.status}`)
  return res.json()
}

export const getFeed = (cursor?: string) => getPage('/v1/feed', cursor)

/** Null when the visitor is not a signed-in member. */
export async function getFollowingFeed(cursor?: string): Promise<Feed | null> {
  try {
    return await getPage('/v1/feed/following', cursor)
  } catch {
    return null
  }
}

/** The rules Discover ranks by, as the API applies them (ADR 0014). */
export type DiscoverRules = {
  windowHours: number
  startingPoints: number
  conversationPoints: number
  likePoints: number
  repostPoints: number
  followedPoints: number
  followsAuthorPoints: number
  joinedCommunityPoints: number
  ageOffsetHours: number
  gravity: number
  authorDecay: number
  maxPosts: number
  reportsToHold: number
  ownPostsMinutes: number
  refreshSeconds: number
}

/** A page of Discover, ranked as of `asOf`. */
export type DiscoverFeed = Feed & { asOf: string; rules: DiscoverRules }

/**
 * A page of Discover. A first page asks to be ranked as of `at`, the moment the
 * reader opened it, so loading it again does not reorder it. Visitors who are not
 * signed in get the ranking every visitor gets. Null when it cannot be had.
 */
export async function getDiscoverFeed(cursor?: string, at?: string): Promise<DiscoverFeed | null> {
  try {
    return (await getPage(at && !cursor ? `/v1/feed/discover?at=${encodeURIComponent(at)}` : '/v1/feed/discover', cursor)) as DiscoverFeed
  } catch {
    return null
  }
}

export async function getDiscoverRules(): Promise<DiscoverRules> {
  const res = await api('/v1/feed/discover/rules')
  if (!res.ok) throw new Error(`API /v1/feed/discover/rules responded ${res.status}`)
  return res.json()
}

/**
 * The rules weekly highlights are chosen by, as the API applies them (ADR 0027),
 * when the week's run starts (a day of the week, 0 for Sunday, and an hour, in UTC),
 * and whether they are being sent to everyone yet.
 */
export type HighlightsRules = {
  awayDays: number
  stopAfterDays: number
  windowDays: number
  maxPosts: number
  minPosts: number
  conversationPoints: number
  likePoints: number
  repostPoints: number
  followedPoints: number
  followsAuthorPoints: number
  joinedCommunityPoints: number
  reportsToHold: number
  openHours: number
  weekday: number
  hourUtc: number
  live: boolean
}

export async function getHighlightsRules(): Promise<HighlightsRules> {
  const res = await api('/v1/highlights/rules')
  if (!res.ok) throw new Error(`API /v1/highlights/rules responded ${res.status}`)
  return res.json()
}

/**
 * Keke, the help bot (docs/adr/0030), as this server runs it: whether it answers
 * everyone (`live`) or anyone at all (`inUse`, a list included), which models it
 * can use and who a question is sent to, and its limits. Read from the API so
 * /about/keke and /privacy never say more or less than is true.
 */
export type KekeAbout = {
  live: boolean
  inUse: boolean
  models: { family: 'haiku' | 'deepseek'; name: string; maker: string; via: 'anthropic' | 'openrouter' }[]
  firstChoice: 'haiku' | 'deepseek' | null
  trial: boolean
  pages: string[]
  /** The documents Keke quotes from, section by section (/sources). Empty or absent while that is off. */
  sources?: SourceSummary[]
  /** How much of the conversation it is mentioned in Keke reads (ADR 0060). Null or absent while that is off for everyone. */
  conversation?: { above: number; first: number; newest: number } | null
  answerMax: number
  perHour: number
  perDay: number
  perConversation: number
  /** The daily news: on or not, its rule (Nigerian times) and its outlets. */
  news: {
    live: boolean
    /** Whether a day nobody checks is posted at 08:00 anyway, saying so (flag kekeNewsAutoPost). */
    autoPost: boolean
    rule: {
      minOutlets: number
      maxStories: number
      minStories: number
      windowHours: number
      draftAt: { hour: number; minute: number }
      publishAt: { hour: number; minute: number }
    }
    sources: { name: string; site: string }[]
  }
}

export async function getKekeAbout(): Promise<KekeAbout> {
  const res = await api('/v1/keke/about')
  if (!res.ok) throw new Error(`API /v1/keke/about responded ${res.status}`)
  return res.json()
}

/** Which guide pages are open (their flags). Nothing open if the API cannot say: a guide is never shown unchecked. */
export async function getGuides(): Promise<{ election: boolean }> {
  try {
    const res = await api('/v1/keke/guides')
    return res.ok ? await res.json() : { election: false }
  } catch {
    return { election: false }
  }
}

/**
 * The Promise Book's line from the API (GET /v1/promise-book): whether its pages
 * are open, whether pages not yet checked may show, and each entry's story. The
 * same for everyone, so asked without the viewer's session. Closed if the API
 * cannot say or says something else: a page is never shown on a guess.
 */
export const getPromiseBook = cache(async (): Promise<PromiseBookSignal> => {
  try {
    const res = await fetch(`${API_URL}/v1/promise-book`, { cache: 'no-store', signal: AbortSignal.timeout(4000) })
    if (!res.ok) {
      letGo(res)
      return CLOSED
    }
    const body: unknown = await res.json()
    return isSignal(body) ? body : CLOSED
  } catch {
    return CLOSED
  }
})

/** An entry on /mod's Promise Book section: its first line to choose it by, and where replies stand. */
export type PromiseBookDeskEntry = { id: string; postedAt: string; updates: number; lastUpdateAt: string | null; firstLine: string; repliesOpen: boolean }
export type PromiseBookDesk = { entries: PromiseBookDeskEntry[]; replies: { open: number; closed: number } }

/** The Promise Book section of /mod, for site moderators it is open to; null for anyone else. */
export async function getPromiseBookDesk(): Promise<PromiseBookDesk | null> {
  const res = await api('/v1/moderation/promise-book')
  if (!res.ok) {
    letGo(res)
    return null
  }
  return res.json()
}

/**
 * Lets go of an answer the page will not read. Never awaited: while a page renders,
 * Next.js keeps a copy of each GET's answer, and cancelling one copy only finishes
 * once the other is cancelled too, so awaiting it would hold the page open for good
 * (a site moderator the Promise Book's flag is not on for got a /mod that never
 * finished loading).
 */
function letGo(res: Response): void {
  void res.body?.cancel().catch(() => undefined)
}

/**
 * Keke's sources (/sources): the documents Keke quotes, a page for each section.
 * Public, and there only while their flag is on. Each of these fails closed: the
 * flag off, an unknown id, an answer that is not what lib/sources.ts expects, or
 * the API down all read as "not found", so the law's words are never shown from
 * a guess. `cache` lets a page and its metadata share one request.
 */
async function getSourceJson<T>(path: string, valid: (body: unknown) => body is T): Promise<T | null> {
  try {
    const res = await api(path)
    if (!res.ok) return null
    const body: unknown = await res.json()
    return valid(body) ? body : null
  } catch {
    return null
  }
}

/** Every source, while the flag is on; none when it is off or the API cannot say. */
export const getSources = cache(async (): Promise<SourceSummary[]> => {
  const body = await getSourceJson('/v1/keke/sources', (b): b is { sources: unknown[] } =>
    typeof b === 'object' && b !== null && Array.isArray((b as { sources?: unknown }).sources),
  )
  return body ? body.sources.filter(isSourceSummary) : []
})

/** A source and its contents, or null. */
export const getSource = cache(async (id: string): Promise<SourceContents | null> =>
  isSourceParam(id) ? getSourceJson(`/v1/keke/sources/${encodeURIComponent(id)}`, isSourceContents) : null,
)

/** One unit (a section, a part of a schedule) with its source and the units either side, or null. */
export const getSourceUnit = cache(async (id: string, slug: string): Promise<UnitPage | null> =>
  isSourceParam(id) && isSourceParam(slug)
    ? getSourceJson(`/v1/keke/sources/${encodeURIComponent(id)}/units/${encodeURIComponent(slug)}`, isUnitPage)
    : null,
)

export type KekeOutcome = 'answered' | 'not_covered' | 'off_topic' | 'unsourced' | 'failed' | 'refused'

/** Keke's month, for site moderators on /mod: each model's calls by outcome and cost, and the cap. */
export type KekeMonth = {
  month: string
  budgetUsd: number
  spentUsd: number
  stopped: boolean
  models: { model: string; name: string; via: string; calls: number; costUsd: number; outcomes: Partial<Record<KekeOutcome, number>> }[]
}

/** A story in Keke's daily news, as drafted, edited and posted. */
export type KekeNewsStory = { sentence: string; outlets: { id: string; name: string; title: string; url: string }[]; link: string; replyId?: string }

/** Today's news draft, for site moderators on /mod. `open` is whether it can still be approved or skipped (until 08:00). */
export type KekeNewsDraft = {
  day: string
  status: 'waiting' | 'approved' | 'skipped' | 'missed' | 'published' | 'too_few' | 'failed' | 'over_budget'
  stories: KekeNewsStory[]
  items: number
  outlets: number
  decidedBy: string | null
  decidedAt: string | null
  postId: string | null
  cutOff: string
  open: boolean
  /** Whether a draft still waiting at 08:00 is posted as Keke wrote it (flag kekeNewsAutoPost), rather than missed. */
  autoPost: boolean
}

/** Undefined for anyone who is not a site moderator; null when there is no draft today yet. */
export async function getKekeNews(): Promise<KekeNewsDraft | null | undefined> {
  const res = await api('/v1/keke/news')
  return res.ok ? ((await res.json()) as { draft: KekeNewsDraft | null }).draft : undefined
}

/** Null for anyone who is not a site moderator. */
export async function getKekeMonth(): Promise<KekeMonth | null> {
  const res = await api('/v1/keke/month')
  return res.ok ? res.json() : null
}

export type IdeaKind = 'idea' | 'problem'
export type IdeaStatus = 'under_review' | 'planned' | 'in_progress' | 'shipped' | 'not_now' | 'duplicate'
export type IdeaGroup = 'open' | 'shipped' | 'closed'

/** An idea or problem on the board (/ideas). It is also a post, with this ID. */
export type IdeaSummary = {
  id: string
  kind: IdeaKind
  title: string
  status: IdeaStatus
  votes: number
  viewerVoted: boolean
  replyCount: number
  createdAt: string
  author: { handle: string; displayName: string | null }
}

export type IdeaDetail = IdeaSummary & {
  statusReason: string | null
  duplicateOf: { id: string; title: string } | null
  timeline: { status: IdeaStatus; reason: string | null; at: string }[]
  viewerCanModerate: boolean
  /** Where a problem happened: only for its reporter and the board's moderators. */
  problem: { page: string | null; browser: string | null; appVersion: string | null } | null
}

export async function getIdeas(query: { group: IdeaGroup; kind?: IdeaKind; sort: 'top' | 'new'; cursor?: number }): Promise<{ ideas: IdeaSummary[]; cursor: number | null }> {
  const params = new URLSearchParams({ group: query.group, sort: query.sort })
  if (query.kind) params.set('kind', query.kind)
  if (query.cursor) params.set('cursor', String(query.cursor))
  const res = await api(`/v1/ideas?${params}`)
  if (!res.ok) throw new Error(`API /v1/ideas responded ${res.status}`)
  return res.json()
}

/** Null when the post is not an idea the visitor may see. */
export const getIdea = (id: string) => getOrNull<IdeaDetail>(`/v1/ideas/${encodeURIComponent(id)}`)

export const getMemberPosts = (handle: string, filter: ProfileFilter, cursor?: string) =>
  getPage(`/v1/members/${encodeURIComponent(handle)}/posts?filter=${filter}`, cursor)

/** The lists of people on a profile (docs/adr/0046), in the order of their tabs. */
export const FOLLOW_LISTS = LISTS
export type FollowList = ListKind

/** One person in a list on a profile, and how they and the viewer relate. */
export type FollowListMember = {
  handle: string
  displayName: string | null
  avatar: string | null
  founder: boolean
  bio: string
  identityBadge: boolean
  automatedBadge: boolean
  /** They follow the viewer: "Follows you". */
  followsYou: boolean
  viewerFollows: boolean
  /** The viewer themselves: no button. */
  isSelf: boolean
}

export type FollowListPage = { members: FollowListMember[]; cursor: string | null }

/**
 * A page of one of the lists on a profile, for a signed-in member. `hidden` when
 * the viewer sees the profile but not its lists: they blocked its member, or it is
 * a minor's (only they see theirs). Null when the profile is not found for them,
 * and `signedOut` when the session has gone.
 */
export async function getFollowList(
  handle: string,
  list: FollowList,
  cursor?: string,
): Promise<FollowListPage | { hidden: 'blocked' | 'lists_hidden' } | 'signedOut' | null> {
  const path = `/v1/members/${encodeURIComponent(handle)}/${list === 'known' ? 'followers/known' : list}`
  const res = await api(cursor ? `${path}?cursor=${encodeURIComponent(cursor)}` : path)
  if (res.status === 401) return 'signedOut'
  if (res.status === 404) return null
  // A mangled cursor in the address starts the list again.
  if (res.status === 400 && cursor) return getFollowList(handle, list)
  if (res.status === 403) {
    const body = (await res.json().catch(() => ({}))) as { code?: string }
    if (body.code === 'blocked' || body.code === 'lists_hidden') return { hidden: body.code }
  }
  if (!res.ok) throw new Error(`API ${path} responded ${res.status}`)
  return res.json()
}

async function getOrNull<T>(path: string): Promise<T | null> {
  const res = await api(path)
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`API ${path} responded ${res.status}`)
  return res.json()
}

/** One game from the API's registry (docs/games/GAMES.md); `cover` is null until approved art exists. */
export type GameManifest = {
  slug: string
  name: string
  tagline: string
  description: string
  cover: string | null
  status: 'live' | 'beta' | 'coming_soon'
  rankingType: 'rating' | 'points'
  supportsCompetitions: boolean
}

/** The games in registry order; null while Games is off or the member is not on its list (the API answers 404). */
export const getGames = () => getOrNull<{ games: GameManifest[] }>('/v1/games')

/** Lichess ratings by speed, as Lichess last said (docs/adr/0028). */
export type ChessRatings = Partial<Record<'blitz' | 'rapid' | 'classical' | 'correspondence', { rating: number; games: number; provisional: boolean }>>

export type ChessTimeControl =
  | { id: string; speed: 'blitz' | 'rapid' | 'classical'; limit: number; increment: number }
  | { id: string; speed: 'correspondence'; days: number }

export type ChessChallenge = {
  id: string
  opponent: { handle: string; displayName: string | null; avatar: string | null }
  /** Whether the viewer sent it. */
  sent: boolean
  rated: boolean
  speed: 'blitz' | 'rapid' | 'classical' | 'correspondence'
  /** "10+5", "3 days a move". */
  time: string
  /** The colour the viewer plays. */
  color: 'random' | 'white' | 'black'
  status: 'pending' | 'accepted' | 'declined' | 'cancelled' | 'failed' | 'expired'
  createdAt: string
  expiresAt: string
  /** The game on lichess.org, once accepted. */
  gameUrl: string | null
  /** The game's id, for its page here, once accepted. */
  gameId: string | null
  /** Whether The Arbiter opens a public thread in Chess Arena when it starts. */
  openThread: boolean
}

export type ChessOverview = {
  /** False where no token key is set: linking cannot be offered. */
  linkingAvailable: boolean
  account: { username: string; ratings: ChessRatings; ratingsRefreshedAt: string | null; linkedAt: string; url: string } | null
  timeControls: ChessTimeControl[]
  incoming: ChessChallenge[]
  outgoing: ChessChallenge[]
  recent: ChessChallenge[]
}

/** The chess page; null when Games is off for the member (the API answers 404). */
export const getChessOverview = () => getOrNull<ChessOverview>('/v1/games/chess')

/**
 * The chess line on a profile (docs/adr/0028). `shown` is the member's choice to show their games there:
 * while it is off, anyone else gets only a way to challenge them. They always get their own line.
 */
export type ProfileChess =
  | { shown: boolean; username: string; ratings: ChessRatings; url: string; canChallenge: boolean; playing: { id: string } | null }
  | { shown: false; canChallenge: true }

/** A member's Lichess account for their profile; null if they have none, the viewer cannot see them, or Games is off. */
export const getChessMember = (handle: string) => getOrNull<ProfileChess>(`/v1/games/chess/members/${encodeURIComponent(handle)}`)

export type ChessPlayer = { handle: string; displayName: string | null; avatar: string | null; rating: number | null; provisional: boolean }

/** A game as the API shows it (docs/adr/0028, phase 3). `version` goes up with every change. */
export type ChessGame = {
  id: string
  white: ChessPlayer
  black: ChessPlayer
  /** The colour the viewer plays; null for a spectator. */
  you: 'white' | 'black' | null
  rated: boolean
  speed: 'blitz' | 'rapid' | 'classical' | 'correspondence'
  time: string
  clock: { limit: number; increment: number } | null
  days: number | null
  status: string
  finished: boolean
  winner: 'white' | 'black' | null
  /** Every move so far, in UCI. */
  moves: string[]
  whiteMs: number | null
  blackMs: number | null
  clockAt: string | null
  drawOffer: 'white' | 'black' | null
  version: number
  startedAt: string
  finishedAt: string | null
  threadPostId: string | null
  resultPostId: string | null
  ratingsAfter: Record<'white' | 'black', { before: number | null; after: number | null }> | null
  lichessUrl: string
}

export type LiveChessGame = { id: string; white: ChessPlayer; black: ChessPlayer; speed: ChessGame['speed']; time: string; rated: boolean; startedAt: string; moveCount: number }

/** A game the viewer may watch; null when it is not there, or they may not see it. */
export const getChessGame = (id: string) => getOrNull<ChessGame>(`/v1/games/chess/games/${encodeURIComponent(id)}`)

export async function getLiveChessGames(): Promise<LiveChessGame[]> {
  const live = await getOrNull<{ games: LiveChessGame[] }>('/v1/games/chess/games/live')
  return live?.games ?? []
}

// --- Keno, free to play (docs/adr/0028, phase 4) -------------------------------

export type KenoTicket = { id: string; round: number; numbers: number[]; hits: number | null; points: number | null; createdAt: string }

/** A round: its hash from the start; its seed and numbers (in the order drawn) once drawn. */
export type KenoRound = {
  number: number
  drawsAt: string
  seedHash: string
  seed: string | null
  numbers: number[] | null
  drawnAt: string | null
  late: boolean
}

export type KenoPlay = {
  open: KenoRound & { closesAt: string }
  last: KenoRound | null
  openTickets: KenoTicket[]
  lastTickets: KenoTicket[]
  tokens: { left: number; daily: number; resetsAt: string }
  serverTime: string
  drawEveryMs: number
  /** Points a ticket of N numbers earns, by how many were drawn. */
  payouts: { version: string; table: Record<string, Record<string, number>> }
}

export type KenoBoardRow = { rank: number; handle: string; displayName: string | null; avatar: string | null; points: number; you: boolean }
export type KenoBoard = { period: 'month' | 'all'; season: string | null; rows: KenoBoardRow[]; you: KenoBoardRow | null }

/** The Keno page; null when Games is off for the member. */
export const getKenoPlay = () => getOrNull<KenoPlay>('/v1/games/keno/round')
export const getKenoRound = (n: number) => getOrNull<KenoRound>(`/v1/games/keno/rounds/${n}`)
export const getKenoRounds = (before?: number) => getOrNull<{ rounds: KenoRound[]; next: number | null }>(`/v1/games/keno/rounds${before ? `?before=${before}` : ''}`)
export const getKenoTickets = (before?: string) =>
  getOrNull<{ tickets: KenoTicket[]; next: string | null }>(`/v1/games/keno/tickets${before ? `?before=${encodeURIComponent(before)}` : ''}`)
export const getKenoBoard = (period: 'month' | 'all', limit = 50) => getOrNull<KenoBoard>(`/v1/games/keno/leaderboard?period=${period}&limit=${limit}`)

// --- Trivia, hosted live rounds (docs/adr/0028, phase 7) ------------------------

export type TriviaPerson = { handle: string; displayName: string | null; avatar: string | null }
export type TriviaStatus = 'draft' | 'scheduled' | 'live' | 'reviewing' | 'published' | 'cancelled'

export type TriviaRoundCard = {
  id: string
  title: string
  status: TriviaStatus
  startsAt: string
  questions: number
  secondsPerQuestion: number
  host: TriviaPerson
  community: { slug: string; name: string } | null
  /** Members who have answered at least once. */
  players: number
  /** The viewer's place, once the results are out. */
  yourPlace: number | null
}

/**
 * Where the viewer may post a round: null for anywhere (a site moderator); otherwise Game Night
 * or not, and the communities they moderate.
 */
export type TriviaHostsIn = { gameNight: boolean; communities: { slug: string; name: string }[] } | null

export type TriviaList = {
  live: TriviaRoundCard[]
  upcoming: TriviaRoundCard[]
  recent: TriviaRoundCard[]
  /** The rounds the viewer runs: their own, and as a community moderator every round in their communities. */
  hosting: TriviaRoundCard[]
  mayHost: boolean
  hostsIn: TriviaHostsIn
}

export type TriviaStanding = TriviaPerson & { rank: number; points: number; you: boolean }

/** A question's picture, already resized: append `/640.webp` or `/1600.webp` to `src`, as for a post's. */
export type TriviaPicture = { src: string; alt: string; width: number | null; height: number | null; animated: boolean }

/** The question being asked: its text, choices and picture only once it has opened, by the server's clock. */
export type TriviaCurrent = {
  id: string
  position: number
  opensAt: string
  closesAt: string
  kind: 'choice' | 'typed'
  prompt: string | null
  /** In the viewer's own order; `id` is what to send back. */
  choices: { id: number; text: string }[] | null
  image: TriviaPicture | null
  yourAnswer: { choice: number | null; text: string | null; ms: number } | null
}

/** The last question asked, with its answer, once it has closed. */
export type TriviaReveal = {
  id: string
  position: number
  prompt: string
  kind: 'choice' | 'typed'
  voided: boolean
  answer: string
  alsoAccepted: string[]
  explanation: string | null
  choices: { id: number; text: string; count: number; right: boolean }[] | null
  image: TriviaPicture | null
  answered: number
  rightCount: number
  firsts: (TriviaPerson & { ms: number })[]
  you: { choice: number | null; text: string | null; correct: boolean; points: number; place: number | null; ms: number } | null
}

/** A round as a player sees it. `version` goes up with every change; `serverTime` is the API's clock. */
export type TriviaRound = {
  id: string
  title: string
  status: TriviaStatus
  startsAt: string
  secondsPerQuestion: number
  questions: number
  host: TriviaPerson
  community: { slug: string; name: string } | null
  threadPostId: string | null
  resultPostId: string | null
  version: number
  serverTime: string
  /**
   * `host`: the viewer wrote it. `runs`: they may run it from the console now (a host who has lost
   * the role may not; older APIs leave it out). `canAnswer` is false for the host and for anyone else
   * who may see the answers (other hosts).
   */
  you: { host: boolean; runs?: boolean; canAnswer: boolean; points: number }
  current: TriviaCurrent | null
  last: TriviaReveal | null
  standings: TriviaStanding[]
  yourStanding: TriviaStanding | null
  final: boolean
  /** Before the first question, who is waiting to play; null after it, or if it cannot be read (older APIs leave it out). */
  lobby?: TriviaLobby | null
}

/**
 * A round's waiting room (docs/adr/0028). `stamp` moves on with each update; the page sends it
 * back as `lobby` so a newer one answers at once. `waiting` counts everyone the viewer may see,
 * themselves included when they play; `people` is the first 12: the viewer, then the newest.
 */
export type TriviaLobby = { stamp: number; waiting: number; people: (TriviaPerson & { you: boolean })[] }

export type TriviaHostQuestion = {
  id: string
  position: number
  kind: 'choice' | 'typed'
  prompt: string
  choices: string[] | null
  correctChoice: number | null
  accepted: string[] | null
  explanation: string | null
  /** `id` is the uploaded image's, which the form sends back. */
  image: (TriviaPicture & { id: string }) | null
  opensAt: string | null
  closesAt: string | null
  judged: boolean
  voided: boolean
  answered: number
  rightCount: number
  /** Wrong typed answers, grouped as the checker reads them; `fast` answered within 0.6 s of the question appearing. */
  wrong: { normalised: string; sample: string; count: number; fast: number }[]
}

export type TriviaHostView = {
  id: string
  title: string
  status: TriviaStatus
  startsAt: string
  secondsPerQuestion: number
  autoAdvance: boolean
  community: { slug: string; name: string } | null
  /** The picture on The Arbiter's post about the round; `id` is the uploaded image's, which the form sends back. Older APIs leave it out. */
  poster?: (TriviaPicture & { id: string }) | null
  threadPostId: string | null
  version: number
  serverTime: string
  endedAt: string | null
  publishesAt: string | null
  /** Where the member opening it may post a round: the edit form's choices. */
  hostsIn: TriviaHostsIn
  /** Who wrote the round; `you` is false for a moderator who runs someone else's. Older APIs leave it out. */
  host?: { handle: string; you: boolean }
  questions: TriviaHostQuestion[]
}

/** The Trivia page; null when Games or Trivia is off for the member. */
export const getTriviaList = () => getOrNull<TriviaList>('/v1/games/trivia')
/** A round as the viewer may see it; null when it is not there or they may not. */
export const getTriviaRound = (id: string) => getOrNull<TriviaRound>(`/v1/games/trivia/rounds/${encodeURIComponent(id)}`)
/** Everything about a round for its host; null if it is not theirs (the API answers 403 or 404). */
export const getTriviaHost = (id: string) => getOrNull<TriviaHostView>(`/v1/games/trivia/rounds/${encodeURIComponent(id)}/host`).catch(() => null)

// --- Seasons, Game Score, leaderboards, competitions (docs/adr/0028, phase 5) ----

export type GameBoardKind = 'score' | 'chess' | 'keno' | 'trivia'
export type GameBoardFilter = 'everyone' | 'following' | 'community'
export type GameBoardRow = { rank: number; handle: string; displayName: string | null; avatar: string | null; value: number; you: boolean }
export type GameBoard = {
  board: GameBoardKind
  unit: 'xp' | 'points'
  /** "2026-11" for a season, or "all". */
  period: string
  filter: GameBoardFilter
  community: string | null
  rows: GameBoardRow[]
  you: GameBoardRow | null
}

export const getGameBoard = (q: { board: GameBoardKind; period?: string; filter?: GameBoardFilter; community?: string; limit?: number }) => {
  const params = new URLSearchParams({ board: q.board, filter: q.filter ?? 'everyone', limit: String(q.limit ?? 50) })
  if (q.period) params.set('period', q.period)
  if (q.community) params.set('community', q.community)
  return getOrNull<GameBoard>(`/v1/games/leaderboard?${params}`)
}
export const getGameSeasons = () => getOrNull<{ current: string; seasons: string[] }>('/v1/games/seasons')

/** Every scoring rule, as the API scores: the explainer shows these numbers. */
export type GameScoring = {
  xp: {
    chess: { finished: number; win: number; draw: number }
    keno: { round: number; pointsPerXp: number; pointsXpMax: number }
    trivia: { played: number; right: number; first: number; extraMax: number }
    competition: { entered: number; places: number[]; topTen: number }
  }
  keno: { tableVersion: string; payouts: Record<string, Record<string, number>> }
  /** Points in a Trivia round: a right answer, and more for the first three right answers. */
  trivia: { right: number; order: number[] }
  formats: Record<string, Record<string, string>>
  season: string
}
export const getGameScoring = () => getOrNull<GameScoring>('/v1/games/scoring')

export type CompetitionStatus = 'draft' | 'open' | 'live' | 'finished' | 'cancelled'
export type CompetitionEligibility = 'open' | 'community' | 'invite'
export type CompetitionCard = {
  id: string
  name: string
  game: string
  format: string
  status: CompetitionStatus
  eligibility: CompetitionEligibility
  entryOpensAt: string
  entryClosesAt: string
  startsAt: string
  endsAt: string
  entrants: number
  resultPostId: string | null
}
export type CompetitionStanding = {
  place: number | null
  handle: string
  displayName: string | null
  avatar: string | null
  score: number | null
  you: boolean
  /** In a Lichess tournament: their rank among everyone there, and their Lichess name. */
  lichess: { rank: number | null; username: string | null } | null
}
/** A chess competition's Lichess tournament (docs/adr/0028, phase 6). */
export type CompetitionTournament = {
  kind: 'arena' | 'swiss'
  url: string
  teamUrl: string
  teamName: string | null
  clock: { limit: number; increment: number }
  minutes: number | null
  rounds: number | null
  rated: boolean
  players: number | null
  standingsAt: string | null
  unfinished: boolean
}
export type Competition = CompetitionCard & {
  formatText: string
  community: { slug: string; name: string } | null
  you: { entered: boolean; canEnter: boolean; canWithdraw: boolean; reason: string | null; moderator: boolean; canCancel: boolean }
  standings: CompetitionStanding[]
  yourStanding: CompetitionStanding | null
  invite: string[]
  chess: CompetitionTournament | null
}

/** A community's Lichess team and what the viewer may do with it (docs/adr/0028, phase 6). */
export type ChessTeam = {
  community: { slug: string; name: string }
  team: { id: string; name: string; nbMembers: number; url: string } | null
  you: {
    communityModerator: boolean
    siteModerator: boolean
    lichess: string | null
    canCreate: boolean
    needsTournamentScope: boolean
    canLink: boolean
    canUnlink: boolean
  }
  controls: { id: string; speed: string; limit: number; increment: number; arenaMinutes: number[] }[]
  swissRounds: { min: number; max: number }
  tournaments: { current: CompetitionCard[]; recent: CompetitionCard[] }
}
export const getChessTeam = (slug: string) => getOrNull<ChessTeam>(`/v1/games/chess/teams/${encodeURIComponent(slug)}`)

export const getCompetitions = () => getOrNull<{ current: CompetitionCard[]; recent: CompetitionCard[]; drafts: CompetitionCard[] }>('/v1/games/competitions')
export const getCompetition = (id: string) => getOrNull<Competition>(`/v1/games/competitions/${encodeURIComponent(id)}`)

/** A Gist the viewer may see; null for every refusal, which the API makes the same 404. */
export const getGist = (id: string) => getOrNull<GistView>(`/v1/gists/${encodeURIComponent(id)}`)

const gistRepliesPath = (gistId: string, rest: string, cursor: string | undefined, order: ReplyOrder) => {
  const query = new URLSearchParams({ order })
  if (cursor) query.set('cursor', cursor)
  return `/v1/gists/${encodeURIComponent(gistId)}/replies${rest}?${query}`
}

/** The Gist's comment section; null for every refusal, which the API makes the same 404. */
export const getGistReplies = (gistId: string, cursor?: string, order: ReplyOrder = 'newest') =>
  getOrNull<GistReplies>(gistRepliesPath(gistId, '', cursor, order))

/** The replies under one reply in a Gist. */
export const getGistReplyBranch = (gistId: string, postId: string, cursor: string | undefined, order: ReplyOrder) =>
  getOrNull<ReplyPage & { viewerIsHost: boolean }>(gistRepliesPath(gistId, `/${encodeURIComponent(postId)}/replies`, cursor, order))

export const getGistReply = (gistId: string, postId: string) =>
  getOrNull<Post>(`/v1/gists/${encodeURIComponent(gistId)}/replies/${encodeURIComponent(postId)}`)

/**
 * The youngest age that may join now, from the API, which alone knows whether
 * under-18 accounts are open (ADR 0020 section 5): 18 during the 18+ beta, 13
 * after. If the API cannot be asked, 18, the stricter of the two. And whether
 * /join asks for a date of birth instead of the "I am 18 or older" box (off since
 * 8 November 2026; if the API cannot be asked, the box), and whether it asks for
 * an invite code (the API's inviteOnly flag; if the API cannot be asked, it does).
 */
export async function getSignupAge(): Promise<{ joinAge: number; asksBirthDate: boolean; needsInvite: boolean }> {
  const res = await api('/v1/signup/age').catch(() => null)
  if (!res?.ok) return { joinAge: 18, asksBirthDate: false, needsInvite: true }
  const { joinAge, asksBirthDate, needsInvite } = (await res.json()) as { joinAge: number; asksBirthDate?: boolean; needsInvite?: boolean }
  return { joinAge, asksBirthDate: asksBirthDate === true, needsInvite: needsInvite !== false }
}

/**
 * A member's profile; or, for a handle its owner gave up recently, the handle they
 * use now (the API answers 404 with `movedTo`).
 */
export async function findProfile(handle: string): Promise<Profile | { movedTo: string } | null> {
  const path = `/v1/members/${encodeURIComponent(handle)}`
  const res = await api(path)
  if (res.status === 404) {
    const body: { movedTo?: unknown } | null = await res.json().catch(() => null)
    return typeof body?.movedTo === 'string' ? { movedTo: body.movedTo } : null
  }
  if (!res.ok) throw new Error(`API ${path} responded ${res.status}`)
  return res.json()
}

export const getProfile = async (handle: string): Promise<Profile | null> => {
  const found = await findProfile(handle)
  return found && 'movedTo' in found ? null : found
}

/**
 * The post, its context, and its first page of replies in `order` (the API's
 * default is newest first). On a story's first post `updates` are its first few,
 * oldest first, the rest folded after them (docs/adr/0024).
 */
export const getThread = (id: string, order: ReplyOrder = 'newest') =>
  getOrNull<Thread>(`/v1/posts/${encodeURIComponent(id)}?updates=first${order === 'oldest' ? '&order=oldest' : ''}`)

/** Hydrate one confirmed post without fetching its ancestors or replies. */
export const getPost = (id: string) => getOrNull<Post>(`/v1/posts/${encodeURIComponent(id)}/post`)

/** What a post said at one time (docs/adr/0059). Its @handles are plain text. */
export type PostVersion = { text: string; links: PostLink[]; hashtags: PostHashtag[]; publishedAt: string }

/** What a post says now and what it said before, newest first; null for a post the visitor cannot see. */
export const getPostVersions = async (id: string): Promise<PostVersion[] | null> =>
  (await getOrNull<{ versions: PostVersion[] }>(`/v1/posts/${encodeURIComponent(id)}/versions`))?.versions ?? null

export type PollVoterPage = {
  voters: {
    member: { id: string; handle: string; displayName: string | null; avatar: string | null }
    optionIds: string[]
    createdAt: string
  }[]
  cursor: string | null
}

export const getPollVoters = (id: string, cursor?: string) => getOrNull<PollVoterPage>(
  `/v1/posts/${encodeURIComponent(id)}/poll/votes${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`,
)

/** A page of a story's updates, oldest first. */
export const getStoryUpdates = (id: string, cursor?: string) =>
  getOrNull<{ posts: Post[]; cursor: string | null }>(
    `/v1/posts/${encodeURIComponent(id)}/updates?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
  )

/** A branch is always an explicit, bounded page; it never fetches descendants. */
export async function getReplies(id: string, cursor?: string, order: ReplyOrder = 'newest'): Promise<ReplyPage | null> {
  const query = new URLSearchParams({ order })
  if (cursor) query.set('cursor', cursor)
  return getOrNull<ReplyPage>(`/v1/posts/${encodeURIComponent(id)}/replies?${query}`)
}

export const getCommunities = cache(async (): Promise<Community[]> => {
  const res = await api('/v1/communities')
  if (!res.ok) throw new Error(`API /v1/communities responded ${res.status}`)
  return res.json()
})

export const getCommunity = (slug: string) =>
  getOrNull<CommunityDetail>(`/v1/communities/${encodeURIComponent(slug)}`)

export const getCommunityPosts = (slug: string, cursor?: string) =>
  getPage(`/v1/communities/${encodeURIComponent(slug)}/posts`, cursor)

export const getBookmarks = (cursor?: string) => getPage('/v1/bookmarks', cursor)

/** Posts and replies with a hashtag, written without its #. Null when that is not a hashtag. */
export async function getHashtagPosts(tag: string, cursor?: string): Promise<Feed | null> {
  const path = `/v1/hashtags/${encodeURIComponent(tag)}/posts`
  const res = await api(cursor ? `${path}?cursor=${encodeURIComponent(cursor)}` : path)
  if (res.status === 404) return null
  // A mangled cursor in the URL should fall back to the first page, as in getPage.
  if (res.status === 400 && cursor) return getHashtagPosts(tag)
  if (!res.ok) throw new Error(`API ${path} responded ${res.status}`)
  return res.json()
}

/** A hashtag many members are using this week. */
export type TrendingTopic = {
  /** The key every spelling shares (lower case). */
  tag: string
  /** How most of its uses spell it, without the #: link to its page with this. */
  label: string
  /** Different members who used it in the window. */
  members: number
  /** Posts and replies it was used in, in the window. */
  posts: number
}

/** The rules topics trend by, as the API applies them. */
export type TopicRules = { windowDays: number; minMembers: number; refreshSeconds: number }

export type TrendingTopics = { topics: TrendingTopic[]; rules: TopicRules }

/**
 * Null when trending topics are switched off for the viewer (the API answers 404).
 * The side rail and a page's links to /topics both ask; `cache` makes that one call.
 */
export const getTrendingTopics = cache(async (): Promise<TrendingTopics | null> => {
  const res = await api('/v1/topics/trending')
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`API /v1/topics/trending responded ${res.status}`)
  return res.json()
})

export async function getTrending(): Promise<Post[]> {
  const res = await api('/v1/trending')
  if (!res.ok) throw new Error(`API /v1/trending responded ${res.status}`)
  return res.json()
}

/** Someone the welcome flow suggests following, and why. */
export type Suggestion = {
  handle: string
  displayName: string | null
  avatar: string | null
  bio: string
  reason:
    | { kind: 'moderator' | 'community'; community: { slug: string; name: string } }
    | { kind: 'recent'; community: null }
}

/** People for a newcomer to follow, drawn from the communities they chose. */
export async function getOnboardingSuggestions(communities: string[]): Promise<Suggestion[]> {
  const path = `/v1/me/onboarding/suggestions?communities=${encodeURIComponent(communities.join(','))}`
  const res = await api(path)
  if (!res.ok) throw new Error(`API /v1/me/onboarding/suggestions responded ${res.status}`)
  return res.json()
}

export type SearchResults = {
  members: { handle: string; displayName: string | null; avatar: string | null; founder: boolean }[]
  communities: Community[]
  posts: Post[]
}

/** A member offered while typing an @mention; `following` ones come first. */
export type MentionSuggestion = SearchResults['members'][number] & { following: boolean }

/** A page of suggestions; `cursor` asks for the next, null at the end. */
export type MentionPage = { members: MentionSuggestion[]; cursor: string | null }

/** Null when the query is too short or too long to search for. */
export async function search(q: string): Promise<SearchResults | null> {
  const res = await api(`/v1/search?q=${encodeURIComponent(q)}`)
  if (res.status === 400) return null
  if (!res.ok) throw new Error(`API /v1/search responded ${res.status}`)
  return res.json()
}

export type QueueItem = {
  id: string
  reason: string
  details: string
  createdAt: string
  /** Null when the upload scanner filed it. */
  reporterHandle: string | null
  /** Sent with Report a safety concern (Settings): about no one post, account, Gist or photo. Site moderators only. */
  concern: boolean
  reportCount: number
  /** `markable`: its author counts as an adult; a minor's post that needs a mark is removed instead. */
  /** `textWhenReported`: what it said then, when its author has edited it since (docs/adr/0059). */
  post: { id: string; text: string; textWhenReported?: string | null; images: PostImage[]; hasVideo: boolean; gif: GifTag | null; authorHandle: string; communityName: string | null; markable: boolean; moderatorLabel?: ModeratorLabel | null } | null
  member: { handle: string; active: boolean; displayName: string | null; bio: string; avatar: string | null } | null
  /** A reported community photo; `photo` is null if the community no longer has one. */
  communityPhoto: { slug: string; name: string; photo: string | null } | null
  /** A reported school on Find your set (docs/adr/0052), and whether its details are locked. Site moderators only. */
  school: { slug: string; name: string; locked: boolean } | null
  /** A report about a Gist: what it is, and who was in it when it was reported. */
  gist: {
    id: string
    title: string
    status: 'scheduled' | 'live' | 'ended'
    hostHandle: string
    communityName: string | null
    startedAt: string | null
    participants: { handle: string; role: string }[]
  } | null
}

export type LogEntry = {
  id: string
  action: string
  note: string
  createdAt: string
  actorHandle: string
  postId: string | null
  memberHandle: string | null
  communityName: string | null
  /** The community's address, /c/<slug>, for linking one just made. */
  communitySlug: string | null
  /** Ending a Gist: its title. */
  gistTitle: string | null
  /** Locking a school, unlocking it, undoing a change to it, or closing a report about it (docs/adr/0052). */
  schoolName: string | null
  schoolSlug: string | null
}

export type FlagOverrideView = { enabled: boolean | null; handles: string[] }
export type FlagsAdmin = {
  env: 'development' | 'staging' | 'production'
  flags: { key: string; description: string; owner: string; default: boolean; override: FlagOverrideView | null; updatedBy: string | null; updatedAt: string | null }[]
  /** `actorHandle` is null for a change made by erasing an account, not by an admin. */
  changes: { flagKey: string; actorHandle: string | null; before: FlagOverrideView; after: FlagOverrideView; createdAt: string }[]
}

/** Feature flags and their latest changes; null unless the viewer is a site moderator. */
export async function getFlags(): Promise<FlagsAdmin | null> {
  const res = await api('/v1/admin/flags')
  return res.ok ? res.json() : null
}

export type ModeratorRoster = { slug: string; name: string; moderators: { handle: string; displayName: string | null }[] }[]

/**
 * Null when the viewer is not a moderator. `roster` (who moderates which
 * community) is only there for site moderators, who are the ones who can assign.
 */
/** A post that carries a moderator's label now (ADR 0049), for site moderators to find and take off. */
export type LabelledPost = {
  postId: string
  text: string
  label: ModeratorLabel
  authorHandle: string
  communityName: string | null
  /** Deleted or taken down since. */
  gone: boolean
  labelledAt: string | null
  labelledBy: string | null
}

export async function getModeration(): Promise<{ queue: QueueItem[]; log: LogEntry[]; roster: ModeratorRoster | null } | null> {
  const [queue, log, roster] = await Promise.all([
    api('/v1/moderation/reports'),
    api('/v1/moderation/log'),
    api('/v1/moderation/moderators'),
  ])
  if (!queue.ok || !log.ok) return null
  return { queue: await queue.json(), log: await log.json(), roster: roster.ok ? await roster.json() : null }
}

/** The posts that carry a moderator's label now (ADR 0049): site moderators only, null for everyone else. */
export async function getLabelledPosts(): Promise<LabelledPost[] | null> {
  const res = await api('/v1/moderation/labelled')
  return res.ok ? ((await res.json()) as { posts: LabelledPost[] }).posts : null
}

export type NotificationKind =
  | 'reply'
  | 'like'
  | 'repost'
  | 'quote'
  | 'mention'
  | 'follow'
  | 'post_removed'
  | 'post_restored'
  | 'post_labelled'
  | 'post_unverified'
  | 'report_resolved'
  | 'account_reinstated'
  | 'avatar_removed'
  | 'profile_cleared'
  | 'moderator_granted'
  | 'moderator_revoked'
  | 'idea_status'
  | 'story_update'
  | 'chess_challenge'
  | 'chess_game_started'
  | 'community_announcement'
  /** How the morning's draft of Keke's news went (ADR 0030), to site moderators; `detail` is its status. */
  | 'keke_news'
  /** Someone whose bell you turned on posted (ADR 0047); `post` is the new post. */
  | 'new_post'
  /** A scheduled Gist you asked to be reminded of (ADR 0017); `detail` is started, moved, cancelled or missed, `gist` the Gist. */
  | 'gist_reminder'

export type Notification = {
  id: string
  kind: NotificationKind
  createdAt: string
  read: boolean
  /** Null for moderation decisions. */
  actor: { handle: string; displayName: string | null; avatar: string | null; founder: boolean } | null
  /** The post it is about; `circle` when it was written in a circle (docs/adr/0053). */
  post: { id: string; excerpt: string; gistId: string | null; circle?: PostCircle | null } | null
  subjectHandle: string | null
  /** moderator_granted, moderator_revoked, community_announcement: which community. */
  community: { slug: string; name: string } | null
  /** report_resolved: 'actioned' or 'dismissed' ('gist_actioned', 'gist_dismissed' for a Gist; 'concern_actioned', 'concern_dismissed' for Report a safety concern). post_removed: the report reason. idea_status: the new status. */
  detail: string | null
  /** idea_status: an idea or a problem, and whether the reader sent it (or only voted for it). */
  idea?: { kind: IdeaKind; yours: boolean } | null
  /** chess_challenge: the challenge, and how it reads ("a rated Rapid game (10+5)"). */
  challenge?: { id: string; phrase: string } | null
  /** chess_game_started: the game. */
  game?: { id: string } | null
  /** gist_reminder: the Gist, as it is now. */
  gist?: { id: string; title: string; status: 'scheduled' | 'live' | 'ended'; scheduledFor: string | null } | null
  /** follow: the school you and the follower shared when they followed you, while it is still one of yours (Find your set, docs/adr/0051). */
  school?: { slug: string; name: string; tie: 'set' | 'years' | 'school'; year: number | null } | null
}

/** Null when the visitor is not a signed-in member. */
export async function getNotifications(cursor?: string): Promise<{ notifications: Notification[]; cursor: string | null } | null> {
  const path = '/v1/notifications'
  const res = await api(cursor ? `${path}?cursor=${encodeURIComponent(cursor)}` : path)
  if (res.status === 401 || res.status === 403) return null
  // A mangled cursor in the URL falls back to the first page.
  if (res.status === 400 && cursor) return getNotifications()
  if (!res.ok) throw new Error(`API ${path} responded ${res.status}`)
  return res.json()
}

/** Which kinds of activity notify the signed-in member. Null when they could not be loaded. */
export async function getNotificationPreferences(): Promise<NotificationPreferences | null> {
  const res = await api('/v1/notifications/preferences').catch(() => null)
  if (!res?.ok) return null
  return res.json()
}

/** The key browsers subscribe to push notifications with, or null when this server does not push. */
export async function getPushKey(): Promise<string | null> {
  const res = await api('/v1/push/key').catch(() => null)
  if (!res?.ok) return null
  return ((await res.json()) as { publicKey: string | null }).publicKey
}

/** Whether the signed-in member's account is waiting to be deleted; if not, how long it would wait. */
export type AccountDeletion = { state: 'none'; graceDays: number } | { state: 'scheduled'; scheduledFor: string }

/**
 * Null if it could not be found out. Suspended members and members waiting for
 * deletion may ask. Once per request, like getViewer: the deletion page asks twice.
 */
export const getAccountDeletion = cache(async (): Promise<AccountDeletion | null> => {
  const res = await api('/v1/me/deletion', { cache: 'no-store' }).catch(() => null)
  if (!res?.ok) return null
  return (await res.json()) as AccountDeletion
})

export type Appeal = { status: 'open' | 'actioned' | 'dismissed'; createdAt: string; resolvedAt: string | null }

/** A suspended member's most recent appeal, if any. */
export async function getLatestAppeal(): Promise<Appeal | null> {
  const res = await api('/v1/appeals/latest')
  if (!res.ok) return null
  return ((await res.json()) as { appeal: Appeal | null }).appeal
}

/** The signed-in member's own identity and voting-membership status (Settings). */
export type GovernanceStatus = {
  /** The member's own age band and how it is known. Never shown to anyone else. */
  age: {
    band: 'unknown' | 'under_18' | '18_plus'
    assurance: 'none' | 'declared' | 'reviewed' | 'verified'
    /** The date of birth on record (YYYY-MM-DD), or null until they give it. */
    birthDate: string | null
  }
  verification: {
    status: 'none' | 'pending' | 'verified' | 'rejected' | 'expired' | 'revoked'
    open: boolean
    verifiedAt: string | null
    expiresAt: string | null
  }
  badge: { shown: boolean }
  membership: {
    status: 'none' | 'pending' | 'active' | 'suspended' | 'resigned'
    registrationOpen: boolean
    eligible: boolean
    unmet: string[]
  }
}

export async function getGovernanceStatus(): Promise<GovernanceStatus | null> {
  const res = await api('/v1/me/governance')
  if (!res.ok) return null
  return res.json()
}
