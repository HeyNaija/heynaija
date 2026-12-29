import { sql } from 'drizzle-orm'
import {
  type AnyPgColumn,
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgSchema,
  pgTable,
  primaryKey,
  real,
  smallint,
  text,
  uniqueIndex,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core'

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' })

export const REPLY_AUDIENCES = ['everyone', 'following', 'mentioned'] as const
export const GIST_REPLY_AUDIENCES = [...REPLY_AUDIENCES, 'off'] as const

// Who marked something sensitive (ADR 0020, the 18+ label): its author, or a
// moderator, whose mark the author cannot take off.
export const ADULT_LABELS = ['author', 'moderator'] as const
// A post's mark can also come from its community: every post in a community
// marked sensitive carries 'community', which only unmarking the community
// takes off, so a post there is never unmarked (ADR 0020, question 8).
export const POST_ADULT_LABELS = [...ADULT_LABELS, 'community'] as const

// A label a moderator puts on a post instead of removing it, shown with the post to
// everyone who can see it (docs/adr/0049). Unlike the sensitive mark it hides nothing.
// unverified_result: "Unverified result: check INEC's IReV", for election figures
// nobody has checked. The words each label shows are the API's (moderator-labels.ts).
export const MODERATOR_LABELS = ['unverified_result'] as const

/**
 * The shapes every GIF provider's name and id must fit (posts_gif_check). Each provider's own
 * id rule (apps/api/src/gifs/registry.ts) is no wider. The id goes into a media URL or a lookup,
 * so nothing that could change a URL's path, query or host fits. 200 leaves room above KLIPY's
 * longest slugs (85 characters seen in 500, with the tag its search adds; migration 0058).
 */
export const GIF_PROVIDER_PATTERN = '^[a-z][a-z0-9]{0,19}$'
export const GIF_ID_PATTERN = '^[A-Za-z0-9_-]{1,200}$'

// A member of the network. `id` is the Ory Kratos identity ID: Kratos owns the
// email, password and sessions; this table holds only what the app itself needs.
export const members = pgTable(
  'members',
  {
    id: uuid('id').primaryKey(),
    // Copy of the Kratos `handle` trait, refreshed whenever the member is seen.
    // Not unique here: Kratos keeps handles unique (the handle is a credential
    // identifier in infra/kratos/identity.schema.json), and this copy can briefly
    // lag a rename, so for a moment two rows can hold the same handle.
    handle: text('handle').notNull(),
    // Inactive members (suspended, deactivated) are filtered out of feeds on read.
    active: boolean('active').notNull().default(true),
    status: text('status'),
    // 'moderator' here means site-wide. Community moderators are on the membership.
    role: text('role', { enum: ['member', 'moderator'] }).notNull().default('member'),
    // The member's current profile photo, if they have set one (see `media`).
    avatarMediaId: uuid('avatar_media_id'),
    // Shown alongside the handle. Optional; the handle stands alone without it.
    displayName: text('display_name'),
    bio: text('bio').notNull().default(''),
    createdAt: ts('created_at').notNull().defaultNow(),
    lastSeenAt: ts('last_seen_at'),
    // When the member finished or skipped the welcome flow (/welcome). Null until
    // then, and the home page sends them there. Migration 0019 set it for everyone
    // who joined before the flow existed, so only newcomers see it.
    onboardedAt: ts('onboarded_at'),
    // Whether notifications are also sent by email (docs/adr/0009). New members
    // start on; migration 0021 turned it off for everyone who joined before email
    // existed, since they were never asked. Turned off in Settings or by the link
    // in any email.
    emailNotifications: boolean('email_notifications').notNull().default(true),
    // When a notification email was last sent to them. The next one waits a while
    // after it, so a steady trickle of activity is not a steady trickle of mail.
    lastNotificationEmailAt: ts('last_notification_email_at'),
    // Weekly highlights (docs/adr/0027): a few conversations from the week, sent
    // once a week to a member who has been away. On until they turn it off, in
    // Settings or by the link in the email. It is not a notification: nothing is
    // written to `notifications` for it.
    weeklyHighlights: boolean('weekly_highlights').notNull().default(true),
    // When the weekly run last dealt with them: sent them highlights, or passed
    // them over (not away, nothing worth sending, nowhere to send it). Null until
    // the first run. One run deals with a member once.
    highlightsSettledAt: ts('highlights_settled_at'),
    // When highlights were last actually sent to them. With `last_seen_at` it says
    // whether they came back afterwards, which is how the feature is judged.
    highlightsSentAt: ts('highlights_sent_at'),
    // The one of their own top-level posts they keep at the top of their profile.
    // Shown only while it is live; a post removed for good takes the pin with it.
    pinnedPostId: uuid('pinned_post_id').references((): AnyPgColumn => posts.id, { onDelete: 'set null' }),
    // Account deletion (docs/adr/0016). Asking for it deactivates the account at
    // once and schedules the erase; cancelling before then clears both. Kept apart
    // from `status`, which reinstating a suspended member clears.
    deletionRequestedAt: ts('deletion_requested_at'),
    deletionScheduledFor: ts('deletion_scheduled_for'),
    // When the erase finished. From then on the row is a blank tombstone, kept so
    // that reports, moderation records and other people's replies still point somewhere.
    deletedAt: ts('deleted_at'),
    // Every post they write from now on is marked sensitive (ADR 0020): their own
    // choice in Settings ('author'), or a moderator's, which they cannot undo.
    labelPosts: text('label_posts', { enum: ADULT_LABELS }),
    // Show the images and video of posts marked sensitive straight away, without
    // the cover. Only ever read for members who count as adults.
    showSensitiveMedia: boolean('show_sensitive_media').notNull().default(false),
    // Whether other members see their games on their profile: the Lichess name,
    // ratings and the game they are playing (docs/adr/0028, 12 December 2026).
    // Off for everyone until they turn it on, in Settings or on the Chess page.
    // Off, others see at most a Challenge button.
    showGamesOnProfile: boolean('show_games_on_profile').notNull().default(false),
  },
  (t) => [
    check('members_label_posts_check', sql.raw(`label_posts in (${ADULT_LABELS.map((value) => `'${value}'`).join(', ')})`)),
    index('members_handle_idx').on(t.handle),
    // Prefix lookups for @mention suggestions; "C" so LIKE 'ad%' can use them.
    index('members_handle_prefix_idx').on(sql`handle collate "C"`).where(sql`active`),
    index('members_name_prefix_idx').on(sql`lower(display_name) collate "C"`).where(sql`active and display_name is not null`),
    // What the erase job looks through: deletions requested and not yet finished.
    index('members_deletion_due_idx')
      .on(t.deletionScheduledFor)
      .where(sql`deletion_scheduled_for is not null and deleted_at is null`),
  ],
)

// A handle a member gave up by renaming. For a while afterwards only they can take
// it back, and /u/<handle> leads to their new one, so old links and mentions do
// not reach someone new (see MembersService.handleHeld). Written by the Kratos
// settings webhook just before the rename is saved; one row per handle, for the
// member who gave it up last.
export const releasedHandles = pgTable('released_handles', {
  handle: text('handle').primaryKey(),
  memberId: uuid('member_id')
    .notNull()
    .references(() => members.id),
  releasedAt: ts('released_at').notNull().defaultNow(),
})

// An uploaded file. The bytes live in object storage; this row tracks who owns it
// and whether it has been checked and processed. Only 'ready' media is ever shown.
export const media = pgTable(
  'media',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => members.id),
    kind: text('kind', { enum: ['avatar', 'post_image', 'community_photo', 'post_video'] }).notNull(),
    // pending: an upload URL was issued. processing: uploaded, waiting for the
    // background job. ready: processed and public. failed: it was not a usable
    // image. deleted: replaced or removed by its owner, or abandoned.
    // quarantined: taken down by a moderator; the files are kept privately.
    // blocked: matched known abuse material; the original is kept privately.
    // Videos only (ADR 0019): uploading is the video's "pending" (a multipart upload
    // is open, see video_details), and rejected is its "failed" for a permanent
    // reason (too long, too large, not a video). A video that no scanner has cleared
    // stays quarantined; it is never made ready by default.
    status: text('status', {
      enum: ['pending', 'uploading', 'processing', 'ready', 'failed', 'rejected', 'deleted', 'quarantined', 'blocked'],
    })
      .notNull()
      .default('pending'),
    // What the browser said it would send; the upload URL only accepts exactly this.
    contentType: text('content_type').notNull(),
    bytes: integer('bytes').notNull(),
    // Dimensions of the largest processed version, so pages can reserve the space.
    width: integer('width'),
    height: integer('height'),
    // A GIF kept as an animated WebP, with a still of its first frame beside it so
    // readers can pause it. False for ordinary images.
    animated: boolean('animated').notNull().default(false),
    // Post images only: the post it belongs to (null until the post is made),
    // its place among that post's images, and its description for screen readers.
    postId: uuid('post_id').references(() => posts.id),
    position: integer('position'),
    alt: text('alt').notNull().default(''),
    // Community photos only: the community the upload was started for, the only
    // one it can become the photo of.
    communityId: uuid('community_id').references(() => communities.id),
    // Post images and videos only (ADR 0025): a ready one's files are in the
    // private bucket under `sensitive/`, served by signed URL, because its post
    // is marked sensitive; false while they are in the public bucket. Where the
    // files are, not where they should be: the post's adult_label says that, and
    // moving them catches this up.
    servedPrivately: boolean('served_privately').notNull().default(false),
    createdAt: ts('created_at').notNull().defaultNow(),
    readyAt: ts('ready_at'),
    // Images only: when its files went to the quarantine (taken down by a moderator,
    // or kept as evidence). They are deleted TAKEN_DOWN_MEDIA_RETENTION_DAYS later
    // (/privacy#keep). Null while not quarantined; one quarantined before this
    // column existed is dated by the first sweep that finds it.
    quarantinedAt: ts('quarantined_at'),
  },
  (t) => [
    index('media_owner_status_idx').on(t.ownerId, t.status),
    index('media_post_idx').on(t.postId),
  ],
)

// A video's own facts, one row per `media` row of kind post_video (ADR 0019 section 7).
// A table of its own so `media` gains no columns and the previous release ignores it.
export const videoDetails = pgTable('video_details', {
  mediaId: uuid('media_id')
    .primaryKey()
    .references(() => media.id, { onDelete: 'cascade' }),
  // The open S3 multipart upload and the part size it was started with, so a reload can resume.
  uploadId: text('upload_id'),
  partSize: integer('part_size'),
  durationMs: integer('duration_ms'),
  // The poster's (and so the video's displayed) size.
  width: integer('width'),
  height: integer('height'),
  fps: real('fps'),
  originalSha256: text('original_sha256'),
  framesScanned: integer('frames_scanned'),
  // Where in the clip the first matching frame was, when the scanner blocked it.
  matchFrameMs: integer('match_frame_ms'),
  // clear, match, or unscanned (no scanner is configured: the video stays quarantined).
  scanResult: text('scan_result', { enum: ['clear', 'match', 'unscanned'] }),
  posterKey: text('poster_key'),
  // Why a video was rejected (a class the uploader may be told) or failed (for the log).
  rejectionReason: text('rejection_reason', { enum: ['too_long', 'too_short', 'too_large', 'too_big_picture', 'not_a_video'] }),
  failureReason: text('failure_reason'),
  attempts: integer('attempts').notNull().default(0),
})

// The MP4s made for one video, one row per height (240, 360, 480).
export const videoRenditions = pgTable(
  'video_renditions',
  {
    mediaId: uuid('media_id')
      .notNull()
      .references(() => media.id, { onDelete: 'cascade' }),
    height: integer('height').notNull(),
    width: integer('width').notNull(),
    bytes: integer('bytes').notNull(),
    bitrateKbps: integer('bitrate_kbps').notNull(),
  },
  (t) => [primaryKey({ columns: [t.mediaId, t.height] })],
)

// What a web address in a post leads to, fetched once and shared by every post
// that links there: the page's title, description and a thumbnail we keep
// ourselves (readers' browsers never contact the linked site). A card is shown
// only when 'ready'. A page that could not be read is 'failed' and tried again
// after an hour, and a 'ready' one is refreshed after a week.
/** A link behind words in a post's text (posts.text_links). */
export type TextLink = { start: number; length: number; url: string }

export const LINK_PREVIEW_KINDS = ['article', 'video', 'image', 'document', 'music', 'podcast', 'product', 'event', 'book', 'profile', 'place', 'post'] as const
export type LinkPreviewKind = (typeof LINK_PREVIEW_KINDS)[number]

export const linkPreviews = pgTable(
  'link_previews',
  {
    url: text('url').primaryKey(),
    status: text('status', { enum: ['pending', 'ready', 'failed'] })
      .notNull()
      .default('pending'),
    title: text('title'),
    description: text('description'),
    siteName: text('site_name'),
    // How the card is drawn: an article (text beside a small picture), a video (its
    // frame above the title), an image (a link straight to a picture, shown whole) or a
    // document (a link straight to a file such as a PDF: its name, kind and size), or
    // what the page says it is: music, a podcast, a product, an event, a book, a
    // profile or a place, each with its own card. A `post` is one on X (docs/adr/0058):
    // its author is the title, their @handle the highlight, its words the description.
    // One that is 'failed' is a post X says is not there, which is not asked for again.
    kind: text('kind', { enum: LINK_PREVIEW_KINDS }).notNull().default('article'),
    // The one fact the card puts forward, as text: a price ("₦330,000"), a date ("Fri 18
    // Dec 2026, 9:00"), an @handle, a running time. Null when there is none.
    highlight: text('highlight'),
    // The thumbnail's file name in the media bucket (links/<imageId>/640.webp) and
    // its size, so the card can reserve its space. Null when the page had no usable image.
    imageId: uuid('image_id'),
    imageWidth: integer('image_width'),
    imageHeight: integer('image_height'),
    // Of a `post` only: when it was posted, and whether it has pictures or a video, which
    // its card says but does not show.
    postedAt: ts('posted_at'),
    hasMedia: boolean('has_media').notNull().default(false),
    requestedAt: ts('requested_at').notNull().defaultNow(),
    fetchedAt: ts('fetched_at'),
  },
  (t) => [index('link_previews_requested_idx').on(t.requestedAt)],
)

