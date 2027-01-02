import {
  bookmarks,
  communities,
  type Db,
  follows,
  gists,
  likes,
  media,
  members,
  pollOptions,
  pollVotes,
  postMentions,
  postPolls,
  type POST_ADULT_LABELS,
  postHashtags,
  posts,
  REPLY_AUDIENCES,
  reposts,
  storyFollows,
} from '@heynaija/db'
import { HttpException, Inject, Injectable, Logger, type OnModuleDestroy, Optional } from '@nestjs/common'
import { and, asc, desc, eq, inArray, isNotNull, isNull, lt, or, type SQL, sql } from 'drizzle-orm'
import { z } from 'zod'
import { checkTextLinks, findLinks, type FoundLink, LINK_MAX_LENGTH, previewUrlOf, TEXT_LINKS_MAX, type TextLink, TextLinksError } from '../links/link-text.js'
import { type LinkPreview, type LinkPreviewRow, linkPreviewOf, toLinkPreview } from '../links/links.service.js'
import { ALT_MAX, avatarPath, MEDIA_JOBS, type PlacementJobs, POST_IMAGES_MAX } from '../media/media.service.js'
import { type GifInput, gifInput } from '../gifs/gif-providers.js'
import { localMediaUrls, MEDIA_URLS, type MediaUrls } from '../media/media-urls.js'
import { type VideoConfig, DEFAULT_VIDEO_CONFIG } from '../video/video-config.js'
import { assertVideoEligible } from '../video/video-eligibility.js'
import { VIDEO_CONFIG } from '../video/video.service.js'
import { type PostVideo, toPostVideo, type VideoRow, videoOf } from '../video/video-view.js'
import { isAutomated, isFounder } from '../members/badges.js'
import { type ModeratorLabel, moderatorLabel } from '../moderation/moderator-labels.js'
import { decodeCursor, decodeExactCursor, encodeCursor, encodeExactCursor, InvalidCursorError } from '../cursor.js'
import { adultContentAllowed, communityOpenTo, LabelNotAllowedError, seesAdultContent } from '../governance/adult-content.js'
import { isMinor, reachesViewer, ReplyAudienceNotAllowedError, strangerToMinor } from '../governance/minors.js'
import { circleAsNow, circleOpenTo, followedCircles, inCircle, type PostCircle, postCircleOf, postedIn } from '../circles/circle-access.js'
import { CircleRefusedError, NOT_IN_CIRCLE } from '../circles/circle-errors.js'
import { RateLimiter } from '../rate-limit.js'
import { mayAnnounce, nextAnnouncementAt } from '../communities/announcements.js'
import { excerpt, notify, notifyCommunity } from '../notifications/notifications.service.js'
import { graphemes } from '../text.js'
import { Refreshing } from '../refreshing.js'
import { AUTOMATED_IDS, BOT_ONLY } from '../members/automated.js'
import { KEKE_ID, NAIJA_TODAY_SLUG } from '../keke/keke-ids.js'
import { KEKE_JOBS, type KekeJobs } from '../keke/keke-jobs.js'
import { hiddenFromPlayer } from '../games/chess/hidden-replies.js'
import { memberOpensGist } from '../gists/gist-open.js'
import { ALONE, SHARED_WORK, type SharedWork } from '../shared-work.js'
import { DB } from '../tokens.js'
import {
  DISCOVER_RULES,
  type DiscoverPosition,
  type DiscoverRules,
  decodeDiscoverCursor,
  encodeDiscoverCursor,
  keptMoment,
  minuteOf,
} from './discover.js'
import {
  type Act,
  packSharedRows,
  type Ranked,
  type Reader,
  rank,
  SHARED_ROWS_KEPT_MS,
  type SharedRanking,
  SharedRankings,
  type SharedRow,
  sharedRanking,
  sharedRowsKey,
  unpackSharedRows,
} from './discover-ranking.js'
import { findHashtags, hashtagsOf, type PostHashtag, recordHashtags } from './hashtags.js'
import { findMentions, MENTIONS_NOTIFIED_MAX, mentionsOf, type PostMention, recordMentions } from './mentions.js'
import { toViewerEdit, type ViewerEdit, viewerEditOf, type ViewerEditRow } from './post-edits.js'
import { decodeReplyCursor, encodeReplyCursor, type ReplyOrder } from './reply-cursor.js'

// Lists show only the start of a post past 400 characters (apps/web/lib/post-length.ts).
export const POST_MAX_GRAPHEMES = 1000
export const POLL_OPTION_MAX_GRAPHEMES = 80
export const POLL_OPTIONS_MAX = 10
export const POLL_EXPIRIES = ['1_day', '3_days', '7_days', '30_days', 'never'] as const
export type ReplyAudience = (typeof REPLY_AUDIENCES)[number]

// Counted in graphemes so an emoji or an accented letter is one character, as
// the person typing sees it. May be empty: a post can be just images.
export const postTextOrEmpty = z
  .string()
  .trim()
  .refine((t) => t.length <= POST_MAX_GRAPHEMES * 16 && graphemes(t) <= POST_MAX_GRAPHEMES, {
    message: `post is longer than ${POST_MAX_GRAPHEMES} characters`,
  })

export const postText = postTextOrEmpty.pipe(z.string().min(1, 'post is empty'))

/** Images to attach to a new post: the member's own ready uploads, in order. */
export const postImagesInput = z
  .array(z.object({ id: z.uuid(), alt: z.string().trim().max(ALT_MAX).default('') }))
  .max(POST_IMAGES_MAX, `a post can have at most ${POST_IMAGES_MAX} images`)
  .refine((images) => new Set(images.map((i) => i.id)).size === images.length, 'the same image twice')
  .default([])

export type PostImageInput = z.infer<typeof postImagesInput>[number]

/** One video to attach to a new post: the member's own ready upload, with an optional description (ADR 0019). */
export const postVideoInput = z.object({ id: z.uuid(), description: z.string().trim().max(ALT_MAX).default('') })
export type PostVideoInput = z.infer<typeof postVideoInput>

const pollOption = z.string().trim().min(1, 'poll options cannot be empty').refine(
  (option) => option.length <= POLL_OPTION_MAX_GRAPHEMES * 16 && graphemes(option) <= POLL_OPTION_MAX_GRAPHEMES,
  `poll options can have at most ${POLL_OPTION_MAX_GRAPHEMES} characters`,
)

export const pollInput = z
  .object({
    multiple: z.boolean().default(false),
    options: z.array(pollOption).min(2, 'a poll needs at least two options').max(POLL_OPTIONS_MAX),
    expiresIn: z.enum(POLL_EXPIRIES).default('7_days'),
  })
  .refine((poll) => new Set(poll.options.map((option) => option.toLocaleLowerCase())).size === poll.options.length, {
    message: 'poll options must be different',
    path: ['options'],
  })

export type PollInput = z.infer<typeof pollInput>

/** Links behind words (the Link button), as a post or a Gist reply sends them; checked against the text by `checkTextLinks`. */
export const textLinksInput = z
  .array(z.object({ start: z.number().int(), length: z.number().int(), url: z.string().max(LINK_MAX_LENGTH) }))
  .max(TEXT_LINKS_MAX)
  .default([])

/** A new post or reply as the API receives it: text, images, or both. */
export const newPost = (slug: z.ZodType<string>) =>
  z
    .object({
      text: postTextOrEmpty.default(''),
      replyTo: z.uuid().optional(),
      /** A quote post: the post it quotes. */
      quote: z.uuid().optional(),
      community: slug.optional(),
      images: postImagesInput,
      video: postVideoInput.optional(),
      gif: gifInput.optional(),
      poll: pollInput.optional(),
      /** Left out: everyone, or for an update the story's first post's setting. */
      replyAudience: z.enum(REPLY_AUDIENCES).optional(),
      /** Marked sensitive by its author (ADR 0020). Only acted on while the adultLabels flag is on. */
      sensitive: z.boolean().default(false),
      /** An update to a story (docs/adr/0024): its first post. */
      storyOf: z.uuid().optional(),
      /** Notify every member of `community` (docs/adr/0029). Only its moderators, once a day, while the communityAnnouncements flag is on. */
      announce: z.boolean().default(false),
      /** Links behind words (the Link button): offsets into `text` as sent, which must already be trimmed. */
      textLinks: textLinksInput,
      /** A new post in one of the author's circles (docs/adr/0053): its ID. Replies and updates stay in their own. */
      circle: z.uuid().optional(),
    })
    .refine((p) => p.text.length > 0 || p.images.length > 0 || p.video || p.gif, { message: 'post is empty', path: ['text'] })
    .refine((p) => !p.gif || (p.images.length === 0 && !p.video && !p.poll), {
      message: 'a post with a GIF cannot also have images, a video or a poll',
      path: ['gif'],
    })
    // One video, and nothing else of that kind beside it; and, to start with, not in replies (ADR 0019 section 1).
    .refine((p) => !p.video || p.images.length === 0, { message: 'a post with a video cannot also have images', path: ['video'] })
    .refine((p) => !p.video || !p.replyTo, { message: 'a video cannot be added to a reply', path: ['video'] })
    .refine((p) => !p.video || !p.poll, { message: 'a video cannot be added to a poll', path: ['video'] })
    .refine((p) => !p.poll || p.text.length > 0, { message: 'a poll needs a question', path: ['text'] })
    .refine((p) => !p.poll || !p.replyTo, { message: 'a poll cannot be added to a reply', path: ['poll'] })
    .refine((p) => !p.storyOf || !p.replyTo, { message: 'an update to a story is not a reply', path: ['storyOf'] })
    .refine((p) => !p.announce || (!!p.community && !p.replyTo && !p.storyOf), { message: 'only a new post in a community can notify its members', path: ['announce'] })
    .refine((p) => !p.circle || (!p.community && !p.quote), { message: 'a post in a circle cannot be in a community or quote a post', path: ['circle'] })

/** An address in a post: written out, or behind words (`words`: the reader sees the words, then the site). */
export type PostLink = FoundLink & { words?: true }

/** Every link in a post, in order: the addresses written out, and those behind words. */
export const linksOf = (text: string, textLinks: readonly TextLink[] | null): PostLink[] =>
  [...findLinks(text), ...(textLinks ?? []).map((link) => ({ ...link, words: true as const }))].sort((a, b) => a.start - b.start)

/**
 * A post's links behind words, checked against its text (TextLinksError), and the
 * address that gets a preview card: the first one in it.
 */
export function linkedText(text: string, asked: TextLink[]): { textLinks: TextLink[]; linkUrl: string | null } {
  const textLinks = checkTextLinks(text, asked)
  // A mention or a hashtag is a link of its own, drawn and told as one, so it cannot also be the words of a link.
  const tagged = [...findMentions(text), ...findHashtags(text)]
  if (textLinks.some((link) => tagged.some((tag) => tag.start < link.start + link.length && link.start < tag.start + tag.length))) {
    throw new TextLinksError('the words of a link cannot include a mention or a hashtag')
  }
  return { textLinks, linkUrl: previewUrlOf(text, textLinks) }
}

/** A post's GIF: the provider's name, its id for the GIF, and the author's description. */
export type PostGif = { provider: string; id: string; alt: string }

export type PostImage = {
  /** Path without the size suffix (see `postImagePath`), signed while the post is marked sensitive (ADR 0025). */
  src: string
  alt: string
  width: number
  height: number
  /** A GIF: the sizes are animated, and `still.webp` beside them is its first frame. */
  animated: boolean
}

export type PollView = {
  multiple: boolean
  expiresAt: Date | null
  closed: boolean
  totalVotes: number
  viewerVoted: boolean
  options: { id: string; text: string; position: number; voteCount: number; viewerVoted: boolean }[]
}

export type PollVoterPage = {
  voters: {
    member: { id: string; handle: string; displayName: string | null; avatar: string | null }
    optionIds: string[]
    createdAt: Date
  }[]
  cursor: string | null
}

export type ImageRow = { id: string; alt: string; width: number; height: number; animated: boolean; servedPrivately: boolean }

/** The post a quote post quotes, as the reader sees it inside the quote. */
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
      /** Its GIF from a provider, if any: the card shows its first frame. */
      gif: PostGif | null
      /** It has a ready video: the card says so rather than play it. */
      hasVideo: boolean
      /** Its images, GIF and video wait behind a cover (see `PostView.coverMedia`). */
      coverMedia: boolean
      /** A moderator's label (see `PostView.moderatorLabel`): the quote card shows its title. */
      moderatorLabel: ModeratorLabel | null
      createdAt: Date
      /** When its author last changed its words (docs/adr/0059), or null. */
      editedAt: Date | null
      replyParentId: string | null
    }
  // Deleted, taken down, by an inactive member, by someone the reader blocked,
  // was blocked by or muted, or marked sensitive and the reader is not an adult.
  // One placeholder for all, so it gives nothing away.
  | { unavailable: true }

/** A story (docs/adr/0024) as each of its posts carries it. */
export type PostStory = {
  /** The story's first post. */
  id: string
  /** 0 on the first post. On an update, its place among the story's live updates, from 1. */
  number: number
  /** How many live updates the story has. */
  updates: number
  /** How many active members follow it. Who they are is not shown. */
  followers: number
  /** Always false for anonymous viewers. */
  following: boolean
  /** On an update, the first post as a quoted post is shown: a placeholder when gone or hidden. Null on the first post. */
  start: QuotedPost | null
}

/** The post a reply answers: a preview, or one placeholder for every reason the viewer cannot read it. */
export type ReplyContext =
  | { unavailable?: false; id: string; authorHandle: string; authorName: string | null; authorAvatar: string | null; excerpt: string }
  | { unavailable: true }

/** How much of the parent a reply's preview quotes. */
const REPLY_CONTEXT_EXCERPT = 80

/** Keke's day's post in Naija Today (docs/adr/0030), not its replies under it. */
const isDailyNews = (authorId: string, communitySlug: string | null, replyParentId: string | null) =>
  authorId === KEKE_ID && communitySlug === NAIJA_TODAY_SLUG && replyParentId === null

export type PostView = {
  unavailable?: false
  /** Thread-only structural expansion hint; direct counts exclude deleted children. */
  hasReplies?: boolean
  id: string
  authorId: string
  authorHandle: string
  /** The author's chosen name, if they have set one. */
  authorName: string | null
  /** Path of the author's profile photo without the size suffix, or null. */
  authorAvatar: string | null
  /** The author has the Founder badge: one of the people who founded HeyNaija. */
  authorFounder: boolean
  /** The author is one of HeyNaija's automated accounts (The Arbiter); nobody signs in to it. */
  authorAutomated: boolean
  /** Empty when `deleted`. */
  text: string
  /** Up to four, in order. Empty when `deleted`. */
  images: PostImage[]
  /** The post's one video, once it is ready (a held, blocked or unfinished one is never shown). Null when none, and when `deleted`. */
  video: PostVideo | null
  /**
   * Marked sensitive (ADR 0020), by its author, a moderator or its community
   * (one marked sensitive as a whole); null when not. Only adults and its author
   * are ever shown a marked post, and only the author's own mark is theirs to take off.
   */
  sensitive: (typeof POST_ADULT_LABELS)[number] | null
  /**
   * Its images and video wait behind a cover until the viewer taps: it is marked
   * sensitive, it is not the viewer's own, and the viewer has not chosen in
   * Settings to see such media straight away. The text is never covered.
   */
  coverMedia: boolean
  /**
   * A moderator's label (docs/adr/0049), shown with the post to everyone who sees
   * it, with the words to draw; null when none. It hides nothing. Null when `deleted`.
   */
  moderatorLabel: ModeratorLabel | null
  /**
   * The @handles in `text` that lead to a member the viewer can see, in order,
   * each with the handle that member has now. Empty when `deleted`.
   */
  mentions: PostMention[]
  /** The #hashtags in `text`, in order, each with the topic it opens. Empty when `deleted`. */
  hashtags: PostHashtag[]
  /** The web addresses in `text`, in order, for the reader's app to link. Empty when `deleted`. */
  links: PostLink[]
  /**
   * What the first address leads to, once it has been read: shown as a card under
   * the post. Null when there is none yet, and when `deleted`.
   */
  linkPreview: LinkPreview | null
  /**
   * A GIF by its provider's name and id, with the author's description; the reader's browser
   * loads it from that provider. Null when none. A provider the reader's app does not know
   * (one added later, or one dropped) is shown as unavailable, not guessed at.
   */
  gif: PostGif | null
  createdAt: Date
  /** When its author last changed its words (docs/adr/0059), or null. What it said before is at /posts/:id/versions. */
  editedAt: Date | null
  /** On the viewer's own post, while they can still edit it: until when, and how many edits are left. Null otherwise. */
  viewerEdit: ViewerEdit | null
  replyParentId: string | null
  /** The root post's effective conversation boundary. */
  replyAudience: ReplyAudience
  /** False for signed-out readers and members outside that boundary. */
  viewerCanReply: boolean
  poll: PollView | null
  /**
   * What a reply answers, for the lists that show replies beside other posts. Null
   * for a post that answers nothing, and for thread reads, which show the parent
   * themselves.
   */
  replyTo: ReplyContext | null
  likeCount: number
  replyCount: number
  repostCount: number
  /** Always false for anonymous viewers. */
  viewerLiked: boolean
  /** Always false for anonymous viewers. */
  viewerReposted: boolean
  /** Always false for anonymous viewers. Bookmarks are private to their owner. */
  viewerBookmarked: boolean
  /** Its author keeps it at the top of their profile. */
  pinnedOnProfile: boolean
  /** Its community's moderators keep it at the top of the community. */
  pinnedInCommunity: boolean
  /**
   * The viewer may pin it to, or unpin it from, the top of its community: it is a
   * top-level post in one, and they moderate that community or the whole site.
   */
  viewerCanPinInCommunity: boolean
  /**
   * Deleted by its author or taken down by a moderator. Only ever true for
   * ancestors shown in a thread, as a placeholder.
   */
  deleted: boolean
  /** The community it was posted in, if any (and if that community is still active). */
  community: { slug: string; name: string } | null
  /**
   * The circle it was posted in (docs/adr/0053), shown with a lock: only the
   * circle's members see it. Null for every other post.
   */
  circle: PostCircle | null
  /** A quote post's quoted post. Null for other posts, and when `deleted`. */
  quote: QuotedPost | null
  /** The story it is part of (docs/adr/0024): its first post with updates, or one of them. Null for other posts. */
  story: PostStory | null
  /**
   * Lists show it whole instead of its start and Show more: Keke's daily news
   * in Naija Today (docs/adr/0030), five headlines a reader takes in at once.
   * Sent only when true.
   */
  wholeInLists?: true
  /**
   * Why it is in the viewer's Following feed or Discover. On a profile, 'repost'
   * marks the member's reposts. Null everywhere else.
   */
  reason: FeedReason | null
  /** Who reposted it, when `reason` is 'repost'. */
  repostedBy: { id: string; handle: string; displayName: string | null } | null
  /**
   * In Discover, when `reason` is 'network': the person the viewer follows who
   * last replied to, quoted or reposted it, and how many others they follow did.
   */
  via?: DiscoverVia
}

