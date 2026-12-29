import { type SQL, sql } from 'drizzle-orm'

/** How long after posting its author can edit a post, in minutes (docs/adr/0059). */
export const EDIT_MINUTES = 60

/** How many times one post can be edited in that time. */
export const EDITS_MAX = 5

/** The viewer's own post, while they can still edit it: until when, and how many edits are left. */
export type ViewerEdit = { until: Date; left: number }
export type ViewerEditRow = { until: string; left: number }

/** When a post created at `createdAt` stops being editable. */
export const editableUntil = (createdAt: SQL) => sql`${createdAt} + make_interval(mins => ${EDIT_MINUTES}::int)`

/**
 * Whether members have voted on a post's words: it has a poll, or it is an idea on
 * the board. Changing them would change what people already voted for.
 */
export const votedOn = (postId: SQL) => sql<boolean>`(exists(select 1 from post_polls epp where epp.post_id = ${postId})
  or exists(select 1 from ideas ei where ei.post_id = ${postId}))`

/** How many times a post has been edited: it has one earlier version for each. */
export const editsOf = (postId: SQL) => sql<number>`(select count(*)::int from post_versions epv where epv.post_id = ${postId})`

/**
 * `ViewerEdit` as JSON for the posts row in scope (as "posts"); null on everyone
 * else's posts, on replies, after the time is up and once the edits are used. The
 * author is checked first, so other people's posts cost nothing more.
 */
export const viewerEditOf = (viewerId: string | null) =>
  viewerId
    ? sql<ViewerEditRow | null>`case when "posts"."author_id" = ${viewerId} and "posts"."reply_parent_id" is null and "posts"."gist_id" is null
        and now() < ${editableUntil(sql`"posts"."created_at"`)} then (
          select json_build_object('until', ${editableUntil(sql`"posts"."created_at"`)}, 'left', ${EDITS_MAX}::int - used.n)
          from (select ${editsOf(sql`"posts"."id"`)} as n) used
          where used.n < ${EDITS_MAX}::int and not ${votedOn(sql`"posts"."id"`)}) end`
    : sql<null>`null`

export const toViewerEdit = (row: ViewerEditRow | null): ViewerEdit | null => (row ? { until: new Date(row.until), left: row.left } : null)