// A public interest group. Anyone can read it; members can post into it.
export const communities = pgTable('communities', {
  id: uuid('id').primaryKey().defaultRandom(),
  slug: text('slug').notNull().unique(),
  name: text('name').notNull(),
  description: text('description').notNull(),
  rules: text('rules').notNull().default(''),
  // Inactive communities disappear from lists; their posts stay in members' profiles.
  active: boolean('active').notNull().default(true),
  createdAt: ts('created_at').notNull().defaultNow(),
  // A top-level post in the community its moderators keep at the top: a welcome,
  // or the guidance everyone should read. Shown only while it is live.
  pinnedPostId: uuid('pinned_post_id').references((): AnyPgColumn => posts.id, { onDelete: 'set null' }),
  // The community's square photo (a media row of kind community_photo); null shows the subject icon.
  photoMediaId: uuid('photo_media_id'),
  // Marked sensitive by its moderators or a site moderator (ADR 0020, question 8):
  // only adults see or join it, and every post in it carries the 'community' mark.
  adultOnly: boolean('adult_only').notNull().default(false),
  // When a moderator last notified every member of a new post (docs/adr/0029);
  // the next may go once a day has passed. Null until the first.
  announcedAt: ts('announced_at'),
  // Active members who have joined. Kept by triggers (migration 0062), in the
  // same transaction as the join, leave, suspension or reinstatement that changes
  // it, like posts.like_count, so the list on every page never counts memberships.
  memberCount: integer('member_count').notNull().default(0),
  // Featured by a site moderator on the moderation page: 1 first, up to 5; null
  // when not. Featured communities come first in every list of communities, so
  // first when a new member chooses some, and first beside the feed.
  featuredRank: smallint('featured_rank'),
}, (t) => [uniqueIndex('communities_featured_rank_idx').on(t.featuredRank).where(sql`${t.featuredRank} is not null`)])

export const communityMemberships = pgTable(
  'community_memberships',
  {
    communityId: uuid('community_id')
      .notNull()
      .references(() => communities.id),
    memberId: uuid('member_id')
      .notNull()
      .references(() => members.id),
    role: text('role', { enum: ['member', 'moderator'] }).notNull().default('member'),
    joinedAt: ts('joined_at').notNull().defaultNow(),
    // Whether the member is told when a moderator notifies the whole community
    // (docs/adr/0029). On until they turn it off for this community.
    announcements: boolean('announcements').notNull().default(true),
  },
  (t) => [
    primaryKey({ columns: [t.communityId, t.memberId] }),
    index('community_memberships_member_idx').on(t.memberId),
  ],
)

export const posts = pgTable(
  'posts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    authorId: uuid('author_id')
      .notNull()
      .references(() => members.id),
    text: text('text').notNull(),
    replyParentId: uuid('reply_parent_id'),
    rootId: uuid('root_id'),
    // A quote post: an ordinary post with its own text that embeds another post.
    // No foreign key, like reply_parent_id: a quoted post that is gone, or that the
    // reader may not see, is shown as a placeholder.
    quotePostId: uuid('quote_post_id'),
    // The root post owns the conversation boundary. Replies retain this column's
    // default but inherit the root's value when policy is checked.
    replyAudience: text('reply_audience', { enum: REPLY_AUDIENCES }).notNull().default('everyone'),
    // The first web address in the text, without its #fragment: the one that gets a
    // preview card. Matches link_previews.url; null when the text has no address.
    linkUrl: text('link_url'),
    // Links the author put behind their own words with the Link button ("read this
    // article"): where each sits in the text (UTF-16 offsets, as for mentions) and the
    // address it opens. Readers see the words with the site after them, never the
    // words alone. Null when there are none; addresses written out are found in the text.
    textLinks: jsonb('text_links').$type<TextLink[]>(),
    // A GIF the member picked in their browser from a GIF provider (GIPHY, KLIPY): only
    // the provider's name and its id for the GIF are kept, and readers' browsers load it
    // from that provider. All three null when the post has none; gif_alt is the author's
    // description.
    gifProvider: text('gif_provider'),
    gifId: text('gif_id'),
    gifAlt: text('gif_alt'),
    // At most one community per post. Replies inherit their parent's.
    communityId: uuid('community_id').references(() => communities.id),
    // A reply in a Gist's comment section, inherited by the replies under it. Read only through the Gist's routes.
    gistId: uuid('gist_id').references((): AnyPgColumn => gists.id),
    // Posted in a circle (docs/adr/0053), inherited by the replies under it: only the
    // circle's members and its author see it, it is never recommended, and it cannot
    // be quoted, reposted or pinned. Null for every other post.
    circleId: uuid('circle_id').references((): AnyPgColumn => circles.id),
    createdAt: ts('created_at').notNull().defaultNow(),
    // When its author last changed its words (docs/adr/0059), or null. What it said
    // before is in post_versions.
    editedAt: ts('edited_at'),
    // Marked sensitive (ADR 0020, the 18+ label), with everything attached to it:
    // never shown to anyone who does not count as an adult, and its images and
    // video covered until an adult chooses to see them. Null when unmarked.
    adultLabel: text('adult_label', { enum: POST_ADULT_LABELS }),
    // A moderator's label (docs/adr/0049), one at a time; null when none. It hides
    // nothing, but a labelled post is never recommended. Who added it, and when, is in
    // moderation_actions; only site moderators take it off.
    moderatorLabel: text('moderator_label', { enum: MODERATOR_LABELS }),
    // Soft delete: the row stays for moderation and audit, but leaves every feed.
    deletedAt: ts('deleted_at'),
    // Taken down by a moderator (as opposed to deleted by its author). Reversible.
    removedAt: ts('removed_at'),
    hiddenByHostAt: ts('hidden_by_host_at'),
    // Likes by active members, and direct replies that are live and by active
    // members: what readers see. Kept by triggers (migration 0011), in the same
    // transaction as the like, reply, deletion or suspension that changes them.
    likeCount: integer('like_count').notNull().default(0),
    replyCount: integer('reply_count').notNull().default(0),
    // Reposts by active members, kept the same way (migration 0015). Quotes are
    // posts of their own and are not counted here.
    repostCount: integer('repost_count').notNull().default(0),
    // A story's update (docs/adr/0024): the story's first post. An update is a
    // top-level post of its own, not a reply. No foreign key, like reply_parent_id.
    storyId: uuid('story_id'),
    // On a story's first post: how many live updates it has. Kept by a trigger
    // (migration 0040), with `superseded`, whenever an update is added, deleted,
    // taken down, hidden or restored.
    storyUpdates: integer('story_updates').notNull().default(0),
    // A story shows once in feeds, as its newest live update (or its first post
    // while it has none). Every other post of the story is superseded.
    superseded: boolean('superseded').notNull().default(false),
  },
  (t) => [
    index('posts_created_idx').on(t.createdAt, t.id),
    index('posts_author_created_idx').on(t.authorId, t.createdAt),
    index('posts_reply_parent_created_idx').on(t.replyParentId, t.createdAt, t.id),
    index('posts_community_created_idx').on(t.communityId, t.createdAt),
    index('posts_quote_idx').on(t.quotePostId).where(sql`quote_post_id is not null`),
    index('posts_gist_created_idx').on(t.gistId, t.createdAt, t.id).where(sql`gist_id is not null`),
    index('posts_story_created_idx').on(t.storyId, t.createdAt, t.id).where(sql`story_id is not null`),
    // A circle's posts, newest first; the rest of the site's posts are not in it.
    index('posts_circle_created_idx').on(t.circleId, t.createdAt, t.id).where(sql`circle_id is not null`),
    check('posts_circle_check', sql`${t.circleId} is null or (${t.communityId} is null and ${t.gistId} is null and ${t.quotePostId} is null)`),
    // The labelled posts list on the moderation page (docs/adr/0049): few rows, read by label.
    index('posts_moderator_label_idx').on(t.moderatorLabel, t.createdAt, t.id).where(sql`moderator_label is not null`),
    // The sitemap's posts, by key (apps/api/src/sitemap, ADR 0045): top-level, live
    // and unmarked. Holding only those, a page of the sitemap reads its own rows in
    // order, however many posts and members there are.
    index('posts_sitemap_idx')
      .on(t.createdAt, t.id)
      .where(sql`reply_parent_id is null and gist_id is null and deleted_at is null and removed_at is null and hidden_by_host_at is null and adult_label is null`),
    check('posts_gist_reply_check', sql`${t.gistId} is null or ${t.quotePostId} is null`),
    check('posts_reply_audience_check', sql.raw(`reply_audience in (${REPLY_AUDIENCES.map((value) => `'${value}'`).join(', ')})`)),
    check('posts_adult_label_check', sql.raw(`adult_label in (${POST_ADULT_LABELS.map((value) => `'${value}'`).join(', ')})`)),
    check('posts_moderator_label_check', sql.raw(`moderator_label in (${MODERATOR_LABELS.map((value) => `'${value}'`).join(', ')})`)),
    check(
      'posts_gif_check',
      sql.raw(
        `(gif_provider is null) = (gif_id is null) and (gif_alt is null or gif_id is not null) and (gif_provider is null or (gif_provider ~ '${GIF_PROVIDER_PATTERN}' and gif_id ~ '${GIF_ID_PATTERN}'))`,
      ),
    ),
    // Full-text search. 'simple' (no stemming) suits mixed English, Pidgin and names.
    index('posts_text_search_idx').using('gin', sql`to_tsvector('simple', ${t.text})`),
  ],
)

// What a post said before its author edited it (docs/adr/0059): one row for each time
// its words were replaced, readable by anyone who can read the post. `number` is 1 for
// the post as first published; the words it has now are on the post itself. Pictures,
// video and a GIF stay as they were posted, so they are not here.
export const postVersions = pgTable(
  'post_versions',
  {
    postId: uuid('post_id')
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    number: integer('number').notNull(),
    text: text('text').notNull(),
    textLinks: jsonb('text_links').$type<TextLink[]>(),
    publishedAt: ts('published_at').notNull(),
    replacedAt: ts('replaced_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.postId, t.number] })],
)

// An informal social poll attached to one post. This is deliberately separate
// from governance ballots: it has no eligibility, quorum or binding effect.
export const postPolls = pgTable(
  'post_polls',
  {
    postId: uuid('post_id')
      .primaryKey()
      .references(() => posts.id, { onDelete: 'cascade' }),
    multiple: boolean('multiple').notNull().default(false),
    // Null means the creator explicitly chose "never". New polls default to a
    // seven-day expiry in application policy, where the requested preset lives.
    expiresAt: ts('expires_at'),
    createdAt: ts('created_at').notNull().defaultNow(),
    // Active members who have voted, and on each option below the active members
    // who chose it. Kept by triggers (migration 0028), in the same transaction as
    // the ballot or suspension that changes them, like posts.like_count.
    voterCount: integer('voter_count').notNull().default(0),
  },
  (t) => [check('post_polls_expiry_check', sql`${t.expiresAt} is null or ${t.expiresAt} > ${t.createdAt}`)],
)

export const pollOptions = pgTable(
  'poll_options',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    postId: uuid('post_id')
      .notNull()
      .references(() => postPolls.postId, { onDelete: 'cascade' }),
    position: integer('position').notNull(),
    text: text('text').notNull(),
    voteCount: integer('vote_count').notNull().default(0),
  },
  (t) => [
    uniqueIndex('poll_options_post_position_idx').on(t.postId, t.position),
    uniqueIndex('poll_options_post_text_idx').on(t.postId, sql`lower(${t.text})`),
    unique('poll_options_post_id_unique').on(t.postId, t.id),
    check('poll_options_position_check', sql`${t.position} between 0 and 9`),
    // Application policy counts 80 graphemes; this wider database ceiling only
    // guards pathological input because one visible grapheme may use many code points.
    check('poll_options_text_check', sql`char_length(${t.text}) between 1 and 1280`),
  ],
)

// Votes are public. One row is one selected option; a multiple-choice ballot has
// several rows with the same post/member, written in one statement, so they share
// created_at. PostsService locks the poll row before accepting the member's one
// immutable ballot.
export const pollVotes = pgTable(
  'poll_votes',
  {
    postId: uuid('post_id').notNull(),
    optionId: uuid('option_id').notNull(),
    memberId: uuid('member_id')
      .notNull()
      .references(() => members.id),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.postId, t.memberId, t.optionId] }),
    foreignKey({ columns: [t.postId, t.optionId], foreignColumns: [pollOptions.postId, pollOptions.id] }).onDelete('cascade'),
    index('poll_votes_option_idx').on(t.postId, t.optionId),
    index('poll_votes_member_idx').on(t.memberId, t.createdAt),
    // The public voter list, newest ballot first, a page at a time.
    index('poll_votes_ballot_idx').on(t.postId, t.createdAt, t.memberId),
  ],
)

// A member named with @handle in a post, reply or quote, written with the post
// (posts are never edited). Stored by member ID, so the mention keeps leading to
// the same person after they rename, while the text keeps the handle as written.
// `start` and `length` say where that @handle is in the text, in UTF-16 code
// units as JavaScript counts them, so a reader's app can link exactly that span.
export const postMentions = pgTable(
  'post_mentions',
  {
    postId: uuid('post_id')
      .notNull()
      .references(() => posts.id),
    memberId: uuid('member_id')
      .notNull()
      .references(() => members.id),
    start: integer('start').notNull(),
    length: integer('length').notNull(),
  },
  (t) => [primaryKey({ columns: [t.postId, t.start] }), index('post_mentions_member_idx').on(t.memberId)],
)

// A #hashtag in a post, reply or quote, written with the post. `tag` is the key
// every spelling shares (#EndSARS and #endsars are one topic): the letters after
// the #, composed (NFC) and in lower case. `start` and `length` say where it is
// in the text, in UTF-16 code units, as for mentions. Posts from before hashtags
// were recorded have no rows, so their #words stay plain text.
export const postHashtags = pgTable(
  'post_hashtags',
  {
    postId: uuid('post_id')
      .notNull()
      .references(() => posts.id),
    tag: text('tag').notNull(),
    start: integer('start').notNull(),
    length: integer('length').notNull(),
  },
  (t) => [primaryKey({ columns: [t.postId, t.start] }), index('post_hashtags_tag_idx').on(t.tag, t.postId)],
)