/**
 * 'own', 'network', 'following', 'community', 'active' and 'recent' are
 * Discover's, in the order they are chosen; 'own', 'following', 'community',
 * 'circle' (one of the viewer's circles, docs/adr/0053) and 'repost' are Following's.
 */
export type FeedReason = 'own' | 'following' | 'community' | 'circle' | 'repost' | 'network' | 'active' | 'recent'

export type DiscoverVia = {
  id: string
  handle: string
  displayName: string | null
  action: 'replied' | 'quoted' | 'reposted'
  others: number
}

/** The lists on a member's profile: top-level posts, replies, and posts with images. */
export const PROFILE_FILTERS = ['posts', 'replies', 'media'] as const
export type ProfileFilter = (typeof PROFILE_FILTERS)[number]

export type PostPage = { posts: PostView[]; cursor: string | null }

/** The transaction a post is written in. */
export type Transaction = Parameters<Parameters<Db['transaction']>[0]>[0]

/** A page of Discover: ranked as of `asOf`, by `rules`. */
export type DiscoverPage = PostPage & { asOf: string; rules: DiscoverRules }

/**
 * A post with open reports from `reportsToHold` different members, or one from
 * the image scanner, waits out of Discover until a moderator decides (ADR 0014).
 */
const heldForReports = (postId: SQL) => sql<boolean>`exists(
  select 1 from reports r where r.post_id = ${postId} and r.status = 'open'
  having count(distinct r.reporter_id) >= ${DISCOVER_RULES.reportsToHold}::int or bool_or(r.reporter_id is null))`

/** Whether `row` comes after `position` in Discover's order: score, highest first, then ID. */
const ranksAfter = (row: Ranked, position: DiscoverPosition) => {
  const last = Number(position.score)
  return row.score < last || (row.score === last && row.id < position.id)
}

export type UnavailableReply = {
  unavailable: true
  id: string
  replyParentId: string | null
  createdAt: Date
  hasReplies: true
  hiddenByHost?: true
}
export type ThreadReply = PostView | UnavailableReply
export type ReplyPage = { replies: ThreadReply[]; cursor: string | null }
export type GistReplyPage = ReplyPage & { viewerCanReply: boolean }
export type Thread = {
  ancestors: PostView[]
  post: PostView
  /**
   * On a story's first post, some of its updates, oldest first: all of them up to
   * STORY_UPDATES_SHOWN + 1, otherwise STORY_UPDATES_SHOWN of them (the rest are
   * folded, and paged with `storyUpdates`). Which ones is `StoryUpdatesFrom`:
   * the first few, as the page reads, or the newest few, which apps up to 1.2.0
   * still ask for. Empty for other posts.
   */
  updates: PostView[]
  replies: ThreadReply[]
  replyCursor: string | null
  ancestorsTruncated: boolean
  earlierAncestorId: string | null
}

export class ParentNotFoundError extends Error {}
export class ReplyNotAllowedError extends Error {}
export class PollNotFoundError extends Error {}
export class PollClosedError extends Error {}
export class PollAlreadyVotedError extends Error {}
export class PollOptionsError extends Error {}
export class CommunityNotFoundError extends Error {}
export { InvalidCursorError }
export class NotACommunityMemberError extends Error {}
export class ImagesNotReadyError extends Error {}
export class VideoNotReadyError extends Error {}
export class QuotedPostNotFoundError extends Error {}
export class StoryNotFoundError extends Error {}
export class NotACommunityModeratorError extends Error {}
/** `announce` on something other than a new top-level post in a community. */
export class NotAnAnnouncementError extends Error {}
/** The community's members were notified less than a day ago; `nextAt` is when they may be again. */
export class AnnouncementTooSoonError extends Error {
  constructor(readonly nextAt: Date) {
    super('this community has already notified its members today')
  }
}

const MAX_THREAD_DEPTH = 50
/** Most posts of one conversation looked through for Keke, before the few it reads are chosen. */
const MAX_CONVERSATION_SCAN = 2000

/** How much of a conversation to read: the posts just above, and its first and newest other replies. */
export type ConversationTake = { above: number; first: number; newest: number }

/** Where a post sits for the one that asked: the conversation's start, above it, quoted by one of them, or another reply. */
export type ConversationPlace = 'start' | 'above' | 'quoted' | 'reply'

/** What is around a post, oldest first, without the post itself. */
export type Conversation = {
  posts: { post: PostView; place: ConversationPlace }[]
  /** There were more readable posts than were taken. Says nothing about posts left out because they may not be read. */
  more: boolean
}
const REPLY_PAGE_SIZE = 20
const TRENDING_WINDOW_DAYS = 7
// The ranking is the same for every viewer, so it is computed at most once per
// TTL and each viewer's blocks and mutes are applied to it afterwards. Enough
// candidates are kept that a viewer who blocks or mutes a few of the authors
// still sees a full list.
export const TRENDING_TTL_MS = 60_000
// Where the trending list is kept for the other API processes. Raise its number
// when the query below changes.
const TRENDING_KEY = 'hn:trending:2'
const TRENDING_CANDIDATES = 50
// How many members a Following list has before its repost checks look members up
// in a hash rather than one by one in the index (PostsService.entries). Measured
// on 1.5M reposts: by index is quicker at 200, by hash at 1,000 and far quicker
// at 5,000.
const HASHED_MEMBERS_FROM = 500

const pollExpiresAt = (expiresIn: PollInput['expiresIn']): Date | null => {
  if (expiresIn === 'never') return null
  const days = Number(expiresIn.split('_')[0])
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000)
}

export const topLevel = sql`${posts.replyParentId} is null and ${posts.gistId} is null`
// The top-level posts lists show: a story once, as its newest update (docs/adr/0024).
const inFeeds = sql`${topLevel} and not ${posts.superseded}`

// Neither deleted by the author, taken down by a moderator, nor hidden by a Gist's host.
const live = and(isNull(posts.deletedAt), isNull(posts.removedAt), isNull(posts.hiddenByHostAt))
const shown = sql`${posts.deletedAt} is null and ${posts.removedAt} is null and ${posts.hiddenByHostAt} is null`

/**
 * Shared eligibility for ordinary posts, reply nodes, branch parents, quoted posts
 * and reposters. `unmuted` is a member shown even if the viewer muted them: the
 * one whose profile they opened.
 */
export const visibleAuthor = (viewerId: string | null, authorId: SQL, active: SQL, unmuted?: string) =>
  and(
    active,
    viewerId ? sql`not ${blockedEitherWay(viewerId, authorId)}` : undefined,
    viewerId
      ? sql`(not exists(select 1 from mutes mu where mu.muter_id = ${viewerId} and mu.muted_id = ${authorId})${unmuted ? sql` or ${authorId} = ${unmuted}` : sql``})`
      : undefined,
  )

/**
 * Whether the post itself may reach `viewerId`, on top of `visibleAuthor`: one
 * marked sensitive only an adult or its author (`adultContentAllowed`), a minor's
 * only a signed-in member (`reachesViewer`, ADR 0020), and one in a circle only
 * the circle's members and its author (`circleOpenTo`, docs/adr/0053). The one
 * test for every query that shows posts. Where a conversation needs a stand-in, a
 * post that fails it is the placeholder a deleted one is; elsewhere it is left
 * out. A circle's posts are never stand-ins: see `circleOpenTo`.
 */
export const postAllowed = (viewerId: string | null, label: SQL, authorId: SQL, circleId: SQL): SQL<boolean> =>
  viewerId
    ? sql<boolean>`(${adultContentAllowed(viewerId, label, authorId)} and ${circleOpenTo(viewerId, circleId, authorId)})`
    : sql<boolean>`(${adultContentAllowed(null, label, authorId)} and ${reachesViewer(null, authorId)} and ${circleOpenTo(null, circleId, authorId)})`

/**
 * A post a signed-out visitor may open, as `select` decides with no viewer outside
 * a Gist: live, by an active member, not marked sensitive (a sensitive
 * community's posts all carry its mark) and not a minor's. Written against the
 * `posts` row and its author's `members` row. For what the site tells everyone
 * alike, such as the sitemap.
 */
export const openToVisitors = sql<boolean>`(${visibleAuthor(null, sql`${posts.authorId}`, sql`${members.active}`)} and ${shown}
  and ${posts.gistId} is null and ${postAllowed(null, sql`${posts.adultLabel}`, sql`${posts.authorId}`, sql`${posts.circleId}`)})`

/**
 * Whether a marked post's media waits behind a cover for `viewerId` (see
 * `PostView.coverMedia`). Signed out never matters: no marked post reaches them.
 */
const coverMediaFor = (viewerId: string | null, label: SQL, authorId: SQL) =>
  viewerId
    ? sql<boolean>`(${label} is not null and ${authorId} <> ${viewerId}
        and not coalesce((select vm.show_sensitive_media from members vm where vm.id = ${viewerId}), false))`
    : sql<boolean>`(${label} is not null)`

/**
 * The mark a post in `communityId` carries for its community: 'community' if it
 * is marked sensitive (ADR 0020, question 8), otherwise null.
 */
export const communityMark = (communityId: SQL) =>
  sql<'community' | null>`(select 'community' from communities cmk where cmk.id = ${communityId} and cmk.adult_only)`

/** True when `memberId` moderates the community: as one of its moderators, or site-wide. */
const moderatesCommunity = (memberId: string, communityId: SQL) =>
  sql<boolean>`(exists(select 1 from members sm where sm.id = ${memberId} and sm.role = 'moderator')
    or exists(select 1 from community_memberships cm where cm.community_id = ${communityId} and cm.member_id = ${memberId} and cm.role = 'moderator'))`

/** True when either member has blocked the other. */
export const blockedEitherWay = (a: SQL | string, b: SQL | string) =>
  sql<boolean>`exists(select 1 from blocks bl where (bl.blocker_id = ${a} and bl.blocked_id = ${b}) or (bl.blocker_id = ${b} and bl.blocked_id = ${a}))`

// Written out so the outer post is unambiguous inside subqueries.
const outerId = sql`"posts"."id"`

/**
 * `posts.id` is one of `ids`, sent as one array, so the query's text is the same
 * however many posts it reads and a connection plans it once (packages/db).
 */
const postIdIn = (ids: string[]) => sql<boolean>`${posts.id} = any(${sql.param(ids)}::uuid[])`

// Has at least one image, or its video, that a reader can see, or a GIF.
const withMedia = sql`(exists(select 1 from media m where m.post_id = ${outerId} and m.kind in ('post_image', 'post_video') and m.status = 'ready') or "posts"."gif_id" is not null)`

const profileFilter: Record<ProfileFilter, SQL> = {
  posts: inFeeds,
  replies: isNotNull(posts.replyParentId),
  media: withMedia,
}

/** A post's GIF as JSON (`p` is the posts row's alias); null when it has none. */
export const gifOf = (p: string) =>
  sql.raw(`case when ${p}.gif_id is null then null else json_build_object('provider', ${p}.gif_provider, 'id', ${p}.gif_id, 'alt', coalesce(${p}.gif_alt, '')) end`)

/** A post's ready images in order, as JSON, for any query with `posts` in scope. */
export const imagesOf = (postId: SQL) =>
  sql<ImageRow[]>`coalesce((select json_agg(json_build_object('id', m.id, 'alt', m.alt, 'width', m.width, 'height', m.height, 'animated', m.animated, 'servedPrivately', m.served_privately) order by m.position) from media m where m.post_id = ${postId} and m.kind = 'post_image' and m.status = 'ready'), '[]'::json)`

/**
 * Only ever for a viewer who may see the post: a marked one's images are in the
 * private place (ADR 0025), and their paths are signed for whoever is given them.
 */
export const toPostImages = (rows: ImageRow[], urls: MediaUrls): PostImage[] =>
  rows.map(({ id, alt, width, height, animated, servedPrivately }) => ({ src: urls.postImage(id, servedPrivately), alt, width, height, animated }))

type QuoteRow =
  | (Omit<Extract<QuotedPost, { id: string }>, 'images' | 'createdAt' | 'editedAt' | 'authorAvatar' | 'moderatorLabel'> & {
      images: ImageRow[]
      createdAt: string
      editedAt: string | null
      authorAvatarId: string | null
      moderatorLabel: string | null
    })
  | { unavailable: true }

/**
 * A quote post's quoted post as JSON, for any query with the quoting post in
 * scope: the post itself if `viewerId` may see it, a placeholder if not.
 */
const quoteOf = (viewerId: string | null, quotePostId: SQL) => sql<QuoteRow | null>`case when ${quotePostId} is null then null else coalesce((
  select json_build_object('id', q.id, 'authorId', q.author_id, 'authorHandle', qa.handle, 'authorName', qa.display_name,
    'authorAvatarId', qa.avatar_media_id, 'authorFounder', ${isFounder(sql`q.author_id`)}, 'text', q.text, 'images', ${imagesOf(sql`q.id`)},
    'gif', ${gifOf('q')}, 'hasVideo', exists(select 1 from media qv where qv.post_id = q.id and qv.kind = 'post_video' and qv.status = 'ready'),
    'coverMedia', ${coverMediaFor(viewerId, sql`q.adult_label`, sql`q.author_id`)}, 'moderatorLabel', q.moderator_label,
    'createdAt', q.created_at, 'editedAt', q.edited_at, 'replyParentId', q.reply_parent_id)
  from posts q join members qa on qa.id = q.author_id
  where q.id = ${quotePostId} and q.deleted_at is null and q.removed_at is null and q.gist_id is null
    and ${visibleAuthor(viewerId, sql`q.author_id`, sql`qa.active`)}
    and not ${hiddenFromPlayer(viewerId, sql`q.root_id`, sql`q.author_id`)}
    and ${postAllowed(viewerId, sql`q.adult_label`, sql`q.author_id`, sql`q.circle_id`)}
), json_build_object('unavailable', true)) end`

const toQuote = (row: QuoteRow | null, urls: MediaUrls): QuotedPost | null => {
  if (!row) return null
  if ('unavailable' in row) return { unavailable: true }
  const { images, createdAt, editedAt, authorAvatarId, moderatorLabel: label, ...quote } = row
  return {
    ...quote,
    images: toPostImages(images, urls),
    moderatorLabel: moderatorLabel(label),
    createdAt: new Date(createdAt),
    editedAt: editedAt ? new Date(editedAt) : null,
    authorAvatar: avatarPath(authorAvatarId),
  }
}

type PollRow = Omit<PollView, 'expiresAt'> & { expiresAt: string | null }

/**
 * One bounded JSON object per post; voters themselves are fetched on their
 * paginated public page. The counts are kept by triggers (migration 0028), so a
 * popular poll costs a feed no more than any other.
 */
const pollOf = (viewerId: string | null, postId: SQL) => sql<PollRow | null>`(
  select json_build_object(
    'multiple', pp.multiple,
    'expiresAt', pp.expires_at,
    'closed', pp.expires_at is not null and pp.expires_at <= now(),
    'totalVotes', pp.voter_count,
    'viewerVoted', ${viewerId ? sql`exists(select 1 from poll_votes pv where pv.post_id = pp.post_id and pv.member_id = ${viewerId})` : sql`false`},
    'options', coalesce((
      select json_agg(json_build_object(
        'id', po.id,
        'text', po.text,
        'position', po.position,
        'voteCount', po.vote_count,
        'viewerVoted', ${viewerId ? sql`exists(select 1 from poll_votes pv where pv.post_id = pp.post_id and pv.option_id = po.id and pv.member_id = ${viewerId})` : sql`false`}
      ) order by po.position)
      from poll_options po where po.post_id = pp.post_id
    ), '[]'::json)
  ) from post_polls pp where pp.post_id = ${postId}
)`

const toPoll = (row: PollRow | null): PollView | null => row
  ? { ...row, expiresAt: row.expiresAt ? new Date(row.expiresAt) : null }
  : null

/**
 * Who may reply to the conversation that root `r` starts, as its author chose,
 * except that a minor's conversation never opens wider than "following"
 * (ADR 0020), even one written before they were known to be under 18.
 */
const audienceOfRoot = sql`case when r.reply_audience = 'everyone' and ${isMinor(sql`r.author_id`)} then 'following' else r.reply_audience end`

/** A reply inherits the root post's setting; a deleted root no longer restricts its surviving conversation. */
const replyAudienceOf = (postId: SQL, rootId: SQL) => sql<ReplyAudience>`coalesce((
  select case when r.deleted_at is not null or r.removed_at is not null or not ra.active then 'everyone' else ${audienceOfRoot} end
  from posts r join members ra on ra.id = r.author_id
  where r.id = coalesce(${rootId}, ${postId})
), 'everyone')`

/**
 * Whether `viewerId` may answer the post `postId` itself, as far as its author's
 * age goes: replying straight to anything a minor wrote, in anyone's
 * conversation, needs the minor to follow the viewer or to have mentioned them
 * in it (ADR 0020). Others can still reply elsewhere in that conversation.
 */
const minorTakesReplyFrom = (viewerId: string, postId: SQL) => sql<boolean>`not exists(
  select 1 from posts mp
  where mp.id = ${postId}
    and not exists(select 1 from post_mentions mpm where mpm.post_id = mp.id and mpm.member_id = ${viewerId})
    and ${strangerToMinor(viewerId, sql`mp.author_id`)}
)`

/**
 * Whether the conversation's root lets the viewer reply, and the post's author
 * does too if they are a minor (`minorTakesReplyFrom`): the one rule, used for
 * the reply buttons and, under a lock, when a reply is written. Like
 * `replyAudienceOf`, a root that is deleted, taken down, by an inactive member or
 * gone altogether restricts no one, though a block with its author still does.
 */
const canReplyTo = (viewerId: string | null, postId: SQL, rootId: SQL, postGistId: SQL) => viewerId
  ? sql<boolean>`(not exists(
      select 1 from posts r join members ra on ra.id = r.author_id
      where r.id = coalesce(${rootId}, ${postId})
        and (
          ${blockedEitherWay(viewerId, sql`r.author_id`)}
          or (
            r.deleted_at is null and r.removed_at is null and ra.active
            and r.author_id <> ${viewerId}
            and ${audienceOfRoot} <> 'everyone'
            and not exists(select 1 from post_mentions pm where pm.post_id = r.id and pm.member_id = ${viewerId})
            and not (${audienceOfRoot} = 'following' and exists(
              select 1 from follows f where f.follower_id = r.author_id and f.followee_id = ${viewerId}
            ))
          )
        )
    ) and ${minorTakesReplyFrom(viewerId, postId)}
      and (${postGistId} is null or ${gistAllowsReply(viewerId, postGistId)}))`
  : sql<boolean>`false`

/**
 * A Gist's reply controls, with the Gist as the root `canReplyTo` would read. The host
 * always may; "mentioned" means named in one of the host's replies there, and
 * "following" lets those named in through too, as `canReplyTo` does for a post.
 */
export const gistAllowsReply = (viewerId: string, gistId: SQL) => {
  const namedByHost = sql`exists(
    select 1 from post_mentions pm join posts hp on hp.id = pm.post_id
    where hp.gist_id = g.id and hp.author_id = g.host_id and hp.deleted_at is null and hp.removed_at is null
      and pm.member_id = ${viewerId}
  )`
  return sql<boolean>`not exists(
  select 1 from gists g
  where g.id = ${gistId}
    and (
      ${blockedEitherWay(viewerId, sql`g.host_id`)}
      or (
        g.host_id <> ${viewerId}
        and (
          g.reply_audience = 'off'
          or (g.reply_audience = 'following' and not ${namedByHost} and not exists(
            select 1 from follows f where f.follower_id = g.host_id and f.followee_id = ${viewerId}
          ))
          or (g.reply_audience = 'mentioned' and not ${namedByHost})
        )
      )
    )
)`
}

/**
 * A poll is open to whoever could read its post (`post`): live, by an active
 * member, with no block either way and not muted by the viewer. For queries
 * joining post_polls to posts and the author in members.
 */
const pollReadableBy = (viewerId: string | null) =>
  and(
    live,
    visibleAuthor(viewerId, sql`${posts.authorId}`, sql`${members.active}`),
    postAllowed(viewerId, sql`${posts.adultLabel}`, sql`${posts.authorId}`, sql`${posts.circleId}`),
  )
type ReplyContextRow =
  | { id: string; authorHandle: string; authorName: string | null; authorAvatarId: string | null; text: string }
  | { unavailable: true }

/**
 * The post a reply answers, as JSON, for any query with the reply in scope: its
 * author and the start of its text if `viewerId` may read it, otherwise a bare
 * placeholder. Eligibility is the one quoted posts use. Only the start of the text
 * leaves the database.
 */
const replyContextOf = (viewerId: string | null, parentId: SQL) => sql<ReplyContextRow | null>`case when ${parentId} is null then null else coalesce((
  select json_build_object('id', rp.id, 'authorHandle', ra.handle, 'authorName', ra.display_name,
    'authorAvatarId', ra.avatar_media_id, 'text', left(rp.text, 400))
  from posts rp join members ra on ra.id = rp.author_id
  where rp.id = ${parentId} and rp.deleted_at is null and rp.removed_at is null
    and ${visibleAuthor(viewerId, sql`rp.author_id`, sql`ra.active`)}
    and not ${hiddenFromPlayer(viewerId, sql`rp.root_id`, sql`rp.author_id`)}
    and ${postAllowed(viewerId, sql`rp.adult_label`, sql`rp.author_id`, sql`rp.circle_id`)}
), json_build_object('unavailable', true)) end`

const toReplyContext = (row: ReplyContextRow | null): ReplyContext | null => {
  if (!row) return null
  if ('unavailable' in row) return { unavailable: true }
  const { authorAvatarId, text, ...parent } = row
  return { ...parent, authorAvatar: avatarPath(authorAvatarId), excerpt: excerpt(text, REPLY_CONTEXT_EXCERPT) }
}

type StoryRow = Omit<PostStory, 'start'> & { start: QuoteRow | null }

/** How many of a story's updates its page shows before folding the rest. */
export const STORY_UPDATES_SHOWN = 3

/**
 * Which updates a story's page shows before the fold (docs/adr/0024). 'first':
 * updates 1 to 3, the rest folded after them, since a story is read from the
 * start (18 December 2026). 'newest': the newest three, the earlier ones folded
 * above them, as apps up to 1.2.0 still ask without saying.
 */
export const STORY_UPDATES_FROM = ['first', 'newest'] as const
export type StoryUpdatesFrom = (typeof STORY_UPDATES_FROM)[number]

const liveUpdate = (alias: string) =>
  sql.raw(`${alias}.deleted_at is null and ${alias}.removed_at is null and ${alias}.hidden_by_host_at is null`)

/**
 * The story a post is part of, as JSON, for any query with `posts` in scope. An
 * update counts its place among the live updates up to itself. A first post is
 * a story while it has a live update.
 */
const storyOf = (viewerId: string | null) => {
  const story = sql`coalesce(${posts.storyId}, ${posts.id})`
  return sql<StoryRow | null>`case when ${posts.storyId} is not null or ${posts.storyUpdates} > 0 then json_build_object(
    'id', ${story},
    'number', case when ${posts.storyId} is null then 0 else (select count(*)::int from posts su
      where su.story_id = ${posts.storyId} and ${liveUpdate('su')} and (su.created_at, su.id) <= (${posts.createdAt}, ${posts.id})) end,
    'updates', coalesce((select sp.story_updates from posts sp where sp.id = ${story}), 0),
    'followers', (select count(*)::int from story_follows sf join members fm on fm.id = sf.member_id and fm.active where sf.story_id = ${story}),
    'following', ${viewerId ? sql`exists(select 1 from story_follows sf where sf.story_id = ${story} and sf.member_id = ${viewerId})` : sql`false`},
    'start', case when ${posts.storyId} is null then null else ${quoteOf(viewerId, sql`${posts.storyId}`)} end
  ) end`
}

const toStory = (row: StoryRow | null, urls: MediaUrls): PostStory | null => (row ? { ...row, start: toQuote(row.start, urls) } : null)

@Injectable()
export class PostsService implements OnModuleDestroy {
  private readonly log = new Logger(PostsService.name)
  /** Bells being rung for posts just saved (docs/adr/0047): a post never waits for its bells. */
  private readonly ringing = new Set<Promise<unknown>>()

  constructor(
    @Inject(DB) private readonly db: Db,
    // The trust rules for video are checked again when a video is attached (ADR 0019 section 4.7).
    @Optional() @Inject(VIDEO_CONFIG) private readonly videoCfg: VideoConfig = DEFAULT_VIDEO_CONFIG,
    // Signs a marked post's media for the viewer it is shown to (ADR 0025).
    @Optional() @Inject(MEDIA_URLS) private readonly urls: MediaUrls = localMediaUrls(videoCfg.filesBase),
    // Moves a post's files when its sensitive mark changes. Optional so tests about posts alone need no queue.
    @Optional() @Inject(MEDIA_JOBS) private readonly placement?: PlacementJobs,
    // Asks Keke to answer a post that mentions it (docs/adr/0030). Optional for the same reason, and so
    // Keke, which posts its answers through this service, can depend on it without a cycle.
    @Optional() @Inject(KEKE_JOBS) private readonly keke?: KekeJobs,
    // Discover's minute and the trending list, worked out by one API process for all of them (docs/adr/0039).
    @Optional() @Inject(SHARED_WORK) private readonly shared: SharedWork = ALONE,
    // Counts how often a member's posts ring their bells (docs/adr/0047). Without it, as in tests about
    // posts alone, every post rings.
    @Optional() @Inject(RateLimiter) private readonly limits?: RateLimiter,
  ) {}

  /** A stopping process finishes ringing the bells it started. */
  async onModuleDestroy(): Promise<void> {
    await this.bellsRung()
  }

  /**
   * The one place posts are read for display. Posts by inactive members never
   * appear; deleted posts appear only when `includeDeleted`, with their text
   * withheld, and then an erased account's (which are all deleted) appear too.
   */
  private async select(
    viewerId: string | null,
    where: SQL | undefined,
    opts: {
      includeDeleted?: boolean
      /** Show this author's posts even if the viewer muted them (on the author's profile). */
      unmuted?: string
      reason?: SQL<FeedReason>
      /** Read inside this Gist's comment section; everywhere else its posts are never read. */
      gist?: string
      /** Thread reads show the parent themselves; everything else says what a reply answers. */
      withReplyContext?: boolean
      order?: SQL[]
      limit?: number
    } = {},
  ): Promise<PostView[]> {
    // A post the viewer may not see (marked sensitive, or a minor's to someone
    // signed out) is left out, or, where deleted posts stand in as placeholders
    // (a thread's ancestors), is one. One in a circle the viewer is not in is
    // never even a placeholder (`circleOpenTo`).
    const allowed = postAllowed(viewerId, sql`${posts.adultLabel}`, sql`${posts.authorId}`, sql`${posts.circleId}`)
    const shownTo = sql`${shown} and ${allowed}`
    const rows = await this.db
      .select({
        id: posts.id,
        authorId: posts.authorId,
        authorHandle: members.handle,
        authorName: members.displayName,
        authorAvatarId: members.avatarMediaId,
        authorFounder: isFounder(sql`${posts.authorId}`),
        authorAutomated: isAutomated(sql`${posts.authorId}`),
        text: sql<string>`case when ${shownTo} then ${posts.text} else '' end`,
        textLinks: sql<TextLink[] | null>`case when ${shownTo} then ${posts.textLinks} end`,
        images: sql<
          ImageRow[]
        >`case when ${shownTo} then ${imagesOf(outerId)} else '[]'::json end`,
        video: sql<VideoRow | null>`case when ${shownTo} then ${videoOf(outerId)} end`,
        sensitive: sql<PostView['sensitive']>`case when ${shownTo} then ${posts.adultLabel} end`,
        coverMedia: sql<boolean>`(${shownTo} and ${coverMediaFor(viewerId, sql`${posts.adultLabel}`, sql`${posts.authorId}`)})`,
        labelKind: sql<string | null>`case when ${shownTo} then ${posts.moderatorLabel} end`,
        mentions: sql<PostMention[]>`case when ${shownTo} then ${mentionsOf(viewerId, outerId)} else '[]'::json end`,
        hashtags: sql<PostHashtag[]>`case when ${shownTo} then ${hashtagsOf(outerId)} else '[]'::json end`,
        linkPreview: sql<LinkPreviewRow | null>`case when ${shownTo} then ${linkPreviewOf(sql`"posts"."link_url"`)} end`,
        gif: sql<PostView['gif']>`case when ${shownTo} then ${gifOf('"posts"')} end`,
        createdAt: posts.createdAt,
        editedAt: sql<Date | null>`case when ${shownTo} then ${posts.editedAt} end`.mapWith(posts.editedAt),
        viewerEdit: sql<ViewerEditRow | null>`case when ${shownTo} then ${viewerEditOf(viewerId)} end`,
        replyParentId: posts.replyParentId,
        replyAudience: replyAudienceOf(outerId, sql`"posts"."root_id"`),
        viewerCanReply: canReplyTo(viewerId, outerId, sql`"posts"."root_id"`, sql`"posts"."gist_id"`),
        poll: sql<PollRow | null>`case when ${shownTo} then ${pollOf(viewerId, outerId)} end`,
        replyContext: opts.withReplyContext === false ? sql<null>`null` : replyContextOf(viewerId, sql`${posts.replyParentId}`),
        // Kept on the row by triggers (see the posts schema): only active
        // members' likes and live replies count, as a reader would see them.
        likeCount: posts.likeCount,
        replyCount: posts.replyCount,
        repostCount: posts.repostCount,
        viewerLiked: viewerId
          ? sql<boolean>`exists(select 1 from likes l where l.post_id = ${outerId} and l.member_id = ${viewerId})`
          : sql<boolean>`false`,
        viewerReposted: viewerId
          ? sql<boolean>`exists(select 1 from reposts r where r.post_id = ${outerId} and r.member_id = ${viewerId})`
          : sql<boolean>`false`,
        viewerBookmarked: viewerId
          ? sql<boolean>`exists(select 1 from bookmarks b where b.post_id = ${outerId} and b.member_id = ${viewerId})`
          : sql<boolean>`false`,
        deleted: sql<boolean>`not (${shownTo})`,
        pinnedOnProfile: sql<boolean>`coalesce(${members.pinnedPostId} = ${posts.id}, false)`,
        pinnedInCommunity: sql<boolean>`coalesce(${communities.pinnedPostId} = ${posts.id}, false)`,
        viewerCanPinInCommunity: viewerId
          ? sql<boolean>`(${communities.id} is not null and ${posts.replyParentId} is null and ${moderatesCommunity(viewerId, sql`${communities.id}`)})`
          : sql<boolean>`false`,
        communitySlug: communities.slug,
        communityName: communities.name,
        quote: sql<QuoteRow | null>`case when ${shownTo} then ${quoteOf(viewerId, sql`${posts.quotePostId}`)} end`,
        story: storyOf(viewerId),
        circle: postCircleOf(sql`"posts"."circle_id"`),
        reason: opts.reason ?? sql<null>`null`,
      })
      .from(posts)
      .innerJoin(members, eq(members.id, posts.authorId))
      .leftJoin(communities, and(eq(communities.id, posts.communityId), eq(communities.active, true)))
      .where(
        and(
          // Where deleted posts are shown, an erased account's are too (all of
          // its posts are deleted), so other people's replies keep their place.
          visibleAuthor(
            viewerId,
            sql`${posts.authorId}`,
            opts.includeDeleted ? sql`(${members.active} or ${members.deletedAt} is not null)` : sql`${members.active}`,
            opts.unmuted,
          ),
          sql`not ${hiddenFromPlayer(viewerId, sql`${posts.rootId}`, sql`${posts.authorId}`)}`,
          circleOpenTo(viewerId, sql`${posts.circleId}`, sql`${posts.authorId}`),
          opts.includeDeleted ? undefined : and(live, allowed),
          opts.gist ? eq(posts.gistId, opts.gist) : isNull(posts.gistId),
          where,
        ),
      )
      .orderBy(...(opts.order ?? []))
      .limit(opts.limit ?? 1000)

    return rows.map(({ communitySlug, communityName, authorAvatarId, images, video, quote, linkPreview, poll, replyContext, story, textLinks, labelKind, viewerEdit, ...row }) => ({
      ...row,
      viewerEdit: toViewerEdit(viewerEdit),
      moderatorLabel: moderatorLabel(labelKind),
      replyTo: toReplyContext(replyContext),
      images: toPostImages(images, this.urls),
      video: toPostVideo(video, this.urls),
      links: linksOf(row.text, textLinks),
      linkPreview: toLinkPreview(linkPreview),
      authorAvatar: avatarPath(authorAvatarId),
      community: communitySlug && communityName ? { slug: communitySlug, name: communityName } : null,
      quote: toQuote(quote, this.urls),
      story: toStory(story, this.urls),
      poll: toPoll(poll),
      repostedBy: null,
      ...(isDailyNews(row.authorId, communitySlug, row.replyParentId) ? { wholeInLists: true as const } : {}),
    }))
  }