export const likes = pgTable(
  'likes',
  {
    memberId: uuid('member_id')
      .notNull()
      .references(() => members.id),
    postId: uuid('post_id')
      .notNull()
      .references(() => posts.id),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.postId, t.memberId] }),
    index('likes_member_idx').on(t.memberId),
    // The likes made since a moment: Discover's shared ranking counts a post's
    // likes up to its moment as like_count less these (ADR 0014).
    index('likes_created_idx').on(t.createdAt),
  ],
)

// Sharing someone's post, as it is, with the people who follow you. It shows in
// their Following feed and on your profile at the time you reposted it; whether
// it still shows (the post deleted, either member blocked or muted) is decided
// when it is read.
export const reposts = pgTable(
  'reposts',
  {
    memberId: uuid('member_id')
      .notNull()
      .references(() => members.id),
    postId: uuid('post_id')
      .notNull()
      .references(() => posts.id),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.memberId, t.postId] }),
    // A post's reposts in time order: "has anyone you follow reposted this since?"
    // is answered from the index alone, even for a post with thousands of reposts.
    index('reposts_post_created_idx').on(t.postId, t.createdAt, t.memberId),
    // A few members' reposts are read from here (a profile, a light follower)...
    index('reposts_member_created_idx').on(t.memberId, t.createdAt),
    // ...and the newest reposts site-wide from here, for someone who follows
    // many accounts: a Following page is found near the top.
    index('reposts_created_idx').on(t.createdAt, t.postId, t.memberId),
  ],
)

// Private to the member: nobody else can see what you saved.
export const bookmarks = pgTable(
  'bookmarks',
  {
    memberId: uuid('member_id')
      .notNull()
      .references(() => members.id),
    postId: uuid('post_id')
      .notNull()
      .references(() => posts.id),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.memberId, t.postId] })],
)

export const follows = pgTable(
  'follows',
  {
    followerId: uuid('follower_id')
      .notNull()
      .references(() => members.id),
    followeeId: uuid('followee_id')
      .notNull()
      .references(() => members.id),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.followerId, t.followeeId] }),
    // A member's followers and the people they follow, newest first, a page at a
    // time (the lists on a profile): each walks its index from where the last page
    // stopped, however many there are. The first also finds a member's followers.
    index('follows_followee_created_idx').on(t.followeeId, t.createdAt, t.followerId),
    index('follows_follower_created_idx').on(t.followerId, t.createdAt, t.followeeId),
  ],
)

// A member's bell on someone else's profile (docs/adr/0047): each new post of
// theirs becomes a notification. Only someone who follows them may ring it, and
// unfollowing or a block either way takes it away. Nobody else is ever told who
// has it on. The key finds everyone to tell about one member's post.
export const profileBells = pgTable(
  'profile_bells',
  {
    // Whose posts ring.
    authorId: uuid('author_id')
      .notNull()
      .references(() => members.id),
    // Who is told.
    memberId: uuid('member_id')
      .notNull()
      .references(() => members.id),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.authorId, t.memberId] }),
    // A member's own bells: their data export, and erasing their account.
    index('profile_bells_member_idx').on(t.memberId),
  ],
)

// A member following a story (docs/adr/0024): told about each new update. Nothing
// to do with following its author. How many follow is public; who is not.
export const storyFollows = pgTable(
  'story_follows',
  {
    storyId: uuid('story_id')
      .notNull()
      .references(() => posts.id),
    memberId: uuid('member_id')
      .notNull()
      .references(() => members.id),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.storyId, t.memberId] }),
    index('story_follows_member_idx').on(t.memberId),
  ],
)

// Blocking is mutual invisibility: neither side sees the other's posts, and the
// blocked member cannot follow, reply to or like the blocker.
export const blocks = pgTable(
  'blocks',
  {
    blockerId: uuid('blocker_id')
      .notNull()
      .references(() => members.id),
    blockedId: uuid('blocked_id')
      .notNull()
      .references(() => members.id),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.blockerId, t.blockedId] }), index('blocks_blocked_idx').on(t.blockedId)],
)

// Muting is one-sided and silent: the muter stops seeing the muted member's posts.
export const mutes = pgTable(
  'mutes',
  {
    muterId: uuid('muter_id')
      .notNull()
      .references(() => members.id),
    mutedId: uuid('muted_id')
      .notNull()
      .references(() => members.id),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.muterId, t.mutedId] })],
)

// needs_label: sensitive content that is not marked as sensitive (ADR 0020).
// child_safety: child sexual abuse or exploitation (the /child-safety standards).
// false_election_info: breaks rule 7 on /rules (elections); first in the queue around polling days.
export const REPORT_REASONS = [
  'spam',
  'harassment',
  'hate',
  'scam',
  'child_safety',
  'illegal',
  'needs_label',
  'false_election_info',
  'other',
  'appeal',
] as const

/**
 * Reasons that need a person soon: they alert whoever handles safety, come
 * first in the moderation queue, and hide a reported post's video at once.
 */
export const URGENT_REPORT_REASONS = ['child_safety', 'illegal'] as const

// A report about a post, an account, a Gist or a community's photo. An appeal is a report a suspended member
// files about themselves (reason 'appeal'), so it lands in the same queue. A
// report with no reporter was filed by the upload scanner, not by a person. A
// report about none of these is a safety concern a member sent from Settings
// (Report a safety concern): only its reason and details say what it is about.
export const reports = pgTable(
  'reports',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    reporterId: uuid('reporter_id').references(() => members.id),
    postId: uuid('post_id').references(() => posts.id),
    memberId: uuid('member_id').references(() => members.id),
    // A community photo report: the community, and the photo reported (a replaced
    // photo is a different thing, so reports do not carry over to it).
    communityId: uuid('community_id').references(() => communities.id),
    photoMediaId: uuid('photo_media_id'),
    // A report about a Gist (docs/adr/0017): who was in it is in gist_report_participants.
    gistId: uuid('gist_id').references(() => gists.id),
    // A report about a school on Find your set (docs/adr/0052): its names, places or details.
    orgId: uuid('org_id').references((): AnyPgColumn => orgs.id),
    reason: text('reason', { enum: REPORT_REASONS }).notNull(),
    details: text('details').notNull().default(''),
    status: text('status', { enum: ['open', 'actioned', 'dismissed'] }).notNull().default('open'),
    createdAt: ts('created_at').notNull().defaultNow(),
    resolvedAt: ts('resolved_at'),
    resolvedBy: uuid('resolved_by').references(() => members.id),
  },
  (t) => [index('reports_status_created_idx').on(t.status, t.createdAt)],
)

export const MODERATION_ACTIONS = [
  'remove_post',
  'restore_post',
  'suspend_member',
  'reinstate_member',
  'dismiss_report',
  'remove_avatar',
  'clear_profile',
  'remove_community_photo',
  // A site moderator made a new community from the moderation page.
  'create_community',
  // A site moderator put a community among the featured ones, or moved it there, or took it off.
  'feature_community',
  'unfeature_community',
  'grant_community_moderator',
  'revoke_community_moderator',
  'end_gist',
  // Marking a post sensitive, and taking a moderator's mark off again (ADR 0020).
  'label_post',
  'unlabel_post',
  // Adding a moderator's label to a post (docs/adr/0049), and taking it off again.
  'label_unverified',
  'unlabel_unverified',
  // Closing a safety concern (Settings) once it has been dealt with: it names nothing to act on here.
  'close_report',
  // The Promise Book, from /mod: a site moderator posted an entry or an update as @promisebook (the
  // post), or closed or opened replies on every Promise Book post at once (the note says how many).
  'promise_book_entry',
  'promise_book_update',
  'promise_book_close_replies',
  'promise_book_open_replies',
  // Find your set (docs/adr/0052): a site moderator locked or unlocked a school's details, or undid a change to it at once.
  'lock_school',
  'unlock_school',
  'undo_school_change',
] as const

// Append-only record of every moderator decision: who did what, to what, and why.
export const moderationActions = pgTable(
  'moderation_actions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    actorId: uuid('actor_id')
      .notNull()
      .references(() => members.id),
    action: text('action', { enum: MODERATION_ACTIONS }).notNull(),
    postId: uuid('post_id').references(() => posts.id),
    memberId: uuid('member_id').references(() => members.id),
    reportId: uuid('report_id').references(() => reports.id),
    // Ending a reported Gist: the Gist concerned.
    gistId: uuid('gist_id').references(() => gists.id),
    // Role changes: the community concerned.
    communityId: uuid('community_id').references(() => communities.id),
    // Locking a school, or undoing a change to it (docs/adr/0052): the school concerned.
    orgId: uuid('org_id').references((): AnyPgColumn => orgs.id),
    note: text('note').notNull().default(''),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('moderation_actions_created_idx').on(t.createdAt)],
)

export const NOTIFICATION_KINDS = [
  'reply',
  'like',
  'repost',
  'quote',
  'mention',
  'follow',
  'post_removed',
  'post_restored',
  'report_resolved',
  'account_reinstated',
  'avatar_removed',
  'profile_cleared',
  'moderator_granted',
  'moderator_revoked',
  // An idea you sent or voted for changed status; detail is the new status.
  'idea_status',
  // The moderators marked your post sensitive (ADR 0020).
  'post_labelled',
  // A moderator labelled your post as an unverified result (docs/adr/0049).
  'post_unverified',
  // A story you follow has a new update; post is the update.
  'story_update',
  // Another member challenged you to a chess game (docs/adr/0028); challenge_id is the challenge.
  'chess_challenge',
  // Your chess challenge was accepted and the game has begun; game_id is the game.
  'chess_game_started',
  // A moderator notified every member of a community you joined about a new
  // post in it (docs/adr/0029); post is that post.
  'community_announcement',
  // How the morning's draft of Keke's daily news went (docs/adr/0030), to every site
  // moderator; detail is the draft's status: waiting, too_few, failed or over_budget.
  'keke_news',
  // A member whose bell you rang posted (docs/adr/0047); post is the new post.
  // Never emailed: the Notifications tab and push only.
  'new_post',
  // A scheduled Gist you asked to be reminded of (docs/adr/0017); gist_id is the Gist,
  // the actor its host, and detail what happened: started, moved, cancelled or missed.
  // Never emailed: a digest comes too late for a Gist that has started.
  'gist_reminder',
] as const

// Something that happened to a member: a reply, like, repost, quote, mention or follow by
// someone else, or a moderation decision about their post, account or report. Rows are written
// when it happens; whether one is still shown (the actor blocked, the post
// deleted, the like taken back) is decided when it is read.
export const notifications = pgTable(
  'notifications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    recipientId: uuid('recipient_id')
      .notNull()
      .references(() => members.id),
    kind: text('kind', { enum: NOTIFICATION_KINDS }).notNull(),
    // Who did it. Null for moderation decisions, which come from "the moderators".
    actorId: uuid('actor_id').references(() => members.id),
    // reply: the reply. like, repost: the post liked or reposted. quote: the quote
    // post (not the post it quotes). mention: the post that mentions the recipient.
    // Moderation: the post decided on.
    postId: uuid('post_id').references(() => posts.id),
    // report_resolved about an account: that account.
    subjectId: uuid('subject_id').references(() => members.id),
    // moderator_granted / moderator_revoked, community_announcement: the community.
    communityId: uuid('community_id').references(() => communities.id),
    // report_resolved: 'actioned' or 'dismissed'. post_removed: the report reason.
    detail: text('detail'),
    // chess_challenge: the challenge. Goes with it when it is deleted.
    challengeId: uuid('challenge_id').references((): AnyPgColumn => chessChallenges.id, { onDelete: 'cascade' }),
    // chess_game_started: the game. Goes with it when it is deleted.
    gameId: text('game_id').references((): AnyPgColumn => chessGames.id, { onDelete: 'cascade' }),
    // gist_reminder: the Gist. Goes with it when it is deleted.
    gistId: uuid('gist_id').references((): AnyPgColumn => gists.id, { onDelete: 'cascade' }),
    createdAt: ts('created_at').notNull().defaultNow(),
    readAt: ts('read_at'),
    // Null until the email side has dealt with it: sent in a digest, or passed
    // over (read in the app first, email off, nothing left to show, too old).
    // Migration 0021 set it for everything that happened before email existed.
    emailSettledAt: ts('email_settled_at'),
    // Null until the push side has dealt with it (docs/adr/0011): pushed, or
    // passed over (read first, no device to push to, too old). Email waits for
    // this. Migration 0022 set it for everything that happened before push existed.
    pushSettledAt: ts('push_settled_at'),
    // When at least one of the member's devices took it as a push notification.
    // What has been pushed is not emailed as well.
    pushedAt: ts('pushed_at'),
  },
  (t) => [
    index('notifications_recipient_created_idx').on(t.recipientId, t.createdAt),
    // What the email job looks through: only what is still waiting, which is a
    // few minutes' worth.
    index('notifications_email_pending_idx')
      .on(t.recipientId, t.createdAt)
      .where(sql`email_settled_at is null`),
    // The same for the push job, which has seconds' worth.
    index('notifications_push_pending_idx')
      .on(t.recipientId, t.createdAt)
      .where(sql`push_settled_at is null`),
    // Deleting a post or a member must find the notifications pointing at it;
    // without these each delete scanned the whole table.
    index('notifications_actor_idx').on(t.actorId),
    index('notifications_post_idx').on(t.postId),
    // Liking, unliking and liking again (or reposting, or following again) notifies once.
    uniqueIndex('notifications_like_once_idx')
      .on(t.recipientId, t.actorId, t.postId)
      .where(sql`kind = 'like'`),
    uniqueIndex('notifications_repost_once_idx')
      .on(t.recipientId, t.actorId, t.postId)
      .where(sql`kind = 'repost'`),
    uniqueIndex('notifications_quote_once_idx')
      .on(t.recipientId, t.actorId, t.postId)
      .where(sql`kind = 'quote'`),
    uniqueIndex('notifications_mention_once_idx')
      .on(t.recipientId, t.actorId, t.postId)
      .where(sql`kind = 'mention'`),
    uniqueIndex('notifications_follow_once_idx')
      .on(t.recipientId, t.actorId)
      .where(sql`kind = 'follow'`),
    // One notification per chess challenge, and deleting a challenge finds its notification.
    uniqueIndex('notifications_challenge_once_idx')
      .on(t.challengeId)
      .where(sql`kind = 'chess_challenge'`),
    uniqueIndex('notifications_game_started_once_idx')
      .on(t.gameId)
      .where(sql`kind = 'chess_game_started'`),
    // A Gist's start, cancelling or no-show tells each member once; deleting a Gist finds its notifications.
    uniqueIndex('notifications_gist_once_idx')
      .on(t.gistId, t.recipientId, t.detail)
      .where(sql`kind = 'gist_reminder' and detail <> 'moved'`),
    index('notifications_gist_idx')
      .on(t.gistId)
      .where(sql`gist_id is not null`),
  ],
)