  /** Newest first, cursor-paginated. */
  private async page(
    viewerId: string | null,
    where: SQL | undefined,
    limit: number,
    cursor?: string,
    extra: { reason?: SQL<FeedReason>; unmuted?: string } = {},
  ): Promise<PostPage> {
    let before: SQL | undefined
    if (cursor) {
      const [createdAt, id] = decodeCursor(cursor)
      before = or(lt(posts.createdAt, createdAt), and(eq(posts.createdAt, createdAt), lt(posts.id, id)))
    }
    const rows = await this.select(viewerId, and(where, before), {
      ...extra,
      order: [desc(posts.createdAt), desc(posts.id)],
      limit: limit + 1,
    })

    const page = rows.slice(0, limit)
    const last = page.at(-1)
    return {
      posts: page,
      cursor: rows.length > limit && last ? encodeCursor(last.createdAt, last.id) : null,
    }
  }

  /**
   * A circle's posts, newest first (docs/adr/0053), its merged schools' included.
   * Every post is also checked against `postAllowed`, so someone not in the circle
   * gets none; the circles module refuses them before asking.
   */
  circlePosts(viewerId: string, circleId: string, limit: number, cursor?: string): Promise<PostPage> {
    return this.page(viewerId, and(inFeeds, sql`${posts.circleId} in (${postedIn(sql`${circleId}::uuid`)})`), limit, cursor)
  }

  /** Everyone's top-level posts. Never a circle's, for anyone (docs/adr/0053). */
  feed(viewerId: string | null, limit: number, cursor?: string): Promise<PostPage> {
    return this.page(viewerId, and(inFeeds, isNull(posts.circleId)), limit, cursor)
  }

  /**
   * Top-level posts from the people `viewerId` follows, the communities they have
   * joined and the circles they are in (docs/adr/0053), plus their own, and what
   * they and the people they follow reposted. Each post says which of those
   * brought it in. A circle's posts come only from circles whose "Show in my
   * Following feed" is on, whoever wrote them.
   */
  followingFeed(viewerId: string, limit: number, cursor?: string): Promise<PostPage> {
    return this.entries(
      viewerId,
      {
        members: sql`(select ${viewerId}::uuid union all select f.followee_id from follows f where f.follower_id = ${viewerId})`,
        communities: sql`select cm.community_id from community_memberships cm
          join communities c on c.id = cm.community_id and c.active where cm.member_id = ${viewerId}`,
        circles: followedCircles(viewerId),
        reasons: true,
      },
      limit,
      cursor,
    )
  }

  /**
   * A newest-first list with reposts in it. Each post appears once, at the latest
   * moment it entered the list: when it was posted, if it is a top-level post by
   * one of `members` or in one of `communities`, or when one of `members` reposted
   * it. A repost by someone the viewer cannot see (inactive, blocked either way,
   * muted) does not count, so the post falls back to the next way in, if any.
   * `members` and `communities` are subqueries of IDs. With `reasons`, each post
   * says why it is there, as the Following feed does. With `circles` (a subquery
   * of circle IDs, the Following feed's), posts in those circles are in it too,
   * and posts in any other circle are not, whoever wrote them; without it, a
   * circle's posts are listed only where `postAllowed` lets the viewer see them.
   */
  private async entries(
    viewerId: string | null,
    { members: candidates, communities: joined, circles: inCircles, reasons, unmuted }: {
      members: SQL
      communities?: SQL
      circles?: SQL
      reasons?: boolean
      unmuted?: string
    },
    limit: number,
    cursor?: string,
  ): Promise<PostPage> {
    // Read first and passed in as arrays, so the planner sees how many members and
    // communities this list has and how busy they are. It can then walk the newest
    // posts for someone who follows many active accounts, and read each account's
    // own posts and reposts for someone who follows a few. As subqueries they were
    // estimated alike for every viewer, and every repost on the site was read.
    // A minor's reposts, like their posts, are not listed for a signed-out viewer.
    const sources = await this.db.execute<{ members: string[]; communities: string[]; circles: string[] }>(sql`
      select array(select m.id from members m where m.id in ${candidates}
          and ${visibleAuthor(viewerId, sql`m.id`, sql`m.active`, unmuted)} and ${reachesViewer(viewerId, sql`m.id`)}) as members,
        ${joined ? sql`array(${joined})` : sql`'{}'::uuid[]`} as communities,
        ${inCircles ? sql`array(${inCircles})` : sql`'{}'::uuid[]`} as circles`)
    const { members: memberIds, communities: communityIds, circles: circleIds } = sources.rows[0]!
    if (!memberIds.length && !communityIds.length && !circleIds.length) return { posts: [], cursor: null }
    const ids = (list: string[]) => sql`${sql.param(list)}::uuid[]`
    // With one member, `=` keeps their posts and reposts in index order, so a page
    // is read newest first and the read stops when it is full.
    const byMember = (member: SQL) =>
      memberIds.length === 1 ? sql`${member} = ${memberIds[0]}` : sql`${member} = any(${ids(memberIds)})`

    const after = cursor ? decodeExactCursor(cursor) : null
    const before = (at: SQL, id: SQL) =>
      after ? sql`and (${at}, ${id}) < (${after[0]}::timestamptz, ${after[1]}::uuid)` : sql``
    const postVisible = sql`p.deleted_at is null and p.removed_at is null and ${visibleAuthor(viewerId, sql`p.author_id`, sql`a.active`, unmuted)}
      and ${postAllowed(viewerId, sql`p.adult_label`, sql`p.author_id`, sql`p.circle_id`)}`
    // The Following feed's circles: only those whose posts the viewer wants there.
    const circleFilter = !inCircles
      ? sql``
      : circleIds.length
        ? sql`and (p.circle_id is null or p.circle_id = any(${ids(circleIds)}))`
        : sql`and p.circle_id is null`
    // A repost of `post` by one of `members`, made after `since` (if given). A few
    // members are each looked up in the index. For a long list it is cheaper to
    // read the post's reposts and find the members in a hash: `is true` stops the
    // list becoming an index condition, which re-sorts it for every post checked.
    const memberRepost = (post: SQL, since?: SQL) => {
      const reposter = byMember(sql`rx.member_id`)
      return sql`exists(select 1 from reposts rx where rx.post_id = ${post}
        and ${memberIds.length >= HASHED_MEMBERS_FROM ? sql`(${reposter}) is true` : reposter}
        ${since ? sql`and (rx.created_at, rx.member_id) > ${since}` : sql``})`
    }
    // Each branch is cut to one page before they are merged, so neither reads more than it must.
    const { rows } = await this.db.execute<{
      post_id: string
      reposter_id: string | null
      reposter_handle: string | null
      reposter_name: string | null
      cursor_at: string
    }>(sql`
      with entries as (
        (select p.id as post_id, p.created_at as at, null::uuid as reposter_id
        from posts p join members a on a.id = p.author_id
        where p.reply_parent_id is null and p.gist_id is null and not p.superseded
          and (${byMember(sql`p.author_id`)}${communityIds.length ? sql` or p.community_id = any(${ids(communityIds)})` : sql``}${
            circleIds.length ? sql` or p.circle_id = any(${ids(circleIds)})` : sql``})
          ${circleFilter}
          and ${postVisible} and not ${memberRepost(sql`p.id`)}
          ${before(sql`p.created_at`, sql`p.id`)}
        order by p.created_at desc, p.id desc
        limit ${limit + 1})
        union all
        (select r.post_id, r.created_at, r.member_id
        from reposts r join posts p on p.id = r.post_id join members a on a.id = p.author_id
        where ${byMember(sql`r.member_id`)} and ${postVisible} and p.gist_id is null and p.circle_id is null
          and not ${memberRepost(sql`r.post_id`, sql`(r.created_at, r.member_id)`)}
          ${before(sql`r.created_at`, sql`r.post_id`)}
        order by r.created_at desc, r.post_id desc
        limit ${limit + 1})
      )
      select e.post_id, e.reposter_id, rm.handle as reposter_handle, rm.display_name as reposter_name,
        to_char(e.at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as cursor_at
      from entries e left join members rm on rm.id = e.reposter_id
      order by e.at desc, e.post_id desc
      limit ${limit + 1}`)

    const page = rows.slice(0, limit)
    const found = page.length
      ? await this.select(viewerId, postIdIn(page.map((e) => e.post_id)), { unmuted, limit: page.length })
      : []
    const byId = new Map(found.map((post) => [post.id, post]))
    // Only posts by members the viewer can see are shown, so for them being in
    // `members` means being the viewer or someone they follow.
    const listed = new Set(memberIds)
    const reasonFor = (post: PostView): FeedReason | null =>
      !reasons ? null : post.authorId === viewerId ? 'own' : listed.has(post.authorId) ? 'following' : post.circle ? 'circle' : 'community'
    const last = page.at(-1)
    return {
      // A post that went out of sight between the two reads is simply left out.
      posts: page.flatMap((e): PostView[] => {
        const post = byId.get(e.post_id)
        if (!post) return []
        if (e.reposter_id) {
          const repostedBy = { id: e.reposter_id, handle: e.reposter_handle!, displayName: e.reposter_name }
          return [{ ...post, reason: 'repost', repostedBy }]
        }
        return [{ ...post, reason: reasonFor(post), repostedBy: null }]
      }),
      cursor: rows.length > limit && last ? encodeExactCursor(last.cursor_at, last.post_id) : null,
    }
  }

  /**
   * Discover's shared rankings (ADR 0014, amendment of 4 December 2026): once a
   * minute, the points that are the same for everyone, for every post in the
   * window, as of the start of that minute.
   */
  readonly discoverRankings = new SharedRankings((asOf) => this.sharedDiscover(asOf))

  /**
   * Discover (ADR 0014): recent top-level posts ranked by published rules
   * (`DISCOVER_RULES`), from public activity and the viewer's own follows and
   * communities. Every page of one visit is ranked as of the same moment, the
   * start of a minute, so what happens meanwhile does not move the list. Each
   * post says why it is there: someone the viewer follows replied, quoted or
   * reposted ('network'), the viewer follows its author ('following'), it is in
   * a community they joined ('community'), people took part in it ('active'), or
   * none of those ('recent': every post starts with a point, so a new one can be
   * seen).
   *
   * The points that are the same for everyone are worked out once a minute and
   * shared (`discoverRankings`); a member's own are added when they open it
   * (`rank`). A visitor (`viewerId` null) gets the shared ranking alone.
   *
   * Above the first page, a member's own posts from the last hour, newest first
   * ('own'), as of now rather than the ranking's moment, so a post just written
   * shows at once.
   *
   * Likes count only as each post's total, the number anyone can see: who liked
   * a post is not public, so Discover never names or counts the people the
   * viewer follows who liked it.
   */
  async discover(viewerId: string | null, limit: number, { cursor, at }: { cursor?: string; at?: string } = {}): Promise<DiscoverPage> {
    const after = cursor ? decodeDiscoverCursor(cursor) : null
    // A cursor from before moments were whole minutes continues from its minute.
    const moment = after ? minuteOf(Date.parse(after.asOf)) : keptMoment(at, this.discoverRankings.now())
    const shared = moment ? await this.discoverRankings.of(moment) : await this.discoverRankings.latest()
    const ranked = viewerId ? rank(shared, await this.discoverReader(viewerId, shared)) : (shared.visitors ??= rank(shared, null))
    const rows = (after ? ranked.filter((row) => ranksAfter(row, after)) : ranked).slice(0, limit + 1)

    const page = rows.slice(0, limit)
    const [found, own] = await Promise.all([
      page.length
        ? this.select(
            viewerId,
            // Reported, marked or labelled since the minute's ranking was worked out: still never recommended.
            and(postIdIn(page.map((row) => row.id)), isNull(posts.adultLabel), isNull(posts.moderatorLabel), sql`not ${heldForReports(sql`${posts.id}`)}`),
            { limit: page.length },
          )
        : [],
      viewerId && !after
        ? this.select(
            viewerId,
            and(
              inFeeds,
              eq(posts.authorId, viewerId),
              // Discover never shows a circle's posts, not even to their author (docs/adr/0053).
              isNull(posts.circleId),
              sql`${posts.createdAt} > now() - make_interval(mins => ${DISCOVER_RULES.ownPostsMinutes}::int)`,
            ),
            { order: [desc(posts.createdAt), desc(posts.id)], limit: 20 },
          )
        : [],
    ])
    const byId = new Map(found.map((post) => [post.id, post]))
    const last = page.at(-1)
    return {
      posts: [
        ...own.map((post): PostView => ({ ...post, reason: 'own' })),
        // A post that went out of sight between the two reads is simply left out.
        ...page.flatMap((row): PostView[] => {
          const post = byId.get(row.id)
          if (!post) return []
          if (row.via) {
            const { memberId: id, handle, displayName, action } = row.via
            return [{ ...post, reason: 'network', via: { id, handle, displayName, action, others: Math.max(0, row.followed - 1) } }]
          }
          const reason = row.followsAuthor ? 'following' : row.inJoined ? 'community' : row.tookPart ? 'active' : 'recent'
          return [{ ...post, reason }]
        }),
      ],
      cursor: rows.length > limit && last ? encodeDiscoverCursor({ asOf: shared.asOf, score: String(last.score), id: last.id }) : null,
      asOf: shared.asOf,
      rules: DISCOVER_RULES,
    }
  }

  /**
   * Every post in Discover's window as of `asOf`, with the points that are the
   * same for everyone: the starting point, people in the conversation, likes and
   * reposts. Also what decides who may be shown each one, as it is now: whether it
   * is live, unmarked, by an active member and not held for reports, and whether
   * its author is under 18.
   *
   * One API process works the minute out and keeps it in Redis; the others read
   * it there rather than each asking Postgres (docs/adr/0039).
   */
  private async sharedDiscover(asOf: string): Promise<SharedRanking> {
    const rows = await this.shared.once(sharedRowsKey(asOf), SHARED_ROWS_KEPT_MS, async () => packSharedRows(await this.sharedDiscoverRows(asOf)))
    return sharedRanking(asOf, await unpackSharedRows(rows))
  }