// The kinds of notification a member may turn off: other members' activity.
// Moderation and account notices are not optional; members are always told
// about decisions that affect them.
export const OPTIONAL_NOTIFICATION_KINDS = [
  'reply',
  'like',
  'repost',
  'quote',
  'mention',
  'follow',
  'story_update',
  'chess_challenge',
  'chess_game_started',
  'community_announcement',
  'new_post',
] as const satisfies readonly (typeof NOTIFICATION_KINDS)[number][]

// A kind of notification a member has turned off. Everything is on until they
// turn it off, so only what is off is stored. The check keeps the other kinds
// out whatever writes here.
export const notificationOptOuts = pgTable(
  'notification_opt_outs',
  {
    memberId: uuid('member_id')
      .notNull()
      .references(() => members.id),
    kind: text('kind', { enum: OPTIONAL_NOTIFICATION_KINDS }).notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.memberId, t.kind] }),
    check(
      'notification_opt_outs_kind_check',
      sql.raw(`kind in (${OPTIONAL_NOTIFICATION_KINDS.map((k) => `'${k}'`).join(', ')})`),
    ),
  ],
)

// A browser that agreed to show a member's notifications as push notifications
// (docs/adr/0011): the address its push service (Google, Mozilla, Apple or
// Microsoft) gave it, and the keys that encrypt what is sent there. One row per
// browser: when someone else signs in on it and turns push on, the row moves to
// them. Signing out deletes it.
export const pushSubscriptions = pgTable(
  'push_subscriptions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    memberId: uuid('member_id')
      .notNull()
      .references(() => members.id),
    endpoint: text('endpoint').notNull(),
    // The browser's public key (P-256, base64url) and its 16-byte auth secret.
    p256dh: text('p256dh').notNull(),
    auth: text('auth').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
    // When its push service last accepted a notification for it.
    lastPushedAt: ts('last_pushed_at'),
  },
  (t) => [uniqueIndex('push_subscriptions_endpoint_idx').on(t.endpoint), index('push_subscriptions_member_idx').on(t.memberId)],
)

// The push services the apps register with: Firebase Cloud Messaging for the
// Android app (docs/adr/0023), and Apple's (APNs) for the iOS app (docs/adr/0026),
// whose tokens belong to its production or its development (sandbox) service.
export const PUSH_DEVICE_SERVICES = ['fcm', 'apns', 'apns_sandbox'] as const
export type PushDeviceService = (typeof PUSH_DEVICE_SERVICES)[number]

// An installation of the Android or iOS app that shows a member's notifications
// (docs/adr/0023): the token its push service gave it, and the key the app made
// that encrypts what is sent there, so that the push service cannot read it. One
// row per installation: whoever signs in on it next takes the row, and signing out
// deletes it. Kept apart from browsers' subscriptions, whose keys work differently.
export const pushDevices = pgTable(
  'push_devices',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    memberId: uuid('member_id')
      .notNull()
      .references(() => members.id),
    service: text('service').$type<PushDeviceService>().notNull(),
    token: text('token').notNull(),
    // AES-256-GCM, 32 bytes in base64url.
    key: text('key').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
    // When its push service last accepted a notification for it.
    lastPushedAt: ts('last_pushed_at'),
  },
  (t) => [
    uniqueIndex('push_devices_token_idx').on(t.service, t.token),
    index('push_devices_member_idx').on(t.memberId),
    check('push_devices_service_check', sql.raw(`service in (${PUSH_DEVICE_SERVICES.map((value) => `'${value}'`).join(', ')})`)),
  ],
)

// Sign in with Apple's refresh token for a member who signed in with Apple in the
// iOS app (docs/adr/0026). Kept only to revoke it when the account is erased, as
// Apple requires; it is useless without HeyNaija's Apple key. One per member: a
// later sign-in replaces it.
export const appleTokens = pgTable('apple_tokens', {
  memberId: uuid('member_id')
    .primaryKey()
    .references(() => members.id),
  refreshToken: text('refresh_token').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
})

// Signup is invite-only. Only the SHA-256 of a code is stored.
export const invites = pgTable('invites', {
  codeHash: text('code_hash').primaryKey(),
  note: text('note'),
  maxUses: integer('max_uses').notNull().default(1),
  usedCount: integer('used_count').notNull().default(0),
  expiresAt: ts('expires_at'),
  disabledAt: ts('disabled_at'),
  createdAt: ts('created_at').notNull().defaultNow(),
})

// One row per account created with an invite. An identity is only accepted as a
// member if it has a row here, so this table is what enforces invite-only signup.
export const inviteRedemptions = pgTable('invite_redemptions', {
  identityId: uuid('identity_id').primaryKey(),
  codeHash: text('code_hash')
    .notNull()
    .references(() => invites.codeHash),
  createdAt: ts('created_at').notNull().defaultNow(),
})

// ---------------------------------------------------------------------------
// Find your set (docs/adr/0050): schools members add themselves, with where and
// when they were there, so that later they can find the people from their years.
// The tables are called orgs so NYSC batches, workplaces and clubs can join on
// them later; only schools are open today. A school is one thing over time: each
// of its names and each of its places carries the years it was true, so a school
// that was renamed, moved or closed is still one school.
// ---------------------------------------------------------------------------
// primary_school is "Nursery and primary school": one kind, since many are both (docs/adr/0056).
export const ORG_KINDS = ['primary_school', 'secondary_school', 'university', 'polytechnic', 'college_of_education'] as const
// Whether the school still runs: open, closed (closed_year says when, if known),
// or unknown because whoever added it did not know.
export const ORG_OPERATING = ['open', 'closed', 'unknown'] as const
// Who can find a member at a school: nobody (only_me, the default), people whose
// years overlap with theirs (years), or everyone who added the school (org).
export const ORG_FINDABLE = ['only_me', 'years', 'org'] as const

const oneOf = (column: string, values: readonly string[]) => sql.raw(`${column} in (${values.map((v) => `'${v}'`).join(', ')})`)

export const orgs = pgTable(
  'orgs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // In the school's address, /schools/<slug>; never changes once made.
    slug: text('slug').notNull().unique(),
    kind: text('kind', { enum: ORG_KINDS }).notNull(),
    operating: text('operating', { enum: ORG_OPERATING }).notNull().default('unknown'),
    openedYear: smallint('opened_year'),
    closedYear: smallint('closed_year'),
    // Who added it; null once they erase their account. The limit on new schools
    // (3 in 30 days) counts these.
    createdBy: uuid('created_by').references(() => members.id),
    createdAt: ts('created_at').notNull().defaultNow(),
    // Site moderators locked its details (docs/adr/0052): no changes or merges until they unlock it.
    lockedAt: ts('locked_at'),
    // Found to be the same school as another and merged into it (docs/adr/0052). It
    // is kept, so a member can say "This isn't my school" and bring it back, and its
    // address leads to the school it joined.
    mergedInto: uuid('merged_into').references((): AnyPgColumn => orgs.id),
    mergedAt: ts('merged_at'),
    // The entry of a public list the team imported (docs/adr/0054), as "<list>:<key>",
    // such as "universities:university-of-ibadan". Running the import again skips it,
    // even after members renamed or merged the school. Null for schools members added.
    seedKey: text('seed_key'),
  },
  (t) => [
    uniqueIndex('orgs_seed_key_idx').on(t.seedKey),
    check('orgs_kind_check', oneOf('kind', ORG_KINDS)),
    check('orgs_merged_check', sql.raw('(merged_into is null) = (merged_at is null) and merged_into is distinct from id')),
    index('orgs_merged_into_idx').on(t.mergedInto).where(sql`${t.mergedInto} is not null`),
    check('orgs_operating_check', oneOf('operating', ORG_OPERATING)),
    check('orgs_closed_year_check', sql.raw(`closed_year is null or operating = 'closed'`)),
    check('orgs_years_check', sql.raw('opened_year is null or closed_year is null or opened_year <= closed_year')),
    index('orgs_created_by_idx').on(t.createdBy, t.createdAt),
  ],
)

// A school's names: what it was called and when, and short forms ("Unilag",
// "FGCE") that search finds it by but that are never shown as its name.
export const orgNames = pgTable(
  'org_names',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id),
    name: text('name').notNull(),
    // The name as search compares it (apps/api/src/schools/school-names.ts): lower
    // case, short forms written out ("SDA" as "seventh day adventist"), no punctuation.
    searchName: text('search_name').notNull(),
    shortForm: boolean('short_form').notNull().default(false),
    // The years the name was used; either may be unknown. A short form has none.
    fromYear: smallint('from_year'),
    toYear: smallint('to_year'),
    createdBy: uuid('created_by').references(() => members.id),
    createdAt: ts('created_at').notNull().defaultNow(),
    // A copy a merge made (docs/adr/0052): the school it came from, and the name it
    // copies there, so undoing the merge takes it away again.
    mergedFrom: uuid('merged_from').references((): AnyPgColumn => orgs.id),
    copyOf: uuid('copy_of'),
  },
  (t) => [
    index('org_names_org_idx').on(t.orgId),
    index('org_names_merged_from_idx').on(t.mergedFrom).where(sql`${t.mergedFrom} is not null`),
    // Names spelt a little differently still match (pg_trgm, turned on by migration 0072).
    index('org_names_search_idx').using('gin', t.searchName.op('gin_trgm_ops')),
    index('org_names_created_by_idx').on(t.createdBy),
    check('org_names_years_check', sql.raw('from_year is null or to_year is null or from_year <= to_year')),
    check('org_names_short_form_check', sql.raw('not short_form or (from_year is null and to_year is null)')),
  ],
)

// Where a school was, and when. In Nigeria: state and LGA (slugs from
// apps/api/src/schools/nigeria-places.ts), town and an optional landmark; abroad,
// the country and the city in `town`.
export const orgSites = pgTable(
  'org_sites',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id),
    // ISO 3166-1 alpha-2, e.g. NG or GB.
    country: text('country').notNull().default('NG'),
    state: text('state'),
    lga: text('lga'),
    town: text('town').notNull(),
    landmark: text('landmark'),
    fromYear: smallint('from_year'),
    toYear: smallint('to_year'),
    createdBy: uuid('created_by').references(() => members.id),
    createdAt: ts('created_at').notNull().defaultNow(),
    // A copy a merge made (docs/adr/0052), as for names.
    mergedFrom: uuid('merged_from').references((): AnyPgColumn => orgs.id),
    copyOf: uuid('copy_of'),
  },
  (t) => [
    index('org_sites_org_idx').on(t.orgId),
    index('org_sites_merged_from_idx').on(t.mergedFrom).where(sql`${t.mergedFrom} is not null`),
    // Search narrows by place first.
    index('org_sites_place_idx').on(t.country, t.state, t.lga),
    index('org_sites_created_by_idx').on(t.createdBy),
    // A Nigerian place has a state; a place abroad has neither state nor LGA.
    check('org_sites_state_check', sql.raw(`(country = 'NG') = (state is not null) and (lga is null or state is not null)`)),
    check('org_sites_years_check', sql.raw('from_year is null or to_year is null or from_year <= to_year')),
  ],
)

// A school a member went to, their years there, and who may find them by it.
// Private by default: only_me shows them to nobody. Only adults may add schools.
export const memberOrgs = pgTable(
  'member_orgs',
  {
    memberId: uuid('member_id')
      .notNull()
      .references(() => members.id),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id),
    // Which of its places, when it had more than one in their years.
    siteId: uuid('site_id').references(() => orgSites.id),
    startYear: smallint('start_year').notNull(),
    // The year they finished; or, with left_early, the year they left.
    endYear: smallint('end_year').notNull(),
    leftEarly: boolean('left_early').notNull().default(false),
    // The set they belong to there, named by the year it finished ("the 2009 set"),
    // when they picked one (docs/adr/0051, picking your set): the class they were in
    // when they left early, or the set they count as theirs after repeating a class.
    // Null: the year they finished, or no set if they left early (setYearOf).
    setYear: smallint('set_year'),
    // A second set they were in there, after repeating a class or an extra year:
    // never the same as their set, at most 2 years from it, and only with one.
    otherSetYear: smallint('other_set_year'),
    findable: text('findable', { enum: ORG_FINDABLE }).notNull().default('only_me'),
    // Shown under their bio on their profile; off until they turn it on.
    onProfile: boolean('on_profile').notNull().default(false),
    createdAt: ts('created_at').notNull().defaultNow(),
    // Moved here when the school they added was merged into this one (docs/adr/0052):
    // that school, so "This isn't my school" can take them back to it.
    mergedFrom: uuid('merged_from').references((): AnyPgColumn => orgs.id),
    // Who is who (docs/adr/0051): the name they went by there (a maiden name or a
    // nickname), and their class or house, or course or department. Optional. Shown
    // only to people who can see them at this school, in its lists.
    knownAs: text('known_as'),
    classOrCourse: text('class_or_course'),
    // How often their years may change (so nobody steps through a school's years
    // to see who was there) is counted with the rate limits, by member and school,
    // so removing a school and adding it again counts too (LIMITS.schoolYears).
  },
  (t) => [
    primaryKey({ columns: [t.memberId, t.orgId] }),
    // Everyone at a school by the year they finished, and around it.
    index('member_orgs_org_years_idx').on(t.orgId, t.endYear, t.startYear),
    check('member_orgs_years_check', sql.raw('start_year <= end_year')),
    check('member_orgs_findable_check', oneOf('findable', ORG_FINDABLE)),
  ],
)