  private async sharedDiscoverRows(asOf: string): Promise<SharedRow[]> {
    const rules = DISCOVER_RULES
    const until = sql`${asOf}::timestamptz`
    const since = sql`(${asOf}::timestamptz - make_interval(hours => ${rules.windowHours}::int))`
    const { rows } = await this.db.execute<SharedRow>(sql`
      -- Reported by enough members, or by the image scanner, and not yet decided.
      with held as materialized (
        select r.post_id from reports r
        where r.status = 'open' and r.post_id is not null
        group by r.post_id
        having count(distinct r.reporter_id) >= ${rules.reportsToHold}::int or bool_or(r.reporter_id is null)
      ),
      candidates as materialized (
        select p.id, p.author_id, p.community_id, p.created_at, p.like_count, p.repost_count
        from posts p join members a on a.id = p.author_id
        where p.reply_parent_id is null and p.gist_id is null and not p.superseded and p.created_at > ${since} and p.created_at <= ${until}
          and p.deleted_at is null and p.removed_at is null and a.active
          -- Posts marked sensitive are never recommended, to anyone (ADR 0020), nor
          -- posts with a moderator's label (docs/adr/0049), nor a circle's (docs/adr/0053).
          and p.adult_label is null and p.moderator_label is null and p.circle_id is null
          and not exists(select 1 from held h where h.post_id = p.id)
      ),
      -- Under 18, worked out once for each author rather than for each post.
      minors as materialized (
        select x.author_id from (select distinct author_id from candidates) x where ${isMinor(sql`x.author_id`)}
      ),
      -- Who replied (anywhere in the conversation) or quoted, up to the moment. A
      -- reply or quote comes after its post, so all of them are in the window too,
      -- and are read from it rather than by root_id, which has no index.
      replied as (
        select r.root_id as post_id, r.author_id as member_id
        from posts r join members m on m.id = r.author_id and m.active
        where r.created_at > ${since} and r.created_at <= ${until} and r.root_id in (select id from candidates)
          and r.deleted_at is null and r.removed_at is null and r.circle_id is null
        union all
        select q.quote_post_id, q.author_id
        from posts q join members m on m.id = q.author_id and m.active
        where q.created_at > ${since} and q.created_at <= ${until} and q.quote_post_id in (select id from candidates)
          and q.deleted_at is null and q.removed_at is null and q.circle_id is null
      ),
      conversations as (
        select a.post_id, count(distinct a.member_id) as people
        from replied a join candidates c on c.id = a.post_id
        where a.member_id <> c.author_id
        group by a.post_id
      ),
      -- Likes and reposts are each post's totals, the numbers anyone can see
      -- (posts.like_count and repost_count, kept by triggers: by active members),
      -- less those made after the moment. That is the likes and reposts up to the
      -- moment, without reading every like in the window: only the few since it,
      -- from likes_created_idx and reposts_created_idx.
      late_likes as (
        select l.post_id, count(*)::int as n
        from likes l join members m on m.id = l.member_id and m.active
        where l.created_at > ${until} and l.post_id in (select id from candidates)
        group by l.post_id
      ),
      late_reposts as (
        select rp.post_id, count(*)::int as n
        from reposts rp join members m on m.id = rp.member_id and m.active
        where rp.created_at > ${until} and rp.post_id in (select id from candidates)
        group by rp.post_id
      ),
      counted as (
        select c.id, c.author_id, c.community_id, c.created_at,
          coalesce(t.people, 0)::int as conversation,
          c.like_count - coalesce(ll.n, 0) as likes,
          c.repost_count - coalesce(lr.n, 0) as reposts
        from candidates c
          left join conversations t on t.post_id = c.id
          left join late_likes ll on ll.post_id = c.id
          left join late_reposts lr on lr.post_id = c.id
      )
      select c.id, c.author_id, c.community_id,
        extract(epoch from (${until} - c.created_at))::float8 / 3600 as hours,
        (${rules.startingPoints}::int
          + ${rules.conversationPoints}::int * c.conversation
          + ${rules.likePoints}::int * c.likes
          + ${rules.repostPoints}::int * c.reposts)::int as points,
        c.conversation + c.likes + c.reposts > 0 as took_part,
        exists(select 1 from minors mi where mi.author_id = c.author_id) as minor
      from counted c`)
    return rows
  }

  /**
   * What is the viewer's own in Discover, as of the shared ranking's moment: the
   * people they follow and can see, the communities they joined, whom they
   * blocked or muted or who blocked them, which authors under 18 follow them,
   * and what the people they follow replied to, quoted or reposted. Each is read
   * by the viewer or by the people they follow, never by post, so it costs the
   * same however many posts are in the window.
   */
  private async discoverReader(viewerId: string, shared: SharedRanking): Promise<Reader> {
    const until = sql`${shared.asOf}::timestamptz`
    const since = sql`(${shared.asOf}::timestamptz - make_interval(hours => ${DISCOVER_RULES.windowHours}::int))`
    const {
      rows: [row],
    } = await this.db.execute<{ followed: string[]; joined: string[]; hidden: string[]; minors_following: string[]; acts: Act[] }>(sql`
      with followed as materialized (
        select f.followee_id as id from follows f join members m on m.id = f.followee_id
        where f.follower_id = ${viewerId} and ${visibleAuthor(viewerId, sql`f.followee_id`, sql`m.active`)}
      ),
      acts as (
        select p.root_id as post_id, p.author_id as member_id, p.created_at as at, 'replied' as action
        from posts p
        where p.author_id in (select id from followed) and p.root_id is not null
          and p.created_at > ${since} and p.created_at <= ${until} and p.deleted_at is null and p.removed_at is null
          -- What someone did inside a circle is never named to anyone outside it (docs/adr/0053).
          and p.circle_id is null
        union all
        select p.quote_post_id, p.author_id, p.created_at, 'quoted'
        from posts p
        where p.author_id in (select id from followed) and p.quote_post_id is not null
          and p.created_at > ${since} and p.created_at <= ${until} and p.deleted_at is null and p.removed_at is null
          and p.circle_id is null
        union all
        select rp.post_id, rp.member_id, rp.created_at, 'reposted'
        from reposts rp
        where rp.member_id in (select id from followed) and rp.created_at > ${since} and rp.created_at <= ${until}
      )
      select
        array(select id from followed) as followed,
        array(select cm.community_id from community_memberships cm join communities c on c.id = cm.community_id and c.active
          where cm.member_id = ${viewerId}) as joined,
        array(select bl.blocked_id from blocks bl where bl.blocker_id = ${viewerId}
          union select bl.blocker_id from blocks bl where bl.blocked_id = ${viewerId}
          union select mu.muted_id from mutes mu where mu.muter_id = ${viewerId}) as hidden,
        array(select mf.follower_id from follows mf
          where mf.followee_id = ${viewerId} and mf.follower_id = any(${sql.param(shared.minorAuthors)}::uuid[])) as minors_following,
        coalesce((
          select json_agg(json_build_object('postId', a.post_id, 'memberId', a.member_id, 'action', a.action,
            'handle', m.handle, 'displayName', m.display_name) order by a.at desc, a.member_id)
          from acts a join members m on m.id = a.member_id
        ), '[]') as acts`)
    return {
      id: viewerId,
      followed: new Set(row!.followed),
      joined: new Set(row!.joined),
      hidden: new Set(row!.hidden),
      minorsFollowing: new Set(row!.minors_following),
      acts: row!.acts,
    }
  }

  /** Top-level posts in one community. */
  inCommunity(viewerId: string | null, communityId: string, limit: number, cursor?: string): Promise<PostPage> {
    return this.page(viewerId, and(inFeeds, eq(posts.communityId, communityId)), limit, cursor)
  }

  /**
   * One list from a member's profile: their top-level posts and reposts, their
   * replies, or everything they posted with images or a video (replies included).
   */
  byAuthor(
    viewerId: string | null,
    authorId: string,
    limit: number,
    cursor?: string,
    filter: ProfileFilter = 'posts',
  ): Promise<PostPage> {
    if (filter === 'posts') {
      return this.entries(viewerId, { members: sql`(select ${authorId}::uuid)`, unmuted: authorId }, limit, cursor)
    }
    return this.page(viewerId, and(eq(posts.authorId, authorId), profileFilter[filter]), limit, cursor, {
      unmuted: authorId,
    })
  }

  /**
   * Posts and replies with `#tag` in them, newest first. `tag` is a key from
   * `parseHashtag`, so every spelling of the hashtag is found.
   */
  withHashtag(viewerId: string | null, tag: string, limit: number, cursor?: string): Promise<PostPage> {
    const tagged = this.db
      .select({ id: postHashtags.postId })
      .from(postHashtags)
      .where(eq(postHashtags.tag, tag))
    return this.page(viewerId, inArray(posts.id, tagged), limit, cursor)
  }

  /** The post a member keeps at the top of their profile, if the viewer may see it. */
  async pinnedOnProfile(viewerId: string | null, authorId: string): Promise<PostView | null> {
    const pinned = sql`(select m.pinned_post_id from members m where m.id = ${authorId})`
    const [post] = await this.select(viewerId, and(sql`${posts.id} = ${pinned}`, eq(posts.authorId, authorId), topLevel), {
      unmuted: authorId,
      limit: 1,
    })
    return post ?? null
  }

  /** The post a community's moderators keep at the top of it, if the viewer may see it. */
  async pinnedInCommunity(viewerId: string | null, communityId: string): Promise<PostView | null> {
    const pinned = sql`(select c.pinned_post_id from communities c where c.id = ${communityId})`
    const [post] = await this.select(viewerId, and(sql`${posts.id} = ${pinned}`, eq(posts.communityId, communityId), topLevel), {
      limit: 1,
    })
    return post ?? null
  }

  /**
   * Keeps one of the member's own live top-level posts at the top of their
   * profile, in place of any they pinned before. False if it is not one, and for a
   * post in a circle, which never leaves it (docs/adr/0053).
   */
  async pinToProfile(memberId: string, postId: string): Promise<boolean> {
    const rows = await this.db
      .update(members)
      .set({ pinnedPostId: postId })
      .where(
        and(
          eq(members.id, memberId),
          sql`exists(select 1 from posts p where p.id = ${postId} and p.author_id = ${memberId}
            and p.reply_parent_id is null and p.gist_id is null and p.circle_id is null and p.deleted_at is null and p.removed_at is null)`,
        ),
      )
      .returning({ id: members.id })
    return rows.length > 0
  }

  /** Idempotent: nothing changes unless `postId` is the one pinned. */
  async unpinFromProfile(memberId: string, postId: string): Promise<void> {
    await this.db
      .update(members)
      .set({ pinnedPostId: null })
      .where(and(eq(members.id, memberId), eq(members.pinnedPostId, postId)))
  }

  /**
   * Keeps a live top-level post at the top of its community, in place of any
   * pinned before. Only the community's moderators and site-wide moderators may.
   * False if it is not such a post in an active community.
   */
  async pinInCommunity(memberId: string, postId: string): Promise<boolean> {
    const [post] = await this.db
      .select({ communityId: communities.id, allowed: moderatesCommunity(memberId, sql`${communities.id}`) })
      .from(posts)
      .innerJoin(members, eq(members.id, posts.authorId))
      .innerJoin(communities, and(eq(communities.id, posts.communityId), eq(communities.active, true)))
      .where(and(eq(posts.id, postId), live, topLevel, eq(members.active, true)))
    if (!post) return false
    if (!post.allowed) throw new NotACommunityModeratorError('only its moderators can pin posts in a community')
    await this.db.update(communities).set({ pinnedPostId: postId }).where(eq(communities.id, post.communityId))
    return true
  }

  /**
   * Idempotent: nothing changes unless `postId` is pinned in a community, and then
   * only its moderators and site-wide moderators may unpin it, even if it has
   * since been deleted or taken down.
   */
  async unpinInCommunity(memberId: string, postId: string): Promise<void> {
    const [community] = await this.db
      .select({ id: communities.id, allowed: moderatesCommunity(memberId, sql`${communities.id}`) })
      .from(communities)
      .where(eq(communities.pinnedPostId, postId))
    if (!community) return
    if (!community.allowed) throw new NotACommunityModeratorError('only its moderators can unpin posts in a community')
    await this.db
      .update(communities)
      .set({ pinnedPostId: null })
      .where(and(eq(communities.id, community.id), eq(communities.pinnedPostId, postId)))
  }

  /** The posts a member has saved. Only ever shown to that member. */
  bookmarked(viewerId: string, limit: number, cursor?: string): Promise<PostPage> {
    const saved = this.db
      .select({ id: bookmarks.postId })
      .from(bookmarks)
      .where(eq(bookmarks.memberId, viewerId))
    return this.page(viewerId, inArray(posts.id, saved), limit, cursor)
  }

  private readonly trendingRanking = new Refreshing(TRENDING_TTL_MS, () => this.rankTrending())

  /**
   * The conversations people are engaging with this week: top-level posts ranked
   * by replies (weighted double) and likes. Posts with neither are left out.
   *
   * The ranking may be up to two minutes old: one API process works it out at most
   * once a minute for all of them (docs/adr/0039), and each keeps what it read for a
   * minute. Whether each post is still live, its
   * author still active and not blocked or muted by the viewer, and its counts,
   * are read fresh on every call. So per call this reads at most
   * `TRENDING_CANDIDATES` posts, however many were posted this week.
   */
  async trending(viewerId: string | null, limit: number): Promise<PostView[]> {
    const ids = await this.trendingRanking.get()
    if (ids.length === 0) return []
    // Labelled since the minute's ranking was worked out: gone from Trending at once (docs/adr/0049).
    return this.select(viewerId, and(postIdIn(ids), isNull(posts.moderatorLabel)), {
      order: [sql`array_position(${sql.param(ids)}::uuid[], "posts"."id")`],
      limit,
    })
  }

  /**
   * Scores this week's live top-level posts by active authors from the counters
   * on each post: likes, plus twice the replies.
   */
  private async rankTrending(): Promise<string[]> {
    const ids = await this.shared.once(TRENDING_KEY, TRENDING_TTL_MS, async () => Buffer.from(JSON.stringify(await this.trendingIds())))
    return JSON.parse(ids.toString()) as string[]
  }

  private async trendingIds(): Promise<string[]> {
    const since = new Date(Date.now() - TRENDING_WINDOW_DAYS * 86_400_000).toISOString()
    const { rows } = await this.db.execute<{ id: string }>(sql`
      select p.id from posts p
      join members m on m.id = p.author_id and m.active
      where p.reply_parent_id is null and p.gist_id is null and not p.superseded and p.deleted_at is null and p.removed_at is null and p.created_at > ${since}
        and p.like_count + p.reply_count > 0
        -- Posts marked sensitive never trend (ADR 0020), nor posts with a moderator's label (docs/adr/0049),
        -- nor a circle's (docs/adr/0053).
        and p.adult_label is null and p.moderator_label is null and p.circle_id is null
      order by p.reply_count * 2 + p.like_count desc, p.created_at desc, p.id desc
      limit ${TRENDING_CANDIDATES}`)
    return rows.map((r) => r.id)
  }

  /** Full-text search over post text, newest first. Replies are included. */
  search(viewerId: string | null, query: string, limit: number): Promise<PostView[]> {
    return this.select(
      viewerId,
      sql`to_tsvector('simple', ${posts.text}) @@ websearch_to_tsquery('simple', ${query})`,
      { order: [desc(posts.createdAt), desc(posts.id)], limit },
    )
  }

  /** A post with the conversation above it and the first page of direct replies below it, in `order`. */
  async thread(viewerId: string | null, id: string, order: ReplyOrder = 'newest', updatesFrom: StoryUpdatesFrom = 'newest'): Promise<Thread | null> {
    const post = await this.post(viewerId, id)
    if (!post) return null

    // Roots need no ancestor query. One extra ID makes truncation explicit;
    // only the nearest 50 ancestors are hydrated. The path also stops cycles.
    const chain = post.replyParentId
      ? await this.db.execute<{ id: string; depth: number }>(sql`
      with recursive up as (
        select p.id, p.reply_parent_id, 1 as depth, array[${post.id}::uuid, p.id] as path
        from posts p where p.id = ${post.replyParentId} and p.id <> ${post.id}
        union all
        select p.id, p.reply_parent_id, up.depth + 1, up.path || p.id
        from posts p join up on p.id = up.reply_parent_id
        where up.depth < ${MAX_THREAD_DEPTH + 1} and not p.id = any(up.path)
      )
      select id, depth from up order by depth asc`)
      : { rows: [] }
    const ancestorIds = chain.rows.slice(0, MAX_THREAD_DEPTH).map((r) => r.id).reverse()

    const [ancestors, replies, updates] = await Promise.all([
      ancestorIds.length
        ? this.select(viewerId, postIdIn(ancestorIds), { includeDeleted: true, withReplyContext: false })
        : Promise.resolve([]),
      this.replyPage(viewerId, id, REPLY_PAGE_SIZE, order),
      post.story?.number === 0 ? this.shownUpdates(viewerId, id, post.story.updates, updatesFrom) : Promise.resolve([]),
    ])
    // Root first. An ancestor by a now-inactive member is simply absent.
    ancestors.sort((a, b) => ancestorIds.indexOf(a.id) - ancestorIds.indexOf(b.id))
    return {
      ancestors,
      post,
      updates,
      replies: replies.replies,
      replyCursor: replies.cursor,
      ancestorsTruncated: chain.rows.length > MAX_THREAD_DEPTH,
      // Continue through a known eligible live focus. The raw next ancestor may
      // be deleted or blocked and would make a broken continuation permalink.
      earlierAncestorId: chain.rows.length > MAX_THREAD_DEPTH ? ancestors.find((ancestor) => !ancestor.deleted)?.id ?? null : null,
    }
  }

  /**
   * The updates a story's page shows, oldest first: all of them when one more
   * would be folded, otherwise the first few or the newest few (`from`).
   */
  private async shownUpdates(viewerId: string | null, storyId: string, updates: number, from: StoryUpdatesFrom): Promise<PostView[]> {
    const shown = updates <= STORY_UPDATES_SHOWN + 1 ? STORY_UPDATES_SHOWN + 1 : STORY_UPDATES_SHOWN
    if (from === 'first') {
      return this.select(viewerId, eq(posts.storyId, storyId), {
        withReplyContext: false,
        order: [asc(posts.createdAt), asc(posts.id)],
        limit: shown,
      })
    }
    const rows = await this.select(viewerId, eq(posts.storyId, storyId), {
      withReplyContext: false,
      order: [desc(posts.createdAt), desc(posts.id)],
      limit: shown,
    })
    return rows.reverse()
  }

  /**
   * A story's updates, oldest first, for unfolding the ones its page leaves out.
   * Null when `storyId` is not a story the viewer can read.
   */
  async storyUpdates(viewerId: string | null, storyId: string, limit: number, cursor?: string): Promise<PostPage | null> {
    const [story] = await this.select(viewerId, and(eq(posts.id, storyId), isNull(posts.storyId)), { limit: 1, withReplyContext: false })
    if (!story) return null
    const after = cursor ? decodeExactCursor(cursor) : null
    const rows = await this.db.execute<{ id: string; at: string }>(sql`
      select u.id, to_char(u.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at from posts u
      where u.story_id = ${storyId} and ${liveUpdate('u')}
        ${after ? sql`and (u.created_at, u.id) > (${after[0]}::timestamptz, ${after[1]}::uuid)` : sql``}
      order by u.created_at, u.id
      limit ${limit + 1}`)
    const page = rows.rows.slice(0, limit)
    const found = page.length ? await this.select(viewerId, postIdIn(page.map((r) => r.id)), { withReplyContext: false, limit: page.length }) : []
    const byId = new Map(found.map((p) => [p.id, p]))
    const last = page.at(-1)
    return {
      posts: page.flatMap((r) => byId.get(r.id) ?? []),
      cursor: rows.rows.length > limit && last ? encodeExactCursor(last.at, last.id) : null,
    }
  }

  /**
   * Follow a story, to be told about each new update. False when it is not a story
   * the member can read, or it is their own.
   */
  async followStory(memberId: string, storyId: string): Promise<boolean> {
    const [story] = await this.select(memberId, and(eq(posts.id, storyId), isNull(posts.storyId)), { limit: 1, withReplyContext: false })
    if (!story || story.story?.number !== 0 || story.authorId === memberId) return false
    await this.db.insert(storyFollows).values({ storyId, memberId }).onConflictDoNothing()
    return true
  }

  async unfollowStory(memberId: string, storyId: string): Promise<void> {
    await this.db.delete(storyFollows).where(and(eq(storyFollows.storyId, storyId), eq(storyFollows.memberId, memberId)))
  }

  /** A lightweight read for confirmed inline replies; no ancestors or children. */
  async post(viewerId: string | null, id: string): Promise<PostView | null> {
    const [post] = await this.select(viewerId, eq(posts.id, id), { limit: 1, withReplyContext: false })
    return post ?? null
  }

  /**
   * The conversation around a post, for an automated reader to answer a member
   * from (Keke, docs/adr/0060). It holds only what both may read and what anyone
   * could read without signing in: nothing by a member under 18, nothing marked
   * sensitive or in a circle, and nothing by someone either of them blocked, was
   * blocked by or, for the member, muted. A post left out for that leaves no sign.
   */
  async conversationAround(readerId: string, askerId: string, id: string, take: ConversationTake): Promise<Conversation> {
    const [asked] = await this.db
      .select({ rootId: posts.rootId, parentId: posts.replyParentId, quoted: posts.quotePostId })
      .from(posts)
      .where(and(eq(posts.id, id), isNull(posts.gistId), isNull(posts.circleId)))
    if (!asked) return { posts: [], more: false }
    const readable = sql<boolean>`(${openToVisitors}
      and ${visibleAuthor(readerId, sql`${posts.authorId}`, sql`${members.active}`)}
      and ${visibleAuthor(askerId, sql`${posts.authorId}`, sql`${members.active}`)}
      and not ${hiddenFromPlayer(askerId, sql`${posts.rootId}`, sql`${posts.authorId}`)})`

    // Down from the first post by the index on a reply's parent: there is none on the root.
    const { rows } = asked.rootId
      ? await this.db.execute<{ id: string; parent: string | null; quoted: string | null; readable: boolean }>(sql`
      with recursive down as (
        select p.id, array[p.id] as path from posts p where p.id = ${asked.rootId}
        union all
        select p.id, down.path || p.id from posts p join down on p.reply_parent_id = down.id where not p.id = any(down.path)
      ), around as (select id from down limit ${MAX_CONVERSATION_SCAN})
      select posts.id, posts.reply_parent_id as parent, posts.quote_post_id as quoted, ${readable} as readable
      from around join posts on posts.id = around.id join members on members.id = posts.author_id
      where (posts.created_at, posts.id) < (select q.created_at, q.id from posts q where q.id = ${id})
      order by posts.created_at, posts.id`)
      : { rows: [] }
    const byId = new Map(rows.map((row) => [row.id, row]))

    const place = new Map<string, ConversationPlace>()
    const above: string[] = []
    for (let at = asked.parentId; at && at !== asked.rootId && !above.includes(at); at = byId.get(at)?.parent ?? null) above.push(at)
    if (asked.rootId) place.set(asked.rootId, 'start')
    for (const near of above.slice(0, take.above)) place.set(near, 'above')
    const others = rows.filter((row) => row.readable && !place.has(row.id)).map((row) => row.id)
    const taken = others.length > take.first + take.newest ? [...others.slice(0, take.first), ...others.slice(-take.newest)] : others
    const quoted = [asked.quoted, ...[...place.keys()].map((near) => byId.get(near)?.quoted ?? null)].filter((q): q is string => q !== null && q !== id)
    for (const other of taken) place.set(other, 'reply')
    for (const q of quoted) if (!place.has(q)) place.set(q, 'quoted')
    if (!place.size) return { posts: [], more: false }

    const found = await this.select(readerId, and(postIdIn([...place.keys()]), readable), {
      withReplyContext: false,
      order: [asc(posts.createdAt), asc(posts.id)],
    })
    return { posts: found.map((post) => ({ post, place: place.get(post.id)! })), more: others.length > taken.length }
  }

  async postInGist(viewerId: string | null, gistId: string, id: string): Promise<PostView | null> {
    const [post] = await this.select(viewerId, eq(posts.id, id), { gist: gistId, limit: 1, withReplyContext: false })
    return post ?? null
  }

  async gistReplies(viewerId: string | null, gistId: string, limit: number, order: ReplyOrder, cursor?: string): Promise<GistReplyPage> {
    const [page, allowed] = await Promise.all([
      this.replyPage(viewerId, null, Math.min(REPLY_PAGE_SIZE, Math.max(1, limit)), order, cursor, gistId),
      viewerId
        ? this.db.execute<{ allowed: boolean }>(sql`select ${gistAllowsReply(viewerId, sql`${gistId}::uuid`)} as allowed`)
        : Promise.resolve(null),
    ])
    return { ...page, viewerCanReply: allowed?.rows[0]?.allowed === true }
  }

  async repliesInGist(
    viewerId: string | null,
    gistId: string,
    parentId: string,
    limit: number,
    cursor: string | undefined,
    order: ReplyOrder,
  ): Promise<ReplyPage | null> {
    if (cursor) decodeReplyCursor(cursor, parentId, order)
    const [parent] = await this.db
      .select({ id: posts.id })
      .from(posts)
      .innerJoin(members, eq(members.id, posts.authorId))
      .where(
        and(
          eq(posts.id, parentId),
          eq(posts.gistId, gistId),
          visibleAuthor(viewerId, sql`${posts.authorId}`, sql`${members.active}`),
          or(
            and(live, postAllowed(viewerId, sql`${posts.adultLabel}`, sql`${posts.authorId}`, sql`${posts.circleId}`)),
            sql`exists(select 1 from posts child where child.reply_parent_id = ${posts.id})`,
          ),
        ),
      )
      .limit(1)
    if (!parent) return null
    return this.replyPage(viewerId, parentId, Math.min(REPLY_PAGE_SIZE, Math.max(1, limit)), order, cursor, gistId)
  }

  async gistReplyCount(gistId: string): Promise<number> {
    const { rows } = await this.db.execute<{ n: number }>(sql`
      select count(*)::int as n from posts p join members m on m.id = p.author_id and m.active
      where p.gist_id = ${gistId} and p.deleted_at is null and p.removed_at is null and p.hidden_by_host_at is null`)
    return rows[0]?.n ?? 0
  }

  /** The caller has checked that the host is acting. False if the reply is not in the Gist. */
  async hideInGist(gistId: string, postId: string, hidden: boolean): Promise<boolean> {
    const rows = await this.db
      .update(posts)
      .set({ hiddenByHostAt: hidden ? new Date() : null })
      .where(and(eq(posts.id, postId), eq(posts.gistId, gistId), isNull(posts.deletedAt)))
      .returning({ id: posts.id })
    return rows.length > 0
  }

  async likeInGist(memberId: string, gistId: string, postId: string, gistAccess?: (memberId: string) => boolean): Promise<boolean> {
    const post = await this.postInGist(memberId, gistId, postId)
    if (!post) return false
    await this.db.insert(likes).values({ memberId, postId }).onConflictDoNothing()
    if ((await this.whoOpensGist(this.db, gistId, [post.authorId], gistAccess)).length) {
      await notify(this.db, [{ recipientId: post.authorId, kind: 'like', actorId: memberId, postId }])
    }
    return true
  }

  /** A parent is checked afresh, including when its structural stub was loaded earlier. */
  async replies(
    viewerId: string | null,
    parentId: string,
    limit = REPLY_PAGE_SIZE,
    cursor?: string,
    order: ReplyOrder = 'newest',
  ): Promise<ReplyPage | null> {
    // Validate even when the parent is unavailable. A cursor grants no access.
    if (cursor) decodeReplyCursor(cursor, parentId, order)
    const [parent] = await this.db
      .select({ id: posts.id })
      .from(posts)
      .innerJoin(members, eq(members.id, posts.authorId))
      .where(
        and(
          eq(posts.id, parentId),
          isNull(posts.gistId),
          visibleAuthor(viewerId, sql`${posts.authorId}`, sql`${members.active}`),
          // A circle's thread is wholly inside it: outside it, not even a placeholder (docs/adr/0053).
          circleOpenTo(viewerId, sql`${posts.circleId}`, sql`${posts.authorId}`),
          // A parent the viewer may not see (gone, marked sensitive, or a minor's to someone signed out) is a placeholder that keeps the replies under it in reach.
          or(
            and(live, postAllowed(viewerId, sql`${posts.adultLabel}`, sql`${posts.authorId}`, sql`${posts.circleId}`)),
            sql`exists(select 1 from posts child where child.reply_parent_id = ${posts.id})`,
          ),
        ),
      )
      .limit(1)
    if (!parent) return null
    return this.replyPage(viewerId, parentId, Math.min(REPLY_PAGE_SIZE, Math.max(1, limit)), order, cursor)
  }

  /**
   * One bounded sibling query, followed by live-row hydration inside that statement.
   *
   * Replies by the author of the post they answer come first, then everyone
   * else's; each group is in time order, newest or oldest first. Nothing is
   * ranked. Each group is its own index-ordered read of at most a page, so a
   * page never sorts all of a busy post's replies. A deleted or taken-down reply
   * by the author is a placeholder among everyone else's, so its place does not
   * say whose it was.
   */
  private async replyPage(
    viewerId: string | null,
    parentId: string | null,
    limit: number,
    order: ReplyOrder,
    cursor?: string,
    gist?: string,
  ): Promise<ReplyPage> {
    const scopeId = (parentId ?? gist)!
    const after = cursor ? decodeReplyCursor(cursor, scopeId, order) : null
    const direction = sql.raw(order === 'newest' ? 'desc' : 'asc')
    const beyond = (group: 0 | 1) => {
      if (!after || after.group < group) return sql``
      if (after.group > group) return sql`and false`
      return order === 'newest'
        ? sql`and (p.created_at, p.id) < (${after.timestamp}::timestamptz, ${after.id}::uuid)`
        : sql`and (p.created_at, p.id) > (${after.timestamp}::timestamptz, ${after.id}::uuid)`
    }
    const parentAuthor = parentId ? sql`(select author_id from posts where id = ${parentId})` : sql`(select host_id from gists where id = ${gist})`
    const within = parentId ? sql`p.reply_parent_id = ${parentId}` : sql`(p.reply_parent_id is null and p.gist_id = ${gist})`
    // A reply in a circle the viewer is not in is not even a placeholder (docs/adr/0053).
    const visible = and(
      visibleAuthor(viewerId, sql`p.author_id`, sql`a.active`),
      sql`not ${hiddenFromPlayer(viewerId, sql`p.root_id`, sql`p.author_id`)}`,
      circleOpenTo(viewerId, sql`p.circle_id`, sql`p.author_id`),
    )
    // A reply the viewer may not see (marked sensitive, or a minor's to someone signed out) is a placeholder, like a deleted one.
    const allowed = postAllowed(viewerId, sql`p.adult_label`, sql`p.author_id`, sql`p.circle_id`)
    type ReplyRow = {
      id: string
      reply_parent_id: string | null
      created_at: Date
      grp: 0 | 1
      hidden: boolean
      cursor_timestamp: string
      view: (Omit<PostView, 'images' | 'video' | 'createdAt' | 'authorAvatar' | 'quote' | 'poll' | 'links' | 'linkPreview' | 'moderatorLabel'> & {
        textLinks: TextLink[] | null
        moderatorLabel: string | null
        images: ImageRow[]
        video: VideoRow | null
        createdAt: string
        authorAvatarId: string | null
        quote: QuoteRow | null
        poll: PollRow | null
        linkPreview: LinkPreviewRow | null
      }) | null
    }
    const { rows } = await this.db.execute<ReplyRow>(sql`
      with page as materialized (
        select * from (
          (select p.id, p.reply_parent_id, p.created_at, false as unavailable, false as hidden, 0 as grp
          from posts p join members a on a.id = p.author_id
          where ${within}
            and p.author_id = ${parentAuthor} and p.deleted_at is null and p.removed_at is null and p.hidden_by_host_at is null
            and ${visible} and ${allowed}
            ${beyond(0)}
          order by p.created_at ${direction}, p.id ${direction}
          limit ${limit + 1})
          union all
          (select p.id, p.reply_parent_id, p.created_at,
            p.deleted_at is not null or p.removed_at is not null or p.hidden_by_host_at is not null or not ${allowed} as unavailable,
            p.hidden_by_host_at is not null and p.deleted_at is null and p.removed_at is null as hidden, 1 as grp
          from posts p join members a on a.id = p.author_id
          where ${within}
            and (p.author_id is distinct from ${parentAuthor} or p.deleted_at is not null or p.removed_at is not null or p.hidden_by_host_at is not null
              or not ${allowed})
            -- An erased account's replies are all deleted, so they come only as
            -- placeholders keeping other people's replies under them in reach.
            and (${visible} or (a.deleted_at is not null and ${circleOpenTo(viewerId, sql`p.circle_id`, sql`p.author_id`)}))
            and ((p.deleted_at is null and p.removed_at is null and p.hidden_by_host_at is null and ${allowed})
              or (p.hidden_by_host_at is not null and p.deleted_at is null and p.removed_at is null)
              or exists(select 1 from posts child where child.reply_parent_id = p.id))
            ${beyond(1)}
          order by p.created_at ${direction}, p.id ${direction}
          limit ${limit + 1})
        ) candidates
        order by grp, created_at ${direction}, id ${direction}
        limit ${limit + 1}
      )
      select page.id, page.reply_parent_id, page.created_at, page.grp, page.hidden,
        to_char(page.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as cursor_timestamp,
        case when page.unavailable then null else json_build_object(
          'id', p.id, 'authorId', p.author_id, 'authorHandle', a.handle,
          'authorName', a.display_name, 'authorAvatarId', a.avatar_media_id, 'authorFounder', ${isFounder(sql`p.author_id`)}, 'authorAutomated', ${isAutomated(sql`p.author_id`)},
          'text', p.text, 'textLinks', p.text_links, 'images', ${imagesOf(sql`p.id`)}, 'video', ${videoOf(sql`p.id`)}, 'mentions', ${mentionsOf(viewerId, sql`p.id`)},
          'sensitive', p.adult_label, 'coverMedia', ${coverMediaFor(viewerId, sql`p.adult_label`, sql`p.author_id`)},
          'moderatorLabel', p.moderator_label,
          'hashtags', ${hashtagsOf(sql`p.id`)},
          'linkPreview', ${linkPreviewOf(sql`p.link_url`)},
          'gif', ${gifOf('p')},
          'createdAt', p.created_at, 'replyParentId', p.reply_parent_id, 'replyTo', null,
          -- Only top-level posts can be edited (docs/adr/0059).
          'editedAt', null, 'viewerEdit', null,
          'replyAudience', ${replyAudienceOf(sql`p.id`, sql`p.root_id`)},
          'viewerCanReply', ${canReplyTo(viewerId, sql`p.id`, sql`p.root_id`, sql`p.gist_id`)},
          'poll', ${pollOf(viewerId, sql`p.id`)},
          'likeCount', p.like_count, 'replyCount', p.reply_count, 'repostCount', p.repost_count,
          'hasReplies', p.reply_count > 0 or exists(select 1 from posts child where child.reply_parent_id = p.id),
          'viewerLiked', ${viewerId ? sql`exists(select 1 from likes l where l.post_id = p.id and l.member_id = ${viewerId})` : sql`false`},
          'viewerBookmarked', ${viewerId ? sql`exists(select 1 from bookmarks b where b.post_id = p.id and b.member_id = ${viewerId})` : sql`false`},
          'viewerReposted', ${viewerId ? sql`exists(select 1 from reposts r where r.post_id = p.id and r.member_id = ${viewerId})` : sql`false`},
          'quote', ${quoteOf(viewerId, sql`p.quote_post_id`)},
          -- A reply is never part of a story: updates and first posts are top-level posts.
          'story', null,
          'deleted', false, 'reason', null, 'repostedBy', null,
          'pinnedOnProfile', false, 'pinnedInCommunity', false, 'viewerCanPinInCommunity', false,
          'community', case when c.id is null then null else json_build_object('slug', c.slug, 'name', c.name) end,
          'circle', ${postCircleOf(sql`p.circle_id`)}
        ) end as view
      from page join posts p on p.id = page.id
      join members a on a.id = p.author_id
      left join communities c on c.id = p.community_id and c.active
      order by page.grp, page.created_at ${direction}, page.id ${direction}`)
    const page = rows.slice(0, limit)
    const last = page.at(-1)
    return {
      replies: page.map((row): ThreadReply => {
        if (!row.view) {
          return {
            unavailable: true,
            id: row.id,
            replyParentId: row.reply_parent_id,
            createdAt: row.created_at,
            hasReplies: true,
            ...(row.hidden ? { hiddenByHost: true as const } : {}),
          }
        }
        const { images, video, createdAt, authorAvatarId, quote, poll, linkPreview, textLinks, moderatorLabel: label, ...post } = row.view
        return {
          ...post,
          moderatorLabel: moderatorLabel(label),
          images: toPostImages(images, this.urls),
          video: toPostVideo(video, this.urls),
          links: linksOf(post.text, textLinks),
          linkPreview: toLinkPreview(linkPreview),
          createdAt: new Date(createdAt),
          authorAvatar: avatarPath(authorAvatarId),
          quote: toQuote(quote, this.urls),
          poll: toPoll(poll),
        }
      }),
      cursor: rows.length > limit && last
        ? encodeReplyCursor(scopeId, order, { group: last.grp, timestamp: last.cursor_timestamp, id: last.id })
        : null,
    }
  }