// "I don't know this person" (docs/adr/0051): a member hides someone from their
// lists of people at one school. Nobody else is told who said it. When enough
// different members say it about one person at one school, site moderators get a
// report (with no reporter) to look at the claim.
export const orgUnknowns = pgTable(
  'org_unknowns',
  {
    // Who said it.
    memberId: uuid('member_id')
      .notNull()
      .references(() => members.id),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id),
    // Whom they do not know.
    otherId: uuid('other_id')
      .notNull()
      .references(() => members.id),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.memberId, t.orgId, t.otherId] }),
    // How many have said it about one person at one school, and erasing that person.
    index('org_unknowns_other_idx').on(t.otherId, t.orgId),
  ],
)

// Members correct the list (docs/adr/0052). What a change is about: one of a
// school's names, one of its places, its details (kind, opened, open or closed),
// or a merge with another school.
export const ORG_CHANGE_WHATS = ['name', 'site', 'details', 'merge'] as const
// waiting: for answers. live: made. lapsed: never made (lapse_reason says why).
// withdrawn: by the member who suggested it. undone: made, then undone by a later change.
export const ORG_CHANGE_STATUSES = ['waiting', 'live', 'lapsed', 'withdrawn', 'undone'] as const
// expired: 14 days without enough answers. outdated: what it changes was changed
// first. locked: site moderators locked the school. merged: the school was merged away.
// refused: more members said no than yes when it was decided.
export const ORG_CHANGE_LAPSES = ['expired', 'outdated', 'locked', 'merged', 'refused'] as const

// A change members suggested to a school, kept for good as its history.
export const orgChanges = pgTable(
  'org_changes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id),
    // A merge: the school it is the same as, which keeps its address.
    otherOrgId: uuid('other_org_id').references(() => orgs.id),
    what: text('what', { enum: ORG_CHANGE_WHATS }).notNull(),
    // The name or place changed (its id); none for the details or a merge.
    targetId: uuid('target_id'),
    // The name, place or details before and after, as the API keeps them. No
    // `before` adds one; no `after` removes one. A merge keeps what it copied and moved.
    before: jsonb('before'),
    after: jsonb('after'),
    // An undo: the change it undoes.
    undoes: uuid('undoes').references((): AnyPgColumn => orgChanges.id),
    // Who suggested it; null once they erase their account. Shown to site moderators only.
    proposedBy: uuid('proposed_by').references(() => members.id),
    // A site moderator's Undo now: live at once, written to the moderation log.
    byModerator: boolean('by_moderator').notNull().default(false),
    status: text('status', { enum: ORG_CHANGE_STATUSES }).notNull().default('waiting'),
    lapseReason: text('lapse_reason', { enum: ORG_CHANGE_LAPSES }),
    createdAt: ts('created_at').notNull().defaultNow(),
    decidedAt: ts('decided_at'),
  },
  (t) => [
    index('org_changes_org_idx').on(t.orgId, t.createdAt),
    index('org_changes_other_org_idx').on(t.otherOrgId).where(sql`${t.otherOrgId} is not null`),
    // The hourly pass over what is waiting.
    index('org_changes_waiting_idx').on(t.createdAt).where(sql`${t.status} = 'waiting'`),
    index('org_changes_proposed_by_idx').on(t.proposedBy, t.createdAt),
    // One change at a time waits for each name, place, or the details.
    uniqueIndex('org_changes_one_waiting_idx')
      .on(t.orgId, t.what, sql`coalesce(${t.targetId}, '00000000-0000-0000-0000-000000000000'::uuid)`)
      .where(sql`${t.status} = 'waiting' and ${t.what} <> 'merge'`),
    check('org_changes_what_check', oneOf('what', ORG_CHANGE_WHATS)),
    check('org_changes_status_check', oneOf('status', ORG_CHANGE_STATUSES)),
    check('org_changes_lapse_reason_check', oneOf('lapse_reason', ORG_CHANGE_LAPSES)),
    check('org_changes_lapsed_check', sql.raw(`(lapse_reason is null) = (status <> 'lapsed')`)),
    check('org_changes_merge_check', sql.raw(`(what = 'merge') = (other_org_id is not null) and other_org_id is distinct from org_id`)),
    check('org_changes_decided_check', sql.raw(`(status = 'waiting') = (decided_at is null)`)),
  ],
)

// A member's answer to a change: yes or no. For a merge, `side` is which of the two
// schools they answer for.
export const orgChangeVotes = pgTable(
  'org_change_votes',
  {
    changeId: uuid('change_id')
      .notNull()
      .references(() => orgChanges.id),
    memberId: uuid('member_id')
      .notNull()
      .references(() => members.id),
    side: uuid('side')
      .notNull()
      .references(() => orgs.id),
    yes: boolean('yes').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.changeId, t.memberId] }), index('org_change_votes_member_idx').on(t.memberId)],
)

// Circles (docs/adr/0053): a private space for the people who were at one school
// at the same time. 'set' is everyone who finished in `year` (the 2009 set);
// 'all_years' is everyone from the school who chose "Anyone from this school".
export const CIRCLE_KINDS = ['set', 'all_years'] as const

// Who is in a circle is never stored: it is worked out from member_orgs each time
// (apps/api/src/circles/circle-access.ts), so adding a school, changing years or
// "Who can find you here", removing it, a merge and "This isn't my school" all
// take effect at once and nothing can drift. A row is made the first time a
// member's circles are listed or posted to, to give posts something to point at.
export const circles = pgTable(
  'circles',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id),
    kind: text('kind', { enum: CIRCLE_KINDS }).notNull(),
    // The year the set finished; null for all years.
    year: smallint('year'),
    // Set while its school is merged into another (docs/adr/0052, 0053): the same
    // circle at the school that stays, which this one's posts and choices now count
    // as. Its posts keep pointing here, so undoing the merge gives them back.
    mergedInto: uuid('merged_into').references((): AnyPgColumn => circles.id),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    check('circles_kind_check', oneOf('kind', CIRCLE_KINDS)),
    check('circles_year_check', sql.raw(`(kind = 'set') = (year is not null)`)),
    check('circles_merged_check', sql.raw('merged_into is distinct from id')),
    index('circles_merged_into_idx').on(t.mergedInto).where(sql`merged_into is not null`),
    uniqueIndex('circles_set_idx').on(t.orgId, t.year).where(sql`kind = 'set'`),
    uniqueIndex('circles_all_years_idx').on(t.orgId).where(sql`kind = 'all_years'`),
  ],
)

// A member's own choices about one of their circles. No row means the defaults:
// in it (while their school says so) and its posts in their Following feed.
export const circleChoices = pgTable(
  'circle_choices',
  {
    circleId: uuid('circle_id')
      .notNull()
      .references(() => circles.id),
    memberId: uuid('member_id')
      .notNull()
      .references(() => members.id),
    // "Leave this circle": out of it, whatever their school says, until "Join again".
    leftAt: ts('left_at'),
    // "Show in my Following feed": on until they turn it off.
    inFollowing: boolean('in_following').notNull().default(true),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.circleId, t.memberId] }), index('circle_choices_member_idx').on(t.memberId)],
)

// ---------------------------------------------------------------------------
// Identity, age and governance (ADRs 0005 and 0006). Groundwork only: identity
// verification, voting membership and binding votes are switched off, and the
// API refuses to start if anyone tries to switch them on (apps/api/src/env.ts).
//
// What would reveal something about a person beyond their public profile lives
// in its own Postgres schema, `restricted`, so that before verification opens it
// can get its own database role, encrypted storage and separate admin access.
// Ordinary reads (profiles, posts, feeds, search) never join it; the public
// badge has its own table below. Never store a raw NIN, a plain hash of one, a
// legal name or a provider's raw response anywhere, nor a date of birth outside
// age_assurances.birth_date.
// ---------------------------------------------------------------------------
export const restricted = pgSchema('restricted')

// Age is its own thing, separate from having an account, from identity
// verification and from voting membership (ADR 0006). Each row is one statement
// about how old an account holder is, and how we know it. Never an age or a
// document; a date of birth only as the member gave it (ADR 0020, section 1). An
// account with no live row with a date has an unknown age, which never counts as
// an adult, and is asked for its date. The status a feature acts on is worked out
// from these rows by ageStatus() in apps/api/src/governance/age.ts: from the date
// of birth, on the day, wherever a row has one.
export const AGE_BANDS = ['under_18', '18_plus'] as const

// self_declared: the person said so (their date of birth, on /join or when asked
// later; or the "I am 18 or older" box before that, which no longer counts).
// moderator_review: a moderator decided it, e.g. under the mistaken-age process
// in the rules (not built). identity_provider: an age result from an identity
// check such as NINAuth. age_assurance_provider: an age check that is not an
// identity check (not chosen or built). The last two count as verified.
export const AGE_ASSURANCE_METHODS = ['self_declared', 'moderator_review', 'identity_provider', 'age_assurance_provider'] as const

export const ageAssurances = restricted.table(
  'age_assurances',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // The Kratos identity, which becomes members.id. No foreign key: the signup
    // webhook writes the first row before the members row exists.
    memberId: uuid('member_id').notNull(),
    // From a date of birth, the band it gave on the day it was given; the rules
    // work it out from the date again on every check.
    band: text('band', { enum: AGE_BANDS }).notNull(),
    method: text('method', { enum: AGE_ASSURANCE_METHODS }).notNull(),
    // identity_provider: the verification the result came from, so revoking that
    // verification withdraws this too.
    verificationId: uuid('verification_id').references(() => identityVerifications.id),
    // moderator_review: who decided. Null when the member or a provider did.
    recordedBy: uuid('recorded_by'),
    // Not written any more: an age from a date of birth is worked out on the day,
    // so it needs no date to check again (ADR 0020, section 1).
    reviewAfter: ts('review_after'),
    // The date of birth the member gave, on /join or when asked later (ADR 0020,
    // section 1), or a correction made through support. Seen only by the member
    // (Settings, the data export): never logged, never public. Null for the old
    // "18 or older" box and for an ID check's yes-or-no answer.
    birthDate: date('birth_date', { mode: 'string' }),
    assuredAt: ts('assured_at').notNull().defaultNow(),
    // Set when the statement stops counting: its source was revoked, consent was
    // withdrawn, or a moderator decision was overturned on appeal. Kept as history.
    withdrawnAt: ts('withdrawn_at'),
  },
  (t) => [
    index('age_assurances_member_idx').on(t.memberId, t.assuredAt),
    // One standing self-declaration per account.
    uniqueIndex('age_assurances_one_declaration_idx')
      .on(t.memberId)
      .where(sql`method = 'self_declared' and withdrawn_at is null`),
  ],
)

export const VERIFICATION_STATUSES = ['pending', 'verified', 'rejected', 'expired', 'revoked'] as const

// One row per attempt to verify a member's identity with a provider (NINAuth).
// A member has at most one live (pending or verified) row; older ones are kept,
// marked expired, revoked or rejected, as the record of what happened.
export const identityVerifications = restricted.table(
  'identity_verifications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    memberId: uuid('member_id')
      .notNull()
      .references(() => members.id),
    // Which provider answered, e.g. 'ninauth'.
    provider: text('provider').notNull(),
    status: text('status', { enum: VERIFICATION_STATUSES }).notNull(),
    // A keyed HMAC of the provider's pseudonymous identifier for the person, so
    // one person cannot verify two accounts. Null when the provider gives no
    // stable identifier, and then formal voting stays blocked for this member.
    // Requires provider confirmation that such an identifier exists.
    personKey: text('person_key'),
    // An age result from the same check, if any, is kept in age_assurances: who
    // someone is and how old they are are separate questions.
    // The wording the member agreed to, and when.
    consentVersion: text('consent_version').notNull(),
    consentedAt: ts('consented_at').notNull(),
    verifiedAt: ts('verified_at'),
    expiresAt: ts('expires_at'),
    // A person on the team checked this verification before any public badge.
    reviewedAt: ts('reviewed_at'),
    reviewedBy: uuid('reviewed_by').references(() => members.id),
    revokedAt: ts('revoked_at'),
    // A short code (duplicate_person, superseded, member_withdrew, fraud, ...),
    // never text from the provider.
    outcome: text('outcome'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('identity_verifications_member_idx').on(t.memberId, t.createdAt),
    uniqueIndex('identity_verifications_live_member_idx')
      .on(t.memberId)
      .where(sql`status in ('pending', 'verified')`),
    // One verified account per person, per provider.
    uniqueIndex('identity_verifications_person_idx')
      .on(t.provider, t.personKey)
      .where(sql`status = 'verified' and person_key is not null`),
  ],
)

export const GOVERNANCE_MEMBERSHIP_STATUSES = ['pending', 'active', 'suspended', 'resigned'] as const

// A platform user's voluntary online voting participation, NOT the legal
// association register. 'resigned' means online opt-out, not legal resignation.
// Formal legal admission needs its own reviewed register before activation.
// A member's explicit opt-in to voting membership. Separate from identity
// verification on purpose: verifying never makes anyone a voting member. Whether
// they may vote is worked out on read from this row, their verification and the
// rules (apps/api/src/governance/rules.ts). Never shown publicly.
export const governanceMemberships = restricted.table('governance_memberships', {
  memberId: uuid('member_id')
    .primaryKey()
    .references(() => members.id),
  status: text('status', { enum: GOVERNANCE_MEMBERSHIP_STATUSES }).notNull(),
  optedInAt: ts('opted_in_at').notNull(),
  // The governing documents they accepted, e.g. 'constitution-0.3'.
  documentsVersion: text('documents_version').notNull(),
  statusChangedAt: ts('status_changed_at').notNull().defaultNow(),
  suspendedUntil: ts('suspended_until'),
  // Shown to the member and to reviewers of their appeal, never in public.
  suspensionReason: text('suspension_reason'),
})