  /**
   * `communitySlug` posts into a community the author has joined. A reply always
   * lands in its parent's community (or none), whatever is asked for. `images`
   * must be the author's own uploads, processed and not on another post. `quote`
   * makes it a quote post of a post the author can currently see. Members named
   * with @handle in `text` are recorded and told (see `recordMentions`), and
   * its #hashtags recorded (see `recordHashtags`). `sensitive` marks it as the
   * author's choice; an author whose Settings mark everything they post (or whose
   * moderator did) gets the mark whatever they ask. `announce` also notifies every
   * member of the community (docs/adr/0029): only on a new top-level post there
   * (NotAnAnnouncementError), only from one of its moderators
   * (NotACommunityModeratorError), and once a day per community
   * (AnnouncementTooSoonError).
   *
   * `circle` posts into one of the author's circles (docs/adr/0053); a reply and a
   * story's update land in their parent's or story's circle whatever is asked. Only
   * someone in the circle now may post there (NOT_IN_CIRCLE). A post in a circle
   * cannot quote or be quoted, nor be in a community; only the circle's members are
   * told about it; it rings no bells and Keke does not answer it; and its pictures
   * and video are kept in the private place.
   */
  async create(
    authorId: string,
    text: string,
    {
      replyTo,
      communitySlug,
      images = [],
      video,
      gif,
      quote,
      poll,
      replyAudience,
      sensitive = false,
      announce = false,
      textLinks: askedLinks = [],
      anyMember = false,
      alongside,
      gist,
      gistAccess,
      storyOf: storyId,
      circle,
    }: {
      replyTo?: string
      communitySlug?: string
      images?: PostImageInput[]
      video?: PostVideoInput
      gif?: GifInput
      quote?: string
      poll?: PollInput
      replyAudience?: ReplyAudience
      sensitive?: boolean
      /** Notify every member of the community it is posted in (docs/adr/0029). */
      announce?: boolean
      /** Links behind words, checked against `text` (checkTextLinks). */
      textLinks?: TextLink[]
      /** Any member may post in the community, joined or not (the ideas board). */
      anyMember?: boolean
      /** More to write in the same transaction, once the post has its ID. */
      alongside?: (tx: Transaction, id: string) => Promise<void>
      gist?: string
      /** With `gist`: whether the `gists` flag is on for a member; left out, it is not checked. */
      gistAccess?: (memberId: string) => boolean
      /** An update to this story (docs/adr/0024): the first post's ID. Only its author adds one. */
      storyOf?: string
      /** A new post in this circle (docs/adr/0053): its ID. */
      circle?: string
    } = {},
  ): Promise<{ id: string; linkUrl: string | null }> {
    let parent: { id: string; authorId: string; rootId: string | null; communityId: string | null; circleId: string | null } | undefined
    let communityId: string | null = null
    let quoted: { id: string; authorId: string } | undefined
    let story: { id: string; communityId: string | null; circleId: string | null; replyAudience: ReplyAudience } | undefined

    if (announce && (replyTo || gist || storyId || !communitySlug)) {
      throw new NotAnAnnouncementError('only a new post in a community can notify its members')
    }

    if (storyId) {
      // An update answers no one, and goes on the author's own live top-level post,
      // which is not itself an update.
      if (replyTo || gist) throw new StoryNotFoundError('an update to a story is not a reply')
      ;[story] = await this.db
        .select({ id: posts.id, communityId: posts.communityId, circleId: posts.circleId, replyAudience: posts.replyAudience })
        .from(posts)
        .where(and(eq(posts.id, storyId), eq(posts.authorId, authorId), topLevel, isNull(posts.storyId), live))
      if (!story) throw new StoryNotFoundError('you can only add updates to your own posts')
      communityId = story.communityId
    }

    if (quote) {
      // The same test as for replying: live, by an active member, no block either way, and seen by the author.
      const [found] = await this.db
        .select({ id: posts.id, authorId: posts.authorId, circleId: posts.circleId })
        .from(posts)
        .innerJoin(members, eq(members.id, posts.authorId))
        .where(
          and(
            eq(posts.id, quote),
            isNull(posts.gistId),
            live,
            eq(members.active, true),
            sql`not ${blockedEitherWay(authorId, sql`"posts"."author_id"`)}`,
            adultContentAllowed(authorId, sql`"posts"."adult_label"`, sql`"posts"."author_id"`),
            circleOpenTo(authorId, sql`"posts"."circle_id"`, sql`"posts"."author_id"`),
          ),
        )
      if (!found) throw new QuotedPostNotFoundError('the post you are quoting is no longer available')
      // A circle's post never leaves it, even for its members (docs/adr/0053).
      if (found.circleId) throw new CircleRefusedError('circle_quote', 'A post in a circle can’t be quoted.')
      quoted = { id: found.id, authorId: found.authorId }
    }

    if (replyTo) {
      // You can only reply to something a reader could currently see.
      ;[parent] = await this.db
        .select({ id: posts.id, authorId: posts.authorId, rootId: posts.rootId, communityId: posts.communityId, circleId: posts.circleId })
        .from(posts)
        .innerJoin(members, eq(members.id, posts.authorId))
        .where(
          and(
            eq(posts.id, replyTo),
            gist ? eq(posts.gistId, gist) : isNull(posts.gistId),
            live,
            eq(members.active, true),
            sql`not ${blockedEitherWay(authorId, sql`"posts"."author_id"`)}`,
            adultContentAllowed(authorId, sql`"posts"."adult_label"`, sql`"posts"."author_id"`),
            // A circle's post is not there for anyone outside it (docs/adr/0053).
            circleOpenTo(authorId, sql`"posts"."circle_id"`, sql`"posts"."author_id"`),
          ),
        )
      if (!parent) throw new ParentNotFoundError('the post you are replying to no longer exists')
      communityId = gist ? null : parent.communityId
    } else if (communitySlug && !gist && !story) {
      const [community] = await this.db
        .select({
          id: communities.id,
          joined: sql<boolean>`exists(select 1 from community_memberships cm where cm.community_id = "communities"."id" and cm.member_id = ${authorId})`,
          mayAnnounce: mayAnnounce(authorId, sql`"communities"."id"`),
        })
        .from(communities)
        // One marked sensitive is not there for anyone who is not an adult (ADR 0020). HeyNaija's
        // automated accounts have no age; what they post there carries the community's mark.
        .where(and(eq(communities.slug, communitySlug), eq(communities.active, true), AUTOMATED_IDS.has(authorId) ? undefined : communityOpenTo(authorId)))
      if (!community) throw new CommunityNotFoundError('no such community')
      // Chess Arena and Game Night (docs/adr/0028): The Arbiter starts the posts; members reply.
      const botOnly = BOT_ONLY[communitySlug]
      if (botOnly && authorId !== botOnly.authorId) throw new NotACommunityMemberError(botOnly.refusal)
      if (!community.joined && !anyMember) throw new NotACommunityMemberError('join the community to post in it')
      if (announce && !community.mayAnnounce) throw new NotACommunityModeratorError("only its moderators can notify a community's members")
      communityId = community.id
    }

    // A reply and a story's update stay in their conversation's circle; a new post goes where it was asked (docs/adr/0053).
    let circleId = parent ? parent.circleId : story ? story.circleId : gist ? null : (circle ?? null)
    // A circle asked for that the conversation is not in is refused, never posted somewhere else.
    const mismatch = () => new CircleRefusedError('circle_mismatch', 'This conversation isn’t in that circle.')
    if (circle && !circleId) throw mismatch()
    if (circleId) {
      if (quote) throw new CircleRefusedError('circle_quote', 'A post in a circle can’t quote another post.')
      if (communityId || (communitySlug && !parent && !story)) {
        throw new CircleRefusedError('circle_community', 'A post in a circle can’t also be in a community.')
      }
    }

    if (sensitive) {
      const [author] = await this.db.execute<{ adult: boolean }>(sql`select ${seesAdultContent(authorId)} as adult`).then((r) => r.rows)
      if (!author?.adult) throw new LabelNotAllowedError('only adults can mark a post sensitive')
    }

    // An update to a story takes the story's reply setting unless it asks for its own.
    const audience = replyAudience ?? story?.replyAudience ?? 'everyone'
    // Asking for the preview card is up to the caller, once the post exists (see `LinksService.request`).
    const { textLinks, linkUrl } = linkedText(text, askedLinks)
    let gistHost: string | null = null
    let askKeke = false
    const created = await this.db.transaction(async (tx) => {
      if (parent) {
        // Locking the root waits out a change to its reply audience, so a reply
        // already in flight cannot slip past a new restriction. Only the root
        // post's row is locked: locking its author's member row too would block
        // every write that refers to them, and deadlock two members replying in
        // each other's conversations. A root that is gone restricts no one.
        const [root] = await tx
          .select({ allowed: canReplyTo(authorId, sql`${posts.id}`, sql`null`, sql`${posts.gistId}`) })
          .from(posts)
          .where(eq(posts.id, parent.rootId ?? parent.id))
          .for('no key update')
        if (root && !root.allowed) throw new ReplyNotAllowedError('the conversation author limited who can reply')
        // A reply further down answers its parent's author too, who may be a minor.
        if (parent.rootId) {
          const [direct] = await tx
            .execute<{ allowed: boolean }>(sql`select ${minorTakesReplyFrom(authorId, sql`${parent.id}::uuid`)} as allowed`)
            .then((r) => r.rows)
          if (!direct?.allowed) throw new ReplyNotAllowedError('the author limited who can reply')
        }
      }
      if (gist) {
        const [locked] = await tx
          .select({ allowed: gistAllowsReply(authorId, sql`${gists.id}`), hostId: gists.hostId })
          .from(gists)
          .where(eq(gists.id, gist))
          .for('share')
        if (!locked) throw new ParentNotFoundError('that Gist no longer exists')
        if (!locked.allowed) throw new ReplyNotAllowedError('the host limited who can reply')
        gistHost = locked.hostId
      }
      // Only someone in the circle now posts in it, a reply or an update included. A new
      // post goes into the circle a merged school's circle counts as now.
      if (circleId) {
        const [member] = await tx
          .execute<{ in: boolean; now: string | null; asked: string | null }>(
            sql`select ${inCircle(authorId, sql`${circleId}::uuid`)} as in, ${circleAsNow(sql`${circleId}::uuid`)} as now,
              ${circle ? circleAsNow(sql`${circle}::uuid`) : sql`null::uuid`} as asked`,
          )
          .then((r) => r.rows)
        if (!member?.in) throw NOT_IN_CIRCLE()
        if (circle && member.asked !== member.now) throw mismatch()
        if (!parent && !story) circleId = member.now
      }
      // An announcement takes the community's one for the day, or is refused: the
      // update lets a single post through when two moderators send at once, and
      // is undone with everything else if the post fails further down.
      if (announce && communityId) {
        const free = sql`${nextAnnouncementAt(sql`${communities.announcedAt}`)} is null`
        const taken = await tx
          .update(communities)
          .set({ announcedAt: sql`now()` })
          .where(and(eq(communities.id, communityId), free))
          .returning({ id: communities.id })
        if (!taken.length) {
          const [wait] = await tx
            .select({ nextAt: nextAnnouncementAt(sql`${communities.announcedAt}`) })
            .from(communities)
            .where(eq(communities.id, communityId))
          throw new AnnouncementTooSoonError(new Date(wait?.nextAt ?? Date.now()))
        }
      }
      // Waits out the community's sensitive mark changing, so the post takes the
      // mark it ends with (CommunitiesService.setSensitive).
      if (communityId) await tx.select({ id: communities.id }).from(communities).where(eq(communities.id, communityId)).for('share')
      const [row] = await tx
        .insert(posts)
        .values({
          authorId,
          text,
          linkUrl,
          textLinks: textLinks.length ? textLinks : null,
          gifProvider: gif?.provider ?? null,
          gifId: gif?.id ?? null,
          gifAlt: gif ? gif.description : null,
          communityId,
          gistId: gist ?? null,
          circleId,
          replyParentId: parent?.id ?? null,
          rootId: parent ? (parent.rootId ?? parent.id) : null,
          quotePostId: quoted?.id ?? null,
          storyId: story?.id ?? null,
          // A minor's conversation is open as far as "following" at most (ADR 0020).
          replyAudience: parent
            ? 'everyone'
            : audience === 'everyone'
              ? sql`case when ${isMinor(authorId)} then 'following' else 'everyone' end`
              : audience,
          // Settings' "mark everything I post" (or a moderator's) wins over the post's own choice,
          // and in a community marked sensitive, a post is marked whatever it asks (ADR 0020).
          adultLabel: sql`coalesce((select m.label_posts from members m where m.id = ${authorId}), ${sensitive ? 'author' : null}::text,
            ${communityId ? communityMark(sql`${communityId}::uuid`) : sql`null`})`,
        })
        .returning({ id: posts.id, adultLabel: posts.adultLabel })
      if (poll) {
        await tx.insert(postPolls).values({ postId: row!.id, multiple: poll.multiple, expiresAt: pollExpiresAt(poll.expiresIn) })
        // `pollInput` already refused options that differ only in case, but the
        // database folds case its own way (to it 'İ' and 'i' are the same letter).
        const added = await tx
          .insert(pollOptions)
          .values(poll.options.map((option, position) => ({ postId: row!.id, position, text: option })))
          .onConflictDoNothing()
          .returning({ id: pollOptions.id })
        if (added.length !== poll.options.length) throw new PollOptionsError('poll options must be different')
      }
      for (const [position, image] of images.entries()) {
        const attached = await tx
          .update(media)
          .set({ postId: row!.id, position, alt: image.alt })
          .where(
            and(
              eq(media.id, image.id),
              eq(media.ownerId, authorId),
              eq(media.kind, 'post_image'),
              eq(media.status, 'ready'),
              isNull(media.postId),
            ),
          )
          .returning({ id: media.id })
        if (attached.length === 0) throw new ImagesNotReadyError('an image is missing, still processing or already used')
      }
      if (video) {
        // Serialise this member's creates so two cannot both count 49 live videos and both pass, then re-check
        // the rules the upload was checked against: the cap, the account's age and any upheld action since.
        // NO KEY UPDATE, not UPDATE: the post insert above already holds FOR KEY SHARE on this row (the author
        // foreign key), and FOR UPDATE conflicts with that, so two creates would deadlock. NO KEY UPDATE
        // conflicts with itself but not with KEY SHARE. Do not move the lock before the insert.
        await tx.select({ id: members.id }).from(members).where(eq(members.id, authorId)).for('no key update')
        await assertVideoEligible(tx, authorId, this.videoCfg)
        const attached = await tx
          .update(media)
          .set({ postId: row!.id, position: 0, alt: video.description })
          .where(
            and(
              eq(media.id, video.id),
              eq(media.ownerId, authorId),
              eq(media.kind, 'post_video'),
              // Only a video the scanner cleared and the worker published: never a held one.
              eq(media.status, 'ready'),
              isNull(media.postId),
            ),
          )
          .returning({ id: media.id })
        if (attached.length === 0) throw new VideoNotReadyError('the video is missing, still processing, held for review or already used')
      }
      await recordHashtags(tx, { id: row!.id, text })
      // A story's followers are told about each update (story_update).
      const followers = story
        ? (await tx.select({ id: storyFollows.memberId }).from(storyFollows).where(eq(storyFollows.storyId, story.id))).map((f) => f.id)
        : []
      // Someone told about this post as a reply, a quote or a story's update is not
      // told again that it mentions them, and only the first few others named are told at all.
      const replyRecipient = parent?.authorId ?? gistHost
      const mentionable = await recordMentions(tx, { id: row!.id, authorId, text })
      // Keke answers a mention in a conversation, never in a Gist or a circle (its text would go to an
      // outside model, docs/adr/0053) and never its own (docs/adr/0030).
      // recordMentions has already left Keke out if either side blocked the other.
      askKeke = !gist && !circleId && authorId !== KEKE_ID && mentionable.includes(KEKE_ID)
      const named = mentionable.filter(
        (id) => id !== replyRecipient && id !== quoted?.authorId && !followers.includes(id),
      )
      // In a Gist, only those who can open it are told; in a circle, only its members (docs/adr/0053).
      const toTell = [...named, ...followers, ...(replyRecipient ? [replyRecipient] : [])]
      const told = gist
        ? new Set(await this.whoOpensGist(tx, gist, toTell, gistAccess))
        : circleId
          ? new Set(await this.whoIsInCircle(tx, circleId, toTell))
          : null
      const mentioned = named.filter((id) => !told || told.has(id)).slice(0, MENTIONS_NOTIFIED_MAX)
      await notify(tx, [
        ...(replyRecipient && (!told || told.has(replyRecipient))
          ? [{ recipientId: replyRecipient, kind: 'reply' as const, actorId: authorId, postId: row!.id }]
          : []),
        // A reply that quotes the post it answers notifies once, as a reply.
        ...(quoted && quoted.authorId !== parent?.authorId
          ? [{ recipientId: quoted.authorId, kind: 'quote' as const, actorId: authorId, postId: row!.id }]
          : []),
        ...mentioned.map((recipientId) => ({ recipientId, kind: 'mention' as const, actorId: authorId, postId: row!.id })),
        ...followers
          .filter((recipientId) => recipientId !== quoted?.authorId && (!told || told.has(recipientId)))
          .map((recipientId) => ({ recipientId, kind: 'story_update' as const, actorId: authorId, postId: row!.id })),
      ])
      // After the mentions, so a member the post names is told that and not both.
      if (announce && communityId) await notifyCommunity(tx, { communityId, actorId: authorId, postId: row!.id })
      await alongside?.(tx, row!.id)
      return { id: row!.id, linkUrl, marked: row!.adultLabel !== null }
    })
    // Its pictures or video were published before it was marked, or before it went into its circle:
    // they move to the private place (ADR 0025, docs/adr/0053).
    if ((created.marked || circleId) && (images.length > 0 || video)) await this.placeMedia(created.id)
    if (askKeke) await this.queueKeke(created.id)
    // A new post or quote rings the bells on its author's profile; a reply, a Gist's comment and a circle's post do not.
    if (!parent && !gist && !circleId) this.ring(authorId, created.id)
    return { id: created.id, linkUrl: created.linkUrl }
  }