export const GOVERNANCE_AUDIT_EVENTS = [
  'age_declared',
  'age_recorded',
  'age_withdrawn',
  // A member already here gave a date of birth under MINIMUM_AGE, and their
  // account was suspended until a moderator looks (ADR 0020, section 1).
  'age_below_minimum',
  'verification_recorded',
  'verification_rejected',
  'verification_reviewed',
  'verification_revoked',
  'badge_shown',
  'badge_hidden',
  'membership_opted_in',
  'membership_resigned',
  'membership_suspended',
  'membership_reinstated',
] as const

// Append-only trail of every change to the tables above: who (null when the
// system or the provider did it), what, to whom, and a short reason code. No
// free text and nothing from the provider, so the trail itself leaks nothing.
export const governanceAuditLog = restricted.table(
  'governance_audit_log',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    subjectId: uuid('subject_id').notNull(),
    actorId: uuid('actor_id'),
    event: text('event', { enum: GOVERNANCE_AUDIT_EVENTS }).notNull(),
    reason: text('reason'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('governance_audit_log_subject_idx').on(t.subjectId, t.createdAt)],
)

// The green identity tick, and Founder: one of the people who founded HeyNaija,
// given by hand with `pnpm founder:grant` and kept for good (it says nothing about identity).
// Automated: an account run by HeyNaija itself, not a person (The Arbiter, docs/adr/0028).
export const PROFILE_BADGES = ['nin_identity_verified', 'founder', 'automated'] as const

// Badges shown on public profiles and next to authors' names. A tick row exists
// only while the tick may be shown and its owner chose to show it; the API also
// hides the tick while NIN verification is switched off. Profiles read this
// table, never `restricted`.
export const profileBadges = pgTable(
  'profile_badges',
  {
    memberId: uuid('member_id')
      .notNull()
      .references(() => members.id),
    kind: text('kind', { enum: PROFILE_BADGES }).notNull(),
    grantedAt: ts('granted_at').notNull().defaultNow(),
    // Copied from the verification, so an expired badge disappears on read.
    expiresAt: ts('expires_at'),
  },
  (t) => [primaryKey({ columns: [t.memberId, t.kind] })],
)

export const IDEA_KINDS = ['idea', 'problem'] as const
// Under review until Building HeyNaija's moderators decide. Not now and duplicate
// close an idea with a public reason; shipped closes it as done.
export const IDEA_STATUSES = ['under_review', 'planned', 'in_progress', 'shipped', 'not_now', 'duplicate'] as const

// An idea for HeyNaija, or a problem with it, sent to the board (/ideas, ADR
// 0015). It is an ordinary post in Building HeyNaija, whose first line is the
// title; this row holds what the board adds to it.
export const ideas = pgTable(
  'ideas',
  {
    postId: uuid('post_id')
      .primaryKey()
      .references(() => posts.id),
    kind: text('kind', { enum: IDEA_KINDS }).notNull(),
    title: text('title').notNull(),
    status: text('status', { enum: IDEA_STATUSES }).notNull().default('under_review'),
    // Said in public: why it is not now, or a note with any other status.
    statusReason: text('status_reason'),
    // A duplicate's original. Its votes moved there when it was marked.
    duplicateOf: uuid('duplicate_of').references(() => posts.id),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('ideas_status_created_idx').on(t.status, t.createdAt),
    check('ideas_kind_check', sql.raw(`kind in (${IDEA_KINDS.map((k) => `'${k}'`).join(', ')})`)),
    check('ideas_status_check', sql.raw(`status in (${IDEA_STATUSES.map((s) => `'${s}'`).join(', ')})`)),
    check('ideas_duplicate_check', sql`(status = 'duplicate') = (duplicate_of is not null) and duplicate_of is distinct from post_id`),
  ],
)

// A member's vote for an idea: one each, and separate from likes. Counted when
// read, from active members only.
export const ideaVotes = pgTable(
  'idea_votes',
  {
    postId: uuid('post_id')
      .notNull()
      .references(() => ideas.postId),
    memberId: uuid('member_id')
      .notNull()
      .references(() => members.id),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.postId, t.memberId] }), index('idea_votes_member_idx').on(t.memberId)],
)

// Every status an idea has had, and which moderator set it: the timeline on its
// page. The first row is its sending, with no moderator.
export const ideaStatusChanges = pgTable(
  'idea_status_changes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    postId: uuid('post_id')
      .notNull()
      .references(() => ideas.postId),
    status: text('status', { enum: IDEA_STATUSES }).notNull(),
    reason: text('reason'),
    moderatorId: uuid('moderator_id').references(() => members.id),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('idea_status_changes_post_idx').on(t.postId, t.createdAt)],
)

// Where a problem happened, as the reporter's browser said when they sent it.
// Private: only the reporter and Building HeyNaija's moderators see it.
export const problemDetails = pgTable('problem_details', {
  postId: uuid('post_id')
    .primaryKey()
    .references(() => ideas.postId),
  page: text('page'),
  browser: text('browser'),
  appVersion: text('app_version'),
})

export const PRIVACY_REQUEST_KINDS = ['deletion', 'access', 'correction', 'objection', 'other'] as const
export const PRIVACY_REQUEST_CHANNELS = ['self_service', 'email'] as const
// received: logged, not yet acted on. verifying: waiting for the person to show
// the account is theirs. in_progress: being acted on, such as a deletion waiting
// for its erase. The other three close the request.
export const PRIVACY_REQUEST_STATUSES = ['received', 'verifying', 'in_progress', 'completed', 'cancelled', 'refused'] as const
const CLOSED_PRIVACY_REQUEST_STATUSES = ['completed', 'cancelled', 'refused'] as const satisfies readonly (typeof PRIVACY_REQUEST_STATUSES)[number][]

const inList = (values: readonly string[]) => values.map((v) => `'${v}'`).join(', ')

// Every request someone makes about their data (docs/adr/0016): to delete their
// account, see or correct what HeyNaija holds, or object to its use, from
// Settings or by email. The record that each was answered in time. Operators only.
export const privacyRequests = pgTable(
  'privacy_requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // Whose account it is about. Null while none is known to match, such as an
    // email from an address nobody signs in with.
    memberId: uuid('member_id').references(() => members.id),
    kind: text('kind', { enum: PRIVACY_REQUEST_KINDS }).notNull(),
    channel: text('channel', { enum: PRIVACY_REQUEST_CHANNELS }).notNull(),
    status: text('status', { enum: PRIVACY_REQUEST_STATUSES }).notNull().default('received'),
    receivedAt: ts('received_at').notNull().defaultNow(),
    // When the answer is due: PRIVACY_REQUEST_DUE_DAYS after it came in.
    dueBy: ts('due_by').notNull(),
    // When it was closed, whichever way: set exactly when the status is one that closes it.
    closedAt: ts('closed_at'),
    // The operator who handled it. Null for what a member did themselves in Settings.
    handledBy: uuid('handled_by').references(() => members.id),
    // Private to operators, and as little as will do (docs/governance/counsel-log.md, C-09).
    notes: text('notes').notNull().default(''),
  },
  (t) => [
    // Open requests by due date, for the overdue check and the operator's list.
    index('privacy_requests_status_due_idx').on(t.status, t.dueBy),
    check('privacy_requests_kind_check', sql.raw(`kind in (${inList(PRIVACY_REQUEST_KINDS)})`)),
    check('privacy_requests_channel_check', sql.raw(`channel in (${inList(PRIVACY_REQUEST_CHANNELS)})`)),
    check('privacy_requests_status_check', sql.raw(`status in (${inList(PRIVACY_REQUEST_STATUSES)})`)),
    check(
      'privacy_requests_closed_check',
      sql.raw(`(status in (${inList(CLOSED_PRIVACY_REQUEST_STATUSES)})) = (closed_at is not null)`),
    ),
  ],
)

export const GIST_STATUSES = ['scheduled', 'live', 'ended'] as const
export const GIST_ROLES = ['host', 'cohost', 'speaker', 'listener'] as const

// A live audio room (docs/adr/0017, section 4a). One LiveKit room per Gist; the
// room's name is this id. A Gist with a community is community-only, one
// without is open to any eligible member. Ended Gists keep their row, no audio.
export const gists = pgTable(
  'gists',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    hostId: uuid('host_id')
      .notNull()
      .references(() => members.id),
    communityId: uuid('community_id').references(() => communities.id),
    title: text('title').notNull(),
    status: text('status', { enum: GIST_STATUSES }).notNull().default('live'),
    scheduledFor: ts('scheduled_for'),
    startedAt: ts('started_at'),
    endedAt: ts('ended_at'),
    peakListeners: integer('peak_listeners').notNull().default(0),
    // Host controls: no new listeners, a lower listener cap for this Gist, and
    // whether listeners may ask to speak.
    locked: boolean('locked').notNull().default(false),
    listenerCap: integer('listener_cap'),
    requestsOpen: boolean('requests_open').notNull().default(true),
    replyAudience: text('reply_audience', { enum: GIST_REPLY_AUDIENCES }).notNull().default('everyone'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    check('gists_reply_audience_check', sql.raw(`reply_audience in (${GIST_REPLY_AUDIENCES.map((value) => `'${value}'`).join(', ')})`)),
    // One live Gist per host, enforced here so two racing requests cannot make two.
    uniqueIndex('gists_one_live_per_host_idx')
      .on(t.hostId)
      .where(sql`status = 'live'`),
    index('gists_status_idx').on(t.status, t.startedAt),
    // Coming up, and the job that ends a scheduled Gist nobody started.
    index('gists_scheduled_idx')
      .on(t.scheduledFor)
      .where(sql`status = 'scheduled'`),
    check('gists_status_check', sql.raw(`status in (${GIST_STATUSES.map((value) => `'${value}'`).join(', ')})`)),
    check('gists_title_check', sql`char_length(${t.title}) between 1 and 120`),
    check('gists_listener_cap_check', sql`${t.listenerCap} is null or ${t.listenerCap} between 1 and 10000`),
  ],
)

// Who is in a Gist, and in what role. A row exists from the first join. The
// role here is the truth: every LiveKit token is listener-only and speaking is
// granted from this row. A removed member keeps the row with removed_at set,
// which is the Gist's removed list: they cannot get a token again.
export const gistMembers = pgTable(
  'gist_members',
  {
    gistId: uuid('gist_id')
      .notNull()
      .references(() => gists.id),
    memberId: uuid('member_id')
      .notNull()
      .references(() => members.id),
    role: text('role', { enum: GIST_ROLES }).notNull().default('listener'),
    // In the room now: set on join, cleared on leave. Listener counts come from it.
    joinedAt: ts('joined_at'),
    leftAt: ts('left_at'),
    // LiveKit's id for the connection last reported joined. A reload makes a new
    // connection under the same identity; a leave for an older one must not count.
    connectionSid: text('connection_sid'),
    // An open request to speak (one per member); oldest first is the queue.
    speakRequestedAt: ts('speak_requested_at'),
    // Who last changed the role, and when.
    roleChangedBy: uuid('role_changed_by').references(() => members.id),
    roleChangedAt: ts('role_changed_at'),
    removedAt: ts('removed_at'),
    removedBy: uuid('removed_by').references(() => members.id),
  },
  (t) => [
    primaryKey({ columns: [t.gistId, t.memberId] }),
    index('gist_members_member_idx').on(t.memberId),
    check('gist_members_role_check', sql.raw(`role in (${GIST_ROLES.map((value) => `'${value}'`).join(', ')})`)),
  ],
)

// A member asking to be told when a scheduled Gist starts (docs/adr/0017): Remind me.
// They are also told if its time moves, or it is cancelled or never starts. Only
// a Gist that has not started takes new ones; the rows go with the Gist.
export const gistReminders = pgTable(
  'gist_reminders',
  {
    gistId: uuid('gist_id')
      .notNull()
      .references(() => gists.id, { onDelete: 'cascade' }),
    memberId: uuid('member_id')
      .notNull()
      .references(() => members.id),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.gistId, t.memberId] }),
    // A member's own reminders: their data export, and erasing their account.
    index('gist_reminders_member_idx').on(t.memberId),
  ],
)

// Who was in a Gist when a member reported it (docs/adr/0017): the report's
// evidence, since a Gist keeps no audio. Members, not handles, so an erased
// account shows as its tombstone.
export const gistReportParticipants = pgTable(
  'gist_report_participants',
  {
    reportId: uuid('report_id')
      .notNull()
      .references(() => reports.id),
    memberId: uuid('member_id')
      .notNull()
      .references(() => members.id),
    role: text('role', { enum: GIST_ROLES }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.reportId, t.memberId] }),
    check('gist_report_participants_role_check', sql.raw(`role in (${GIST_ROLES.map((value) => `'${value}'`).join(', ')})`)),
  ],
)

// Runtime feature flags (docs/feature-flags.md). The flags themselves are defined
// in code (apps/api/src/flags/registry.ts); this table holds only the overrides an
// admin has set. No row, or a null `enabled` with no allow-list, means "follow the
// default for this environment". A key the code does not know is ignored on read.
export const featureFlags = pgTable('feature_flags', {
  key: text('key').primaryKey(),
  // True or false forces the flag on or off for everyone; null is no override.
  enabled: boolean('enabled'),
  updatedBy: uuid('updated_by').references(() => members.id, { onDelete: 'set null' }),
  updatedAt: ts('updated_at').notNull().defaultNow(),
})

// An allow-list: while a flag has any rows here it is on for these members only and
// off for everyone else, whatever `enabled` and the default say. Members, not
// handles, because a handle can change.
export const featureFlagMembers = pgTable(
  'feature_flag_members',
  {
    flagKey: text('flag_key')
      .notNull()
      .references(() => featureFlags.key, { onDelete: 'cascade' }),
    memberId: uuid('member_id')
      .notNull()
      .references(() => members.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.flagKey, t.memberId] })],
)

// Append-only audit of every change to an override: who, and the override before
// and after as { enabled: boolean | null, memberIds: string[] }. Members, not
// handles, so an erased account shows as its tombstone (docs/adr/0016).
export const featureFlagChanges = pgTable(
  'feature_flag_changes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    flagKey: text('flag_key').notNull(),
    // The admin who made the change; null for one an account's erase made.
    actorId: uuid('actor_id').references(() => members.id, { onDelete: 'set null' }),
    before: jsonb('before').notNull(),
    after: jsonb('after').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('feature_flag_changes_key_created_idx').on(t.flagKey, t.createdAt)],
)