  /** Rings the author's bells for a post just saved, without making the post wait. */
  private ring(authorId: string, postId: string): void {
    const rung = this.ringBells(authorId, postId).catch((err: Error) =>
      this.log.warn(`could not ring the bells for post ${postId}: ${err.message}`),
    )
    this.ringing.add(rung)
    void rung.finally(() => this.ringing.delete(rung))
  }

  /** Waits for the bells still being rung: before the process stops, and in tests. */
  async bellsRung(): Promise<void> {
    await Promise.all([...this.ringing])
  }

  /**
   * Tells everyone whose bell is on for `authorId` about their new post
   * (docs/adr/0047), in one statement: each active member who still follows them,
   * neither blocked either way nor muting them, who has not turned new posts off,
   * and, for a minor author, only people the minor follows (ADR 0020). Someone
   * already told about the post (a story they follow, a mention, a quote, an
   * announcement) is not told twice. At most 4 of a member's posts ring in an hour
   * (LIMITS.bellRing); later ones that hour do not. Never emailed: written as
   * settled for email. Returns how many were told.
   */
  async ringBells(authorId: string, postId: string): Promise<number> {
    const author = sql`${authorId}::uuid`
    const [any] = await this.db
      .execute<{ rung: boolean }>(sql`select exists(select 1 from profile_bells pb where pb.author_id = ${author}) as rung`)
      .then((r) => r.rows)
    if (!any?.rung) return 0
    try {
      await this.limits?.hit('bellRing', authorId)
    } catch (err) {
      if (err instanceof HttpException && err.getStatus() === 429) return 0
      throw err
    }
    const { rowCount } = await this.db.execute(sql`
      insert into notifications (recipient_id, kind, actor_id, post_id, email_settled_at)
      select pb.member_id, 'new_post', ${author}, ${postId}::uuid, now()
      from profile_bells pb
      join members m on m.id = pb.member_id and m.active and m.deleted_at is null
      where pb.author_id = ${author}
        and exists(select 1 from follows f where f.follower_id = pb.member_id and f.followee_id = ${author})
        and not exists(select 1 from blocks b where (b.blocker_id = pb.member_id and b.blocked_id = ${author}) or (b.blocker_id = ${author} and b.blocked_id = pb.member_id))
        and not exists(select 1 from mutes mu where mu.muter_id = pb.member_id and mu.muted_id = ${author})
        and not exists(select 1 from notification_opt_outs o where o.member_id = pb.member_id and o.kind = 'new_post')
        and not exists(select 1 from profile_badges ab where ab.member_id = pb.member_id and ab.kind = 'automated')
        and not ${strangerToMinor(sql`pb.member_id`, author)}
        and not exists(select 1 from notifications told where told.post_id = ${postId}::uuid and told.recipient_id = pb.member_id)`)
    return rowCount ?? 0
  }

  /** Which of `ids` are in the circle now (docs/adr/0053): the only ones told about a post in it. */
  private async whoIsInCircle(q: Pick<Db, 'execute'>, circleId: string, ids: string[]): Promise<string[]> {
    const candidates = [...new Set(ids)]
    if (!candidates.length) return []
    const { rows } = await q.execute<{ id: string }>(sql`
      select m.id from unnest(${sql.param(candidates)}::uuid[]) as m(id) where ${inCircle(sql`m.id`, sql`${circleId}::uuid`)}`)
    return rows.map((r) => r.id)
  }

  private async whoOpensGist(q: Pick<Db, 'execute'>, gistId: string, ids: string[], flagAllows: ((memberId: string) => boolean) | undefined): Promise<string[]> {
    const candidates = [...new Set(ids)].filter((id) => !flagAllows || flagAllows(id))
    if (!candidates.length) return []
    const { rows } = await q.execute<{ id: string }>(sql`
      select m.id from unnest(${sql.param(candidates)}::uuid[]) as m(id) where ${memberOpensGist(sql`m.id`, sql`${gistId}::uuid`)}`)
    return rows.map((r) => r.id)
  }

  /**
   * Changes only future replies. Existing replies remain in the conversation. A
   * minor cannot open a conversation to everyone (ReplyAudienceNotAllowedError).
   */
  async setReplyAudience(authorId: string, postId: string, audience: ReplyAudience): Promise<boolean> {
    if (audience === 'everyone') {
      const [author] = await this.db.execute<{ minor: boolean }>(sql`select ${isMinor(authorId)} as minor`).then((r) => r.rows)
      if (author?.minor) throw new ReplyAudienceNotAllowedError('members under 18 cannot open replies to everyone')
    }
    const changed = await this.db
      .update(posts)
      .set({ replyAudience: audience })
      .where(and(
        eq(posts.id, postId),
        eq(posts.authorId, authorId),
        isNull(posts.replyParentId),
        isNull(posts.gistId),
        live,
      ))
      .returning({ id: posts.id })
    return changed.length > 0
  }

  /**
   * Marks one of the author's own live posts sensitive, or takes their own mark
   * off. A moderator's or its community's mark stays: false, as for a post that
   * is not theirs, and in a community marked sensitive taking their own mark off
   * leaves the community's. Only an adult may add the mark (LabelNotAllowedError).
   */
  async setAdultLabel(authorId: string, postId: string, on: boolean): Promise<boolean> {
    if (on) {
      const [author] = await this.db.execute<{ adult: boolean }>(sql`select ${seesAdultContent(authorId)} as adult`).then((r) => r.rows)
      if (!author?.adult) throw new LabelNotAllowedError('only adults can mark a post sensitive')
    }
    const changed = await this.db
      .update(posts)
      .set({ adultLabel: on ? 'author' : communityMark(sql`"posts"."community_id"`) })
      .where(and(
        eq(posts.id, postId),
        eq(posts.authorId, authorId),
        live,
        sql`(${posts.adultLabel} is null or ${posts.adultLabel} = 'author')`,
      ))
      .returning({ id: posts.id })
    // Its pictures and video follow the mark: private while it is on (ADR 0025).
    if (changed.length > 0) await this.placeMedia(postId)
    return changed.length > 0
  }

  /**
   * Asks Keke to answer a post, once it is committed. The post is made already, so a
   * queue that cannot take the job does not fail it: Keke just does not answer.
   */
  private async queueKeke(postId: string): Promise<void> {
    try {
      await this.keke?.answer(postId)
    } catch (err) {
      this.log.warn(`could not ask Keke to answer ${postId}: ${(err as Error).message}`)
    }
  }

  /**
   * Queues moving a post's files to where its mark says. The post has changed
   * already, so a queue that cannot take the job does not fail the request: the
   * hourly sweep moves files whose place and mark disagree.
   */
  private async placeMedia(postId: string): Promise<void> {
    try {
      await this.placement?.placePostMedia(postId)
    } catch (err) {
      this.log.error(`queueing the move of post ${postId}'s media for its sensitive mark failed; the hourly sweep will move it: ${(err as Error).message}`)
    }
  }

  /** Records one immutable ballot. A multiple-choice ballot creates several option rows atomically. */
  async votePoll(memberId: string, postId: string, requestedOptionIds: string[]): Promise<void> {
    const optionIds = [...new Set(requestedOptionIds)]
    if (optionIds.length === 0 || optionIds.length > POLL_OPTIONS_MAX) throw new PollOptionsError('choose at least one poll option')
    await this.db.transaction(async (tx) => {
      // Locking the poll's row makes a member's two ballots sent at once take
      // turns, so the second sees the first below. Only that row: locking the
      // post or its author's member row as well would hold up every write that
      // refers to them, and deadlock two members voting on each other's polls.
      const [poll] = await tx
        .select({ multiple: postPolls.multiple, expiresAt: postPolls.expiresAt })
        .from(postPolls)
        .innerJoin(posts, eq(posts.id, postPolls.postId))
        .innerJoin(members, eq(members.id, posts.authorId))
        .where(and(eq(postPolls.postId, postId), pollReadableBy(memberId)))
        .for('update', { of: postPolls })
      if (!poll) throw new PollNotFoundError('the poll is no longer available')
      if (poll.expiresAt && poll.expiresAt <= new Date()) throw new PollClosedError('the poll has ended')
      if (!poll.multiple && optionIds.length !== 1) throw new PollOptionsError('choose one poll option')

      const valid = await tx
        .select({ id: pollOptions.id })
        .from(pollOptions)
        .where(and(eq(pollOptions.postId, postId), inArray(pollOptions.id, optionIds)))
      if (valid.length !== optionIds.length) throw new PollOptionsError('one of those poll options does not exist')

      const [existing] = await tx
        .select({ optionId: pollVotes.optionId })
        .from(pollVotes)
        .where(and(eq(pollVotes.postId, postId), eq(pollVotes.memberId, memberId)))
        .limit(1)
      if (existing) throw new PollAlreadyVotedError('your vote has already been recorded')
      await tx.insert(pollVotes).values(optionIds.map((optionId) => ({ postId, optionId, memberId })))
    })
  }

  /** Public ballots, one member per row, newest first. A minor's is left out for a signed-out viewer (ADR 0020); the counts keep it. */
  async pollVoters(viewerId: string | null, postId: string, limit: number, cursor?: string): Promise<PollVoterPage | null> {
    const [visible] = await this.db
      .select({ postId: postPolls.postId })
      .from(postPolls)
      .innerJoin(posts, eq(posts.id, postPolls.postId))
      .innerJoin(members, eq(members.id, posts.authorId))
      // Who voted names who is in a circle, so it is for its members now: not its author once they left (docs/adr/0053).
      .where(and(eq(postPolls.postId, postId), pollReadableBy(viewerId), sql`(${posts.circleId} is null or ${viewerId ? inCircle(viewerId, sql`${posts.circleId}`) : sql`false`})`))
    if (!visible) return null
    let before = sql`true`
    if (cursor) {
      const [createdAt, memberId] = decodeExactCursor(cursor)
      before = sql`(pv.created_at, pv.member_id) < (${createdAt}::timestamptz, ${memberId}::uuid)`
    }
    type BallotRow = {
      member_id: string
      handle: string
      display_name: string | null
      avatar_media_id: string | null
      option_ids: string[]
      created_at: Date
      cursor_timestamp: string
    }
    // A ballot's votes are written together and share created_at, so walking
    // poll_votes_ballot_idx newest first finds one page of ballots without
    // reading the rest of the poll; only that page's choices are gathered.
    const { rows } = await this.db.execute<BallotRow>(sql`
      with page as (
        select pv.member_id, pv.created_at
        from poll_votes pv
        where pv.post_id = ${postId} and ${before}
          and exists(select 1 from members voter where voter.id = pv.member_id and voter.active)
          and ${reachesViewer(viewerId, sql`pv.member_id`)}
        group by pv.created_at, pv.member_id
        order by pv.created_at desc, pv.member_id desc
        limit ${limit + 1}
      )
      select page.member_id, m.handle, m.display_name, m.avatar_media_id, page.created_at,
        (select json_agg(v.option_id order by po.position)
          from poll_votes v join poll_options po on po.post_id = v.post_id and po.id = v.option_id
          where v.post_id = ${postId} and v.member_id = page.member_id) as option_ids,
        to_char(page.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as cursor_timestamp
      from page join members m on m.id = page.member_id
      order by page.created_at desc, page.member_id desc`)
    const page = rows.slice(0, limit)
    const last = page.at(-1)
    return {
      voters: page.map((row) => ({
        member: {
          id: row.member_id,
          handle: row.handle,
          displayName: row.display_name,
          avatar: avatarPath(row.avatar_media_id),
        },
        optionIds: row.option_ids,
        createdAt: row.created_at,
      })),
      cursor: rows.length > limit && last ? encodeExactCursor(last.cursor_timestamp, last.member_id) : null,
    }
  }

  /** Soft-deletes the post only if it belongs to `authorId`. */
  async remove(authorId: string, id: string): Promise<boolean> {
    const rows = await this.db
      .update(posts)
      .set({ deletedAt: new Date() })
      .where(and(eq(posts.id, id), eq(posts.authorId, authorId), isNull(posts.deletedAt)))
      .returning({ id: posts.id })
    return rows.length > 0
  }

  /** Idempotent. False if the post is not there to be liked. */
  async like(memberId: string, postId: string): Promise<boolean> {
    const [visible] = await this.select(memberId, eq(posts.id, postId), { limit: 1 })
    if (!visible) return false
    await this.db.insert(likes).values({ memberId, postId }).onConflictDoNothing()
    await notify(this.db, [{ recipientId: visible.authorId, kind: 'like', actorId: memberId, postId }])
    return true
  }

  /** Idempotent. */
  async unlike(memberId: string, postId: string): Promise<void> {
    await this.db.delete(likes).where(and(eq(likes.memberId, memberId), eq(likes.postId, postId)))
  }

  /**
   * Idempotent: reposting again keeps the first repost and its place in feeds.
   * False if the post is not there to be reposted.
   */
  async repost(memberId: string, postId: string): Promise<boolean> {
    const [visible] = await this.select(memberId, eq(posts.id, postId), { limit: 1 })
    if (!visible) return false
    // A circle's post never leaves it, even for its members (docs/adr/0053).
    if (visible.circle) throw new CircleRefusedError('circle_repost', 'A post in a circle can’t be reposted.')
    await this.db.insert(reposts).values({ memberId, postId }).onConflictDoNothing()
    await notify(this.db, [{ recipientId: visible.authorId, kind: 'repost', actorId: memberId, postId }])
    return true
  }

  /** Idempotent. */
  async unrepost(memberId: string, postId: string): Promise<void> {
    await this.db.delete(reposts).where(and(eq(reposts.memberId, memberId), eq(reposts.postId, postId)))
  }

  /** Idempotent. False if the post is not there to be saved. */
  async bookmark(memberId: string, postId: string): Promise<boolean> {
    const [visible] = await this.select(memberId, eq(posts.id, postId), { limit: 1 })
    if (!visible) return false
    await this.db.insert(bookmarks).values({ memberId, postId }).onConflictDoNothing()
    return true
  }

  /** Idempotent. */
  async unbookmark(memberId: string, postId: string): Promise<void> {
    await this.db.delete(bookmarks).where(and(eq(bookmarks.memberId, memberId), eq(bookmarks.postId, postId)))
  }
}