// Keke, HeyNaija's help bot (docs/adr/0030): one row for every call to the model
// behind @keke, for its monthly cap and its numbers on /mod. Nothing about who
// asked or what: no member, no post and no text, so the data export and account
// erasure have nothing to do here.
export const KEKE_OUTCOMES = [
  // The model's answer, posted with a link to the page it came from.
  'answered',
  // Our own fixed wording: the pages do not say, or the question is not about HeyNaija.
  'not_covered',
  'off_topic',
  // It said it answered but named no page it was sent, so the not-covered wording went instead.
  'unsourced',
  // No usable answer: an error, a timeout, JSON that did not fit, or the model declining.
  'failed',
  'refused',
  // The daily news: the day's headlines grouped into stories.
  'drafted',
  // A question about the law (docs/adr/0032): the first step named the sections to read, and a second call answers.
  'routed',
] as const

export const kekeUsage = pgTable(
  'keke_usage',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // What the call was for: answering a mention, drafting the daily news, or the first
    // step of an answer from a source, which only finds the sections to read.
    job: text('job', { enum: ['answer', 'news', 'find'] }).notNull(),
    // The model as named to whoever ran it: claude-haiku-5-5, deepseek/deepseek-v4.1-flash-1017.
    model: text('model').notNull(),
    // Who it was sent to: Anthropic directly, or OpenRouter.
    via: text('via', { enum: ['anthropic', 'openrouter'] }).notNull(),
    inputTokens: integer('input_tokens').notNull().default(0),
    outputTokens: integer('output_tokens').notNull().default(0),
    // US dollars: as OpenRouter reports it, or worked out from Anthropic's prices.
    costUsd: numeric('cost_usd', { precision: 12, scale: 6, mode: 'number' }).notNull().default(0),
    outcome: text('outcome', { enum: KEKE_OUTCOMES }).notNull(),
    // How long the call took, in milliseconds.
    ms: integer('ms'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('keke_usage_created_idx').on(t.createdAt)],
)

// Keke's daily news (docs/adr/0030): one draft a day, Nigerian time, made from the
// outlets' feeds at 05:30, which a site moderator approves, edits or skips before it is
// posted at 08:00. Its stories are what the moderator sees and what is posted:
// [{ sentence, outlets: [{ id, name, title, url }], link, replyId? }].
export const KEKE_NEWS_STATUSES = [
  // Made and waiting for a moderator.
  'waiting',
  'approved',
  'skipped',
  // Nobody approved it by 08:00.
  'missed',
  'published',
  // Fewer stories than the rule needs: no post that day.
  'too_few',
  // No draft: the model did not answer, or Keke had reached its monthly cap. Tried
  // again if the draft job runs again that morning (the API restarting before 08:00).
  'failed',
  'over_budget',
] as const

// The headlines the outlets' feeds gave, read every hour and kept 48 hours (docs/adr/0030):
// most feeds hold only their last few hours, so one read at 05:30 would miss the day.
// Headline, link and a short description only; never article text.
export const kekeNewsItems = pgTable(
  'keke_news_items',
  {
    url: text('url').primaryKey(),
    // The outlet's ID in NEWS_SOURCES.
    outlet: text('outlet').notNull(),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    publishedAt: ts('published_at').notNull(),
    seenAt: ts('seen_at').notNull().defaultNow(),
  },
  (t) => [index('keke_news_items_published_idx').on(t.publishedAt)],
)

export const kekeNewsDrafts = pgTable('keke_news_drafts', {
  // The day in Nigeria the draft is for.
  day: date('day').primaryKey(),
  status: text('status', { enum: KEKE_NEWS_STATUSES }).notNull(),
  stories: jsonb('stories').notNull().default([]),
  // How many items the feeds gave and how many outlets answered, for /mod.
  items: integer('items').notNull().default(0),
  outlets: integer('outlets').notNull().default(0),
  createdAt: ts('created_at').notNull().defaultNow(),
  // The site moderator who approved or skipped it; gone with their account.
  decidedBy: uuid('decided_by').references(() => members.id, { onDelete: 'set null' }),
  decidedAt: ts('decided_at'),
  // The day's post in Naija Today, once published.
  postId: uuid('post_id').references(() => posts.id, { onDelete: 'set null' }),
  publishedAt: ts('published_at'),
})

// The months Keke reached its monthly cap in, so the operators are emailed once a month, not on every question.
export const kekeBudgetAlerts = pgTable('keke_budget_alerts', {
  // The first day of the month, UTC.
  month: date('month').primaryKey(),
  sentAt: ts('sent_at').notNull().defaultNow(),
})

// ---------------------------------------------------------------------------
// Games (docs/games/GAMES.md, docs/adr/0028). Their own Postgres schema, kept
// apart from the social tables the way `restricted` is, though unlike it this
// is not a privacy boundary. Which games exist is decided by the registry in
// apps/api/src/games/core/registry.ts, so `game` columns are plain slugs with no
// constraint: a new game needs a folder and a registry entry, not a migration.
// No member foreign key cascades (docs/adr/0016-account-deletion.md); erasing an
// account deletes its rows here by hand.
// ---------------------------------------------------------------------------
export const gamesSchema = pgSchema('games')

// One row per member per game they have played: the game's own stats
// (for chess, later, the cached Lichess ratings).
export const gameProfiles = gamesSchema.table(
  'game_profiles',
  {
    memberId: uuid('member_id')
      .notNull()
      .references(() => members.id),
    game: text('game').notNull(),
    stats: jsonb('stats').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.memberId, t.game] }),
    // The all-time Keno leaderboard reads points from here (docs/adr/0028, phase 4).
    index('game_profiles_keno_points_idx')
      .on(sql`((stats->>'points')::int) desc`)
      .where(sql`game = 'keno'`),
  ],
)

// Monthly seasons for the Game Score. All-time stats are kept apart, in game_profiles.
export const gameSeasons = gamesSchema.table(
  'seasons',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // The month it covers, e.g. "2026-11".
    slug: text('slug').notNull().unique(),
    startsAt: ts('starts_at').notNull(),
    endsAt: ts('ends_at').notNull(),
  },
  (t) => [check('seasons_range_check', sql.raw('ends_at > starts_at'))],
)

// A member's points and Game Score XP in one game for one season. Leaderboards
// read these precomputed rows; they are never worked out on page load.
export const seasonScores = gamesSchema.table(
  'season_scores',
  {
    seasonId: uuid('season_id')
      .notNull()
      .references(() => gameSeasons.id),
    memberId: uuid('member_id')
      .notNull()
      .references(() => members.id),
    game: text('game').notNull(),
    points: integer('points').notNull().default(0),
    xp: integer('xp').notNull().default(0),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.seasonId, t.memberId, t.game] }),
    index('season_scores_rank_idx').on(t.seasonId, t.game, t.points.desc()),
    index('season_scores_xp_idx').on(t.seasonId, t.game, t.xp.desc()),
  ],
)

export const COMPETITION_ELIGIBILITY = ['open', 'community', 'invite'] as const
export const COMPETITION_STATUSES = ['draft', 'open', 'live', 'finished', 'cancelled'] as const

// A competition in one game, created by a site moderator. Its results are
// published as an ordinary post.
export const competitions = gamesSchema.table(
  'competitions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    game: text('game').notNull(),
    name: text('name').notNull(),
    format: text('format').notNull(),
    eligibility: text('eligibility', { enum: COMPETITION_ELIGIBILITY }).notNull(),
    // Set exactly when eligibility is "community".
    communityId: uuid('community_id').references(() => communities.id),
    entryOpensAt: ts('entry_opens_at').notNull(),
    entryClosesAt: ts('entry_closes_at').notNull(),
    startsAt: ts('starts_at').notNull(),
    endsAt: ts('ends_at').notNull(),
    status: text('status', { enum: COMPETITION_STATUSES }).notNull().default('draft'),
    // Where standings come from, e.g. a Lichess tournament or keno points in a draw window.
    standingsSource: text('standings_source').notNull(),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => members.id),
    resultPostId: uuid('result_post_id').references(() => posts.id, { onDelete: 'set null' }),
    // A chess competition is a Lichess tournament (phase 6): its id there, how it
    // was set up ({ kind, teamId, clock, minutes or rounds, rated, players }), and
    // when its standings were last read from Lichess.
    lichessTournamentId: text('lichess_tournament_id'),
    settings: jsonb('settings').$type<Record<string, unknown>>().notNull().default({}),
    standingsAt: ts('standings_at'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('competitions_status_starts_idx').on(t.status, t.startsAt),
    uniqueIndex('competitions_lichess_tournament_idx').on(t.lichessTournamentId).where(sql`lichess_tournament_id is not null`),
    check('competitions_chess_check', sql.raw(`game <> 'chess' or (lichess_tournament_id is not null and eligibility = 'community')`)),
    check('competitions_eligibility_check', sql.raw(`eligibility in (${inList(COMPETITION_ELIGIBILITY)})`)),
    check('competitions_status_check', sql.raw(`status in (${inList(COMPETITION_STATUSES)})`)),
    check('competitions_community_check', sql.raw(`(eligibility = 'community') = (community_id is not null)`)),
    check('competitions_schedule_check', sql.raw('entry_closes_at >= entry_opens_at and ends_at > starts_at')),
  ],
)

export const competitionEntries = gamesSchema.table(
  'competition_entries',
  {
    competitionId: uuid('competition_id')
      .notNull()
      .references(() => competitions.id, { onDelete: 'cascade' }),
    memberId: uuid('member_id')
      .notNull()
      .references(() => members.id),
    enteredAt: ts('entered_at').notNull().defaultNow(),
    placement: integer('placement'),
    score: integer('score'),
    // For a Lichess tournament: the member's rank among everyone who played there.
    sourceRank: integer('source_rank'),
  },
  (t) => [primaryKey({ columns: [t.competitionId, t.memberId] }), index('competition_entries_member_idx').on(t.memberId)],
)

// Append-only: what happened in a game (a result, a win, a placement), for the
// audit trail and as the source of game posts. Nothing updates a row; only
// erasing an account deletes its own.
export const gameEvents = gamesSchema.table(
  'game_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    game: text('game').notNull(),
    kind: text('kind').notNull(),
    memberId: uuid('member_id').references(() => members.id),
    competitionId: uuid('competition_id').references(() => competitions.id),
    postId: uuid('post_id').references(() => posts.id, { onDelete: 'set null' }),
    data: jsonb('data').$type<Record<string, unknown>>().notNull().default({}),
    // The Game Score XP it gave (games/core/scoring.ts), set when it is written and
    // added to the totals in the same transaction. Null only for events written
    // before XP existed, until the API scores them once (docs/adr/0028, phase 5).
    xp: integer('xp'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('game_events_member_created_idx').on(t.memberId, t.createdAt),
    index('game_events_game_created_idx').on(t.game, t.createdAt),
    index('game_events_unscored_idx').on(t.createdAt).where(sql`xp is null`),
  ],
)

// A member's Game Score: XP from every game, for one season ("2026-11") or for
// all time ("all"). Kept up to date as events are scored, so the leaderboards only
// read it (docs/adr/0028, phase 5).
export const xpTotals = gamesSchema.table(
  'xp_totals',
  {
    memberId: uuid('member_id')
      .notNull()
      .references(() => members.id),
    period: text('period').notNull(),
    xp: integer('xp').notNull().default(0),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.memberId, t.period] }), index('xp_totals_rank_idx').on(t.period, t.xp.desc())],
)

// Who may enter an invite-only competition, listed by the moderator who made it.
export const competitionInvites = gamesSchema.table(
  'competition_invites',
  {
    competitionId: uuid('competition_id')
      .notNull()
      .references(() => competitions.id, { onDelete: 'cascade' }),
    memberId: uuid('member_id')
      .notNull()
      .references(() => members.id),
  },
  (t) => [primaryKey({ columns: [t.competitionId, t.memberId] }), index('competition_invites_member_idx').on(t.memberId)],
)

// ---------------------------------------------------------------------------
// Chess on Lichess (docs/adr/0028, phase 2).
// ---------------------------------------------------------------------------

// A member's linked Lichess account: one Lichess account per member and one member
// per Lichess account. The token is sealed with GAMES_TOKEN_KEY (TokenBox in
// apps/api/src/games/core/token-box.ts), never stored or returned in the clear.
export const lichessAccounts = gamesSchema.table('lichess_accounts', {
  memberId: uuid('member_id')
    .primaryKey()
    .references(() => members.id),
  // Lichess's id for the account: the username in lower case.
  lichessId: text('lichess_id').notNull().unique(),
  username: text('username').notNull(),
  tokenBox: text('token_box').notNull(),
  tokenExpiresAt: ts('token_expires_at'),
  scopes: text('scopes').notNull(),
  // Blitz, rapid, classical and correspondence: { rating, games, provisional } each, as Lichess last said.
  ratings: jsonb('ratings').$type<Record<string, { rating: number; games: number; provisional: boolean }>>().notNull().default({}),
  ratingsRefreshedAt: ts('ratings_refreshed_at'),
  linkedAt: ts('linked_at').notNull().defaultNow(),
})

// One step of linking a Lichess account (OAuth with PKCE): the state's hash, who
// started it and the sealed code verifier. Used once, within ten minutes, and
// deleted as it is used.
export const lichessLinkAttempts = gamesSchema.table(
  'lichess_link_attempts',
  {
    stateHash: text('state_hash').primaryKey(),
    memberId: uuid('member_id')
      .notNull()
      .references(() => members.id),
    verifierBox: text('verifier_box').notNull(),
    // What was asked for, space separated: the base scopes, plus tournament:write
    // when a community moderator asks to run tournaments (phase 6).
    scopes: text('scopes').notNull().default('challenge:read challenge:write board:play'),
    expiresAt: ts('expires_at').notNull(),
  },
  (t) => [index('lichess_link_attempts_member_idx').on(t.memberId)],
)

// A HeyNaija community's Lichess team (phase 6): one each way. Linked by a
// moderator of the community who leads the team on Lichess; its chess
// tournaments are made for that team. The name and size are as Lichess last said.
export const communityTeams = gamesSchema.table('community_teams', {
  communityId: uuid('community_id')
    .primaryKey()
    .references(() => communities.id),
  lichessTeamId: text('lichess_team_id').notNull().unique(),
  teamName: text('team_name').notNull(),
  nbMembers: integer('nb_members').notNull().default(0),
  // Set to null when that member's account is erased; the link stays.
  linkedBy: uuid('linked_by').references(() => members.id),
  linkedAt: ts('linked_at').notNull().defaultNow(),
  refreshedAt: ts('refreshed_at').notNull().defaultNow(),
})

export const CHESS_CHALLENGE_STATUSES = ['pending', 'accepted', 'declined', 'cancelled', 'failed'] as const
export const CHESS_COLORS = ['random', 'white', 'black'] as const

// A challenge from one member to another. It exists only here until it is
// accepted; then the game is made on Lichess and its id kept. A pending challenge
// past expires_at counts as expired; nothing sweeps it.
export const chessChallenges = gamesSchema.table(
  'chess_challenges',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    challengerId: uuid('challenger_id')
      .notNull()
      .references(() => members.id),
    challengedId: uuid('challenged_id')
      .notNull()
      .references(() => members.id),
    rated: boolean('rated').notNull(),
    // A clock game: seconds, plus seconds added per move. A correspondence game: days per move.
    clockLimit: integer('clock_limit'),
    clockIncrement: integer('clock_increment'),
    days: integer('days'),
    color: text('color', { enum: CHESS_COLORS }).notNull().default('random'),
    // Whether The Arbiter opens a public thread in Chess Arena when the game starts.
    openThread: boolean('open_thread').notNull().default(true),
    status: text('status', { enum: CHESS_CHALLENGE_STATUSES }).notNull().default('pending'),
    lichessGameId: text('lichess_game_id'),
    createdAt: ts('created_at').notNull().defaultNow(),
    expiresAt: ts('expires_at').notNull(),
    respondedAt: ts('responded_at'),
  },
  (t) => [
    // One open challenge at a time between the same two members, in that direction.
    uniqueIndex('chess_challenges_pending_pair_idx')
      .on(t.challengerId, t.challengedId)
      .where(sql`status = 'pending'`),
    index('chess_challenges_challenged_idx').on(t.challengedId, t.status),
    index('chess_challenges_challenger_idx').on(t.challengerId, t.status),
    check('chess_challenges_status_check', sql.raw(`status in (${inList(CHESS_CHALLENGE_STATUSES)})`)),
    check('chess_challenges_color_check', sql.raw(`color in (${inList(CHESS_COLORS)})`)),
    check(
      'chess_challenges_time_check',
      sql.raw('(clock_limit is not null and clock_increment is not null and days is null) or (clock_limit is null and clock_increment is null and days is not null)'),
    ),
    check('chess_challenges_self_check', sql.raw('challenger_id <> challenged_id')),
  ],
)

// A game made from an accepted challenge, as Lichess last told us (phase 3). Lichess
// is the source of truth; GameWatcher keeps this row up to date from the Board API
// stream, and `version` goes up by one on every change, which is what the page
// asks after. Unfinished while `finished_at` is null.
export const chessGames = gamesSchema.table(
  'chess_games',
  {
    // Lichess's game id.
    id: text('id').primaryKey(),
    challengeId: uuid('challenge_id').references(() => chessChallenges.id, { onDelete: 'set null' }),
    whiteId: uuid('white_id')
      .notNull()
      .references(() => members.id),
    blackId: uuid('black_id')
      .notNull()
      .references(() => members.id),
    rated: boolean('rated').notNull(),
    clockLimit: integer('clock_limit'),
    clockIncrement: integer('clock_increment'),
    days: integer('days'),
    // 'created' or 'started' while it runs; then Lichess's word for how it ended (mate, resign, draw, ...).
    status: text('status').notNull().default('created'),
    winner: text('winner', { enum: ['white', 'black'] }),
    // Every move so far, in UCI, separated by spaces.
    moves: text('moves').notNull().default(''),
    // Milliseconds left on each clock when `clock_at` was read.
    whiteMs: integer('white_ms'),
    blackMs: integer('black_ms'),
    clockAt: ts('clock_at'),
    // Who has offered a draw that is still open.
    drawOffer: text('draw_offer', { enum: ['white', 'black'] }),
    version: integer('version').notNull().default(0),
    startedAt: ts('started_at').notNull().defaultNow(),
    finishedAt: ts('finished_at'),
    // The Arbiter's thread in Chess Arena, and its reply with the result.
    threadPostId: uuid('thread_post_id').references(() => posts.id, { onDelete: 'set null' }),
    resultPostId: uuid('result_post_id').references(() => posts.id, { onDelete: 'set null' }),
    // Both players' ratings for this speed once it ended: { white: { before, after }, black: ... }.
    ratingsAfter: jsonb('ratings_after').$type<Record<string, { before: number | null; after: number | null }>>(),
  },
  (t) => [
    index('chess_games_white_idx').on(t.whiteId, t.finishedAt),
    index('chess_games_black_idx').on(t.blackId, t.finishedAt),
    index('chess_games_live_idx').on(t.startedAt).where(sql`finished_at is null`),
    uniqueIndex('chess_games_thread_idx').on(t.threadPostId),
    check('chess_games_players_check', sql.raw('white_id <> black_id')),
  ],
)

// ---------------------------------------------------------------------------
// Keno, free to play (docs/adr/0028, phase 4). No money anywhere: tokens are free
// each day and points can never be bought, sent or swapped for anything.
// ---------------------------------------------------------------------------

// One shared draw. The row is made with its commitment (the SHA-256 of a secret
// seed) before any ticket can be bought for it; at `draws_at` the seed is revealed
// and the 20 numbers it gives are kept. Drawn exactly when `drawn_at` is set.
export const kenoRounds = gamesSchema.table(
  'keno_rounds',
  {
    // "Round #1234".
    number: integer('number').primaryKey().generatedAlwaysAsIdentity(),
    drawsAt: ts('draws_at').notNull().unique(),
    // SHA-256 of the seed, in hex: public from the start.
    seedHash: text('seed_hash').notNull(),
    // The seed until the draw: sealed with GAMES_TOKEN_KEY when there is one
    // (TokenBox), else as it is. Never sent to a browser before the draw.
    seedSealed: text('seed_sealed').notNull(),
    // Revealed at the draw, with the numbers in the order they came out.
    seed: text('seed'),
    numbers: smallint('numbers').array(),
    drawnAt: ts('drawn_at'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('keno_rounds_undrawn_idx').on(t.drawsAt).where(sql`drawn_at is null`),
    check('keno_rounds_drawn_check', sql.raw('(drawn_at is null) = (seed is null) and (drawn_at is null) = (numbers is null)')),
    check('keno_rounds_numbers_check', sql.raw('numbers is null or cardinality(numbers) = 20')),
  ],
)

// A member's ticket: 1 to 10 numbers for one round, for one of the day's free
// tokens. `hits` and `points` are set when the round is drawn, from the payout
// table the ticket was played under (keno/payouts.ts), so a new table never
// changes an old ticket.
export const kenoTickets = gamesSchema.table(
  'keno_tickets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    memberId: uuid('member_id')
      .notNull()
      .references(() => members.id),
    roundNumber: integer('round_number')
      .notNull()
      .references(() => kenoRounds.number),
    numbers: smallint('numbers').array().notNull(),
    tableVersion: text('table_version').notNull(),
    hits: integer('hits'),
    points: integer('points'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('keno_tickets_member_idx').on(t.memberId, t.createdAt),
    index('keno_tickets_round_idx').on(t.roundNumber),
    check('keno_tickets_numbers_check', sql.raw('cardinality(numbers) between 1 and 10')),
  ],
)

// --- Trivia (docs/adr/0028, phase 7) ------------------------------------------
// A host's round of questions. Live rounds open one question at a time, each for
// a set number of seconds; answers are kept apart from posts, so nothing a player
// typed can show anywhere before its question closes. Who answered first is the
// database's own clock, never a browser's.

export const triviaRounds = gamesSchema.table(
  'trivia_rounds',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    hostId: uuid('host_id')
      .notNull()
      .references(() => members.id),
    // Where The Arbiter posts its thread and results; Game Night when null.
    communityId: uuid('community_id').references(() => communities.id),
    title: text('title').notNull(),
    format: text('format').notNull().default('live'),
    status: text('status').notNull().default('draft'),
    startsAt: ts('starts_at').notNull(),
    secondsPerQuestion: integer('seconds_per_question').notNull().default(20),
    // The next question opens by itself a few seconds after each reveal.
    autoAdvance: boolean('auto_advance').notNull().default(false),
    // An optional poster: an uploaded post image, kept out of the abandoned-upload
    // sweep while the round waits, and put on The Arbiter's thread when the round
    // goes on the schedule. Its description for screen readers is here until then.
    // Gone with the uploader's account.
    posterImageId: uuid('poster_image_id').references(() => media.id, { onDelete: 'set null' }),
    posterAlt: text('poster_alt').notNull().default(''),
    threadPostId: uuid('thread_post_id'),
    resultPostId: uuid('result_post_id'),
    // Raised with every change players should see, for their long-polls.
    version: integer('version').notNull().default(0),
    // When the host last did anything, so an abandoned round ends by itself.
    activeAt: ts('active_at').notNull().defaultNow(),
    // When the last question closed (or the host ended it): review runs from here.
    endedAt: ts('ended_at'),
    publishedAt: ts('published_at'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('trivia_rounds_status_idx').on(t.status, t.startsAt),
    index('trivia_rounds_host_idx').on(t.hostId),
    index('trivia_rounds_poster_idx').on(t.posterImageId).where(sql`poster_image_id is not null`),
    check('trivia_rounds_status_check', sql.raw(`status in ('draft', 'scheduled', 'live', 'reviewing', 'published', 'cancelled')`)),
    check('trivia_rounds_format_check', sql.raw(`format in ('live')`)),
    check('trivia_rounds_seconds_check', sql.raw('seconds_per_question between 10 and 60')),
  ],
)

export const triviaQuestions = gamesSchema.table(
  'trivia_questions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    roundId: uuid('round_id')
      .notNull()
      .references(() => triviaRounds.id),
    position: integer('position').notNull(),
    // 'choice': one of `choices` is right; 'typed': any of `accepted`, as the matcher reads it.
    kind: text('kind').notNull(),
    prompt: text('prompt').notNull(),
    choices: text('choices').array(),
    correctChoice: smallint('correct_choice'),
    accepted: text('accepted').array(),
    explanation: text('explanation'),
    // A picture shown with the question: an uploaded post image, kept out of the
    // abandoned-upload sweep while a question uses it, and put on The Arbiter's
    // reply once the question closes. Its description for screen readers is here
    // until then. Gone with the uploader's account.
    imageId: uuid('image_id').references(() => media.id, { onDelete: 'set null' }),
    imageAlt: text('image_alt').notNull().default(''),
    opensAt: ts('opens_at'),
    closesAt: ts('closes_at'),
    judgedAt: ts('judged_at'),
    voidedAt: ts('voided_at'),
    revealPostId: uuid('reveal_post_id'),
    // The first three right answers, kept as judged: [{ memberId, ms }].
    firsts: jsonb('firsts').notNull().default(sql`'[]'::jsonb`),
    answered: integer('answered').notNull().default(0),
    rightCount: integer('right_count').notNull().default(0),
  },
  (t) => [
    unique('trivia_questions_round_position_unique').on(t.roundId, t.position),
    index('trivia_questions_image_idx').on(t.imageId).where(sql`image_id is not null`),
    index('trivia_questions_due_idx').on(t.closesAt).where(sql`judged_at is null and closes_at is not null`),
    check('trivia_questions_kind_check', sql.raw(`kind in ('choice', 'typed')`)),
    check(
      'trivia_questions_answer_check',
      sql.raw(
        `(kind = 'choice' and cardinality(choices) between 2 and 4 and correct_choice between 0 and cardinality(choices) - 1)` +
          ` or (kind = 'typed' and cardinality(accepted) >= 1) or prompt = ''`,
      ),
    ),
    check('trivia_questions_window_check', sql.raw('(opens_at is null) = (closes_at is null) and (closes_at is null or closes_at > opens_at)')),
  ],
)

export const triviaAnswers = gamesSchema.table(
  'trivia_answers',
  {
    questionId: uuid('question_id')
      .notNull()
      .references(() => triviaQuestions.id),
    memberId: uuid('member_id')
      .notNull()
      .references(() => members.id),
    roundId: uuid('round_id')
      .notNull()
      .references(() => triviaRounds.id),
    choice: smallint('choice'),
    text: text('text'),
    // `text` as the matcher compares it: lower case, no accents, no spaces or punctuation.
    normalised: text('normalised'),
    // Set when the question is judged; the host may accept more after.
    correct: boolean('correct'),
    acceptedBy: uuid('accepted_by'),
    // The database's clock when the answer was written, to the microsecond.
    answeredAt: ts('answered_at').notNull().default(sql`clock_timestamp()`),
    // Written order, for two answers in the same microsecond.
    seq: integer('seq').generatedAlwaysAsIdentity(),
    // Among the right answers: 1 for the first, and so on.
    place: integer('place'),
    points: integer('points').notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.questionId, t.memberId] }),
    index('trivia_answers_member_idx').on(t.memberId),
    index('trivia_answers_round_idx').on(t.roundId),
    check('trivia_answers_one_kind_check', sql.raw('(choice is null) <> (text is null)')),
  ],
)

// A player's round as published: points, right answers, firsts, time and place.
export const triviaResults = gamesSchema.table(
  'trivia_results',
  {
    roundId: uuid('round_id')
      .notNull()
      .references(() => triviaRounds.id),
    memberId: uuid('member_id')
      .notNull()
      .references(() => members.id),
    points: integer('points').notNull(),
    rightCount: integer('right_count').notNull(),
    firsts: integer('firsts').notNull(),
    // Milliseconds from each question's opening to the member's right answer, added up: the tiebreak.
    timeMs: integer('time_ms').notNull(),
    place: integer('place').notNull(),
  },
  (t) => [primaryKey({ columns: [t.roundId, t.memberId] }), index('trivia_results_member_idx').on(t.memberId)],
)
