import { type Db, members, NOTIFICATION_KINDS, notificationOptOuts, OPTIONAL_NOTIFICATION_KINDS } from '@heynaija/db'
import { Inject, Injectable, Optional } from '@nestjs/common'
import { and, eq, inArray, type SQL, sql } from 'drizzle-orm'
import { decodeCursor, encodeCursor } from '../cursor.js'
import { inCircle, type PostCircle, postCircleOf } from '../circles/circle-access.js'
import { adultContentAllowed } from '../governance/adult-content.js'
import { strangerToMinor } from '../governance/minors.js'
import { FeatureFlags } from '../flags/feature-flags.js'
import { memberOpensGist } from '../gists/gist-open.js'
import { GistsGate } from '../gists/gists-enabled.guard.js'
import { avatarPath } from '../media/media.service.js'
import { isFounder } from '../members/badges.js'
import { hiddenFromPlayer } from '../games/chess/hidden-replies.js'
import { challengePhrase } from '../games/chess/time-controls.js'
import { tieOf } from '../schools/school-ties.js'
import { DB } from '../tokens.js'

export type NotificationKind = (typeof NOTIFICATION_KINDS)[number]

/** Other members' activity, which a member may stop being notified about. */
export type OptionalNotificationKind = (typeof OPTIONAL_NOTIFICATION_KINDS)[number]

/**
 * For each kind a member may turn off, whether it is on, and whether
 * notifications are also sent by email. The kinds decide what notifies the
 * member at all, so they decide what is emailed too.
 */
export type NotificationPreferences = Record<OptionalNotificationKind, boolean> & {
  email: boolean
  /**
   * Weekly highlights (ADR 0027), which are not a notification but are chosen
   * in the same place. Left out while they are not offered to the member (the
   * weeklyHighlights flag), so Settings and the apps show no switch for them.
   */
  highlights?: boolean
}

const isOptional = (kind: string): kind is OptionalNotificationKind =>
  (OPTIONAL_NOTIFICATION_KINDS as readonly string[]).includes(kind)

/** Every kind on except those in `off`. */
export const preferencesWithout = (off: readonly string[]): Record<OptionalNotificationKind, boolean> =>
  Object.fromEntries(OPTIONAL_NOTIFICATION_KINDS.map((kind) => [kind, !off.includes(kind)])) as Record<
    OptionalNotificationKind,
    boolean
  >

/** A moderation or account notice was asked to be turned off: members are always told those. */
export class NotOptionalError extends Error {}

export type NewNotification = {
  recipientId: string
  kind: NotificationKind
  actorId?: string | null
  postId?: string | null
  subjectId?: string | null
  communityId?: string | null
  detail?: string | null
  /** chess_challenge: the challenge. */
  challengeId?: string | null
  /** chess_game_started: the game. */
  gameId?: string | null
}

/**
 * Records notifications in one statement, inside the caller's transaction when
 * given one. Nobody is notified about their own actions or about a kind they
 * turned off, and a like, repost, quote, mention or follow notifies only once.
 * An erased account (docs/adr/0016) is notified of nothing: nobody can read it.
 */
export async function notify(db: Pick<Db, 'execute'>, rows: NewNotification[]): Promise<void> {
  const wanted = rows.filter((r) => r.actorId !== r.recipientId)
  if (!wanted.length) return
  const values = sql.join(
    wanted.map(
      (r) => sql`(${r.recipientId}::uuid, ${r.kind}::text, ${r.actorId ?? null}::uuid, ${r.postId ?? null}::uuid,
        ${r.subjectId ?? null}::uuid, ${r.communityId ?? null}::uuid, ${r.detail ?? null}::text, ${r.challengeId ?? null}::uuid, ${r.gameId ?? null}::text)`,
    ),
    sql`, `,
  )
  await db.execute(sql`
    insert into notifications (recipient_id, kind, actor_id, post_id, subject_id, community_id, detail, challenge_id, game_id)
    select * from (values ${values}) as v(recipient_id, kind, actor_id, post_id, subject_id, community_id, detail, challenge_id, game_id)
    where not exists(select 1 from notification_opt_outs o where o.member_id = v.recipient_id and o.kind = v.kind)
      and not exists(select 1 from members m where m.id = v.recipient_id and m.deleted_at is not null)
      -- HeyNaija's own accounts (The Arbiter) read nothing.
      and not exists(select 1 from profile_badges pb where pb.member_id = v.recipient_id and pb.kind = 'automated')
    on conflict do nothing`)
}

/**
 * Tells every member of a community about a new post in it (docs/adr/0029), in
 * one statement inside the caller's transaction: each member but the author who
 * has not turned announcements off, for this community or altogether. Someone
 * already told about the post (it mentions or quotes them) is not told twice.
 * Returns how many were told.
 */
export async function notifyCommunity(
  db: Pick<Db, 'execute'>,
  { communityId, actorId, postId }: { communityId: string; actorId: string; postId: string },
): Promise<number> {
  const { rowCount } = await db.execute(sql`
    insert into notifications (recipient_id, kind, actor_id, post_id, community_id)
    select cm.member_id, 'community_announcement', ${actorId}::uuid, ${postId}::uuid, cm.community_id
    from community_memberships cm
    join members m on m.id = cm.member_id and m.active and m.deleted_at is null
    where cm.community_id = ${communityId} and cm.announcements and cm.member_id <> ${actorId}
      and not exists(select 1 from notification_opt_outs o where o.member_id = cm.member_id and o.kind = 'community_announcement')
      and not exists(select 1 from notifications told where told.post_id = ${postId} and told.recipient_id = cm.member_id)`)
  return rowCount ?? 0
}

export type NotificationView = {
  id: string
  kind: NotificationKind
  createdAt: Date
  read: boolean
  /** Null for moderation decisions. `founder`: one of the people who founded HeyNaija. */
  actor: { handle: string; displayName: string | null; avatar: string | null; founder: boolean } | null
  /** The post concerned, with its text shortened. */
  /** `circle`: the circle the post is in, shown with a lock (docs/adr/0053); null for every other post. */
  post: { id: string; excerpt: string; gistId: string | null; circle: PostCircle | null } | null
  /** report_resolved about an account: whose. */
  subjectHandle: string | null
  /** moderator_granted / moderator_revoked, community_announcement: which community. */
  community: { slug: string; name: string } | null
  /** idea_status: the new status. */
  detail: string | null
  /** idea_status: an idea or a problem, and whether the recipient sent it (or voted for it). */
  idea: { kind: 'idea' | 'problem'; yours: boolean } | null
  /** chess_challenge: the challenge, and how it reads ("a rated Rapid game (10+5)"). */
  challenge: { id: string; phrase: string } | null
  /** chess_game_started: the game. */
  game: { id: string } | null
  /** gist_reminder: the Gist, as it is now. */
  gist: { id: string; title: string; status: 'scheduled' | 'live' | 'ended'; scheduledFor: string | null } | null
  /**
   * follow: a school the follower and you share (Find your set, docs/adr/0051), while
   * findYourSet is on for you. `year` is your set's, when they are in it; `tie` says
   * whether they are in your set, around your years, or elsewhere in the school.
   */
  school: { slug: string; name: string; tie: 'set' | 'years' | 'school'; year: number | null } | null
}

export type NotificationPage = { notifications: NotificationView[]; cursor: string | null }

const EXCERPT = 140

/** A follow's detail that names a school (school-ties.ts), as a Postgres pattern. */
const TIE_PATTERN = '^(set|years|school):[0-9a-f-]{36}(:[0-9]{4})?$'

function schoolOf(detail: string | null, school: { slug: string; name: string | null } | null): NotificationView['school'] {
  const tie = tieOf(detail)
  if (!tie || !school?.name) return null
  return { slug: school.slug, name: school.name, tie: tie.tie, year: tie.year }
}

/**
 * Which of `viewer`'s notifications are still worth showing: the actor is active
 * and neither blocked nor muted, the post is still up, a like, repost or
 * follow has not been taken back, a story's update is shown only while the
 * viewer still follows the story, a new post only while their bell on its author's
 * profile is on (docs/adr/0047), and a community's announcement only while they
 * are still a member who has not turned its announcements off. Keke's news (keke_news) shows only to a
 * site moderator. A moderation decision about your own post
 * shows even though the post is down. A reply in a Gist shows only to someone who
 * can open it now, and `gistsOn` (the `gists` flag for the viewer) is part of that.
 * Nothing about a post marked sensitive reaches anyone it would not be shown to
 * (ADR 0020), so push and email leave it out too; nor anything about a post in a
 * circle the viewer is not in now (docs/adr/0053).
 *
 * `recipient` is how the query names the viewer as recipient; see `unreadCount`.
 * `gistsOn` is written into the query as true or false rather than sent as a
 * value, so Postgres leaves out the Gist checks when it is false, in a kept plan
 * as in a fresh one (docs/adr/0040).
 */
export const visible = (viewerId: string, gistsOn: boolean, recipient: SQL = sql`${viewerId}`) => sql`
  n.recipient_id = ${recipient}
  and (n.actor_id is null or (
    a.active
    and not exists(select 1 from blocks b where (b.blocker_id = ${viewerId} and b.blocked_id = n.actor_id) or (b.blocker_id = n.actor_id and b.blocked_id = ${viewerId}))
    and not exists(select 1 from mutes mu where mu.muter_id = ${viewerId} and mu.muted_id = n.actor_id)))
  and (n.kind not in ('reply', 'like', 'repost', 'quote', 'mention', 'post_restored', 'post_labelled', 'post_unverified', 'idea_status', 'story_update', 'community_announcement', 'new_post') or (p.deleted_at is null and p.removed_at is null and p.hidden_by_host_at is null))
  and (p.id is null or ${adultContentAllowed(viewerId, sql`p.adult_label`, sql`p.author_id`)})
  and (p.gist_id is null or n.kind in ('post_removed', 'report_resolved') or (${gistsOn ? sql`true` : sql`false`} and ${memberOpensGist(viewerId, sql`p.gist_id`)}))
  -- Something about a circle's post reaches only someone in the circle now (docs/adr/0053). Its author who
  -- left hears nothing more from inside it, only moderators' decisions about their post.
  and (p.circle_id is null or n.kind = 'report_resolved' or ${inCircle(viewerId, sql`p.circle_id`)}
    or (p.author_id = ${viewerId} and n.kind in ${ABOUT_OWN_POST}))
  and (n.kind <> 'like' or exists(select 1 from likes l where l.post_id = n.post_id and l.member_id = n.actor_id))
  and (n.kind <> 'repost' or exists(select 1 from reposts r where r.post_id = n.post_id and r.member_id = n.actor_id))
  and (n.kind <> 'follow' or exists(select 1 from follows f where f.follower_id = n.actor_id and f.followee_id = ${viewerId}))
  and (n.kind <> 'story_update' or exists(select 1 from story_follows sf where sf.story_id = p.story_id and sf.member_id = ${viewerId}))
  -- A new post shows while the bell is still on, and a minor's only to someone they still follow (docs/adr/0047).
  and (n.kind <> 'new_post' or (exists(select 1 from profile_bells pb where pb.author_id = n.actor_id and pb.member_id = ${viewerId})
    and not ${strangerToMinor(viewerId, sql`n.actor_id`)}))
  and (n.kind <> 'chess_challenge' or (ch.status = 'pending' and ch.expires_at > now()))
  and (n.kind <> 'chess_game_started' or (cg.id is not null and cg.finished_at is null))
  -- A spectator's reply or mention in a game's thread waits until the game ends (docs/adr/0028).
  and (n.kind not in ('reply', 'mention') or not ${hiddenFromPlayer(viewerId, sql`p.root_id`, sql`p.author_id`)})
  and (n.kind <> 'community_announcement' or exists(select 1 from community_memberships cm join communities cc on cc.id = cm.community_id and cc.active
    where cm.community_id = n.community_id and cm.member_id = ${viewerId} and cm.announcements))
  and (n.kind <> 'keke_news' or exists(select 1 from members sm where sm.id = ${viewerId} and sm.role = 'moderator'))
  -- A reminder about a scheduled Gist shows only to someone who can still open it (docs/adr/0017).
  and (n.gist_id is null or (${gistsOn ? sql`true` : sql`false`} and ${memberOpensGist(viewerId, sql`n.gist_id`)}))`

/** Moderators' decisions about a member's own post: told even once they are out of its circle (docs/adr/0053). */
const ABOUT_OWN_POST = sql.raw(`('post_removed', 'post_restored', 'post_labelled', 'post_unverified')`)

/**
 * Whether the post a notification names may be shown to its recipient: not in a Gist, or in one they can
 * open, or their own; and not in a circle, or in one they are in now (docs/adr/0053), or their own when
 * it is a moderator's decision about it. A moderation outcome stays listed after they lose the Gist or
 * leave the circle, but without someone else's post.
 */
export const postShown = (
  viewerId: string,
  gistsOn: boolean,
  cols: { gist: SQL; circle: SQL; author: SQL; recipient: SQL; kind: SQL } = {
    gist: sql`p.gist_id`,
    circle: sql`p.circle_id`,
    author: sql`p.author_id`,
    recipient: sql`n.recipient_id`,
    kind: sql`n.kind`,
  },
) => sql`((${cols.gist} is null or ${cols.author} = ${cols.recipient} or (${gistsOn}::boolean and ${memberOpensGist(viewerId, cols.gist)}))
  and (${cols.circle} is null or ${inCircle(viewerId, cols.circle)} or (${cols.author} = ${cols.recipient} and ${cols.kind} in ${ABOUT_OWN_POST})))`

/** Whether Gists are open to this member, which a notification about a Gist reply needs. Closed without a gate. */
export const gistsOpenTo = async (gate: Pick<GistsGate, 'access'> | null, memberId: string): Promise<boolean> =>
  gate ? (await gate.access()).member(memberId) : false

export const joins = sql`
  from notifications n
  left join members a on a.id = n.actor_id
  left join posts p on p.id = n.post_id
  left join members s on s.id = n.subject_id
  left join communities c on c.id = n.community_id
  left join ideas i on i.post_id = n.post_id
  left join games.chess_challenges ch on ch.id = n.challenge_id
  left join games.chess_games cg on cg.id = n.game_id
  left join gists ng on ng.id = n.gist_id`

/** The challenge's columns, for `challengeOf`. */
export const challengeColumns = sql`ch.id as challenge_id, ch.rated as challenge_rated,
  ch.clock_limit as challenge_clock_limit, ch.clock_increment as challenge_clock_increment, ch.days as challenge_days,
  n.game_id as game_id`

export type ChallengeColumns = {
  challenge_id: string | null
  challenge_rated: boolean | null
  challenge_clock_limit: number | null
  challenge_clock_increment: number | null
  challenge_days: number | null
  game_id: string | null
}

/** The reminded Gist's columns (gist_reminder), for `reminderGistOf`. */
export const reminderGistColumns = sql`ng.id as reminder_gist_id, ng.title as reminder_gist_title,
  ng.status as reminder_gist_status, ng.scheduled_for as reminder_gist_scheduled_for`

export type ReminderGistColumns = {
  reminder_gist_id: string | null
  reminder_gist_title: string | null
  reminder_gist_status: 'scheduled' | 'live' | 'ended' | null
  reminder_gist_scheduled_for: Date | string | null
}

/** The Gist a reminder is about, from `reminderGistColumns`. */
export const reminderGistOf = (r: ReminderGistColumns): NotificationView['gist'] =>
  r.reminder_gist_id
    ? {
        id: r.reminder_gist_id,
        title: r.reminder_gist_title ?? '',
        status: r.reminder_gist_status ?? 'ended',
        scheduledFor: r.reminder_gist_scheduled_for ? new Date(r.reminder_gist_scheduled_for).toISOString() : null,
      }
    : null

/** A chess challenge as a notification shows it, from `challengeColumns`. */
export const challengeOf = (r: ChallengeColumns): { id: string; phrase: string } | null =>
  r.challenge_id
    ? {
        id: r.challenge_id,
        phrase: challengePhrase({
          rated: Boolean(r.challenge_rated),
          clockLimit: r.challenge_clock_limit,
          clockIncrement: r.challenge_clock_increment,
          days: r.challenge_days,
        }),
      }
    : null

@Injectable()
export class NotificationsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Optional() @Inject(GistsGate) private readonly gate: Pick<GistsGate, 'access'> | null = null,
    @Optional() @Inject(FeatureFlags) private readonly flags: Pick<FeatureFlags, 'isEnabled'> | null = null,
  ) {}

  /** Newest first, cursor-paginated. */
  async list(viewerId: string, limit: number, cursor?: string): Promise<NotificationPage> {
    let before = sql`true`
    if (cursor) {
      const [createdAt, id] = decodeCursor(cursor)
      before = sql`(n.created_at, n.id) < (${createdAt.toISOString()}::timestamptz, ${id}::uuid)`
    }
    const [gistsOn, schoolsOn] = await Promise.all([
      gistsOpenTo(this.gate, viewerId),
      this.flags ? this.flags.isEnabled('findYourSet', viewerId) : false,
    ])
    const shown = postShown(viewerId, gistsOn)
    // A follow's school (docs/adr/0051): its address and the name it goes by now.
    const school = schoolsOn
      ? sql`case when n.kind = 'follow' and n.detail ~ ${TIE_PATTERN} then (
          select json_build_object('slug', o.slug, 'name', (select nm.name from org_names nm where nm.org_id = o.id and not nm.short_form
            order by (nm.to_year is null) desc, nm.to_year desc, nm.created_at limit 1))
          from orgs o where o.id = split_part(n.detail, ':', 2)::uuid
            -- Only while the school is still one of yours.
            and exists(select 1 from member_orgs mo where mo.org_id = o.id and mo.member_id = ${viewerId})) end`
      : sql`null::json`
    const { rows } = await this.db.execute<{
      id: string
      kind: NotificationKind
      created_at: Date
      read_at: Date | null
      detail: string | null
      school: { slug: string; name: string | null } | null
      actor_handle: string | null
      actor_name: string | null
      actor_avatar: string | null
      actor_founder: boolean
      post_id: string | null
      post_text: string | null
      gist_id: string | null
      circle: PostCircle | null
      subject_handle: string | null
      community_slug: string | null
      community_name: string | null
      idea_kind: 'idea' | 'problem' | null
      idea_yours: boolean
    } & ChallengeColumns & ReminderGistColumns>(sql`
      select n.id, n.kind, n.created_at, n.read_at, n.detail,
        a.handle as actor_handle, a.display_name as actor_name, a.avatar_media_id as actor_avatar,
        ${isFounder(sql`a.id`)} as actor_founder,
        case when ${shown} then p.id end as post_id, case when ${shown} then p.text end as post_text, case when ${shown} then p.gist_id end as gist_id,
        case when ${shown} then ${postCircleOf(sql`p.circle_id`)} end as circle, s.handle as subject_handle,
        c.slug as community_slug, c.name as community_name,
        i.kind as idea_kind, coalesce(p.author_id = n.recipient_id, false) as idea_yours, ${challengeColumns}, ${reminderGistColumns},
        ${school} as school
      ${joins}
      where ${visible(viewerId, gistsOn)} and ${before}
      order by n.created_at desc, n.id desc
      limit ${limit + 1}`)

    const page = rows.slice(0, limit).map(
      (r): NotificationView => ({
        id: r.id,
        kind: r.kind,
        createdAt: new Date(r.created_at),
        read: r.read_at !== null,
        actor: r.actor_handle
          ? { handle: r.actor_handle, displayName: r.actor_name, avatar: avatarPath(r.actor_avatar), founder: r.actor_founder }
          : null,
        post: r.post_id ? { id: r.post_id, excerpt: excerpt(r.post_text ?? ''), gistId: r.gist_id, circle: r.circle } : null,
        subjectHandle: r.subject_handle,
        community: r.community_slug ? { slug: r.community_slug, name: r.community_name! } : null,
        // A follow's detail is its school (below), kept from the apps as it is written.
        detail: r.kind === 'follow' ? null : r.detail,
        idea: r.kind === 'idea_status' && r.idea_kind ? { kind: r.idea_kind, yours: r.idea_yours } : null,
        challenge: challengeOf(r),
        game: r.game_id ? { id: r.game_id } : null,
        gist: reminderGistOf(r),
        school: schoolOf(r.detail, r.school),
      }),
    )
    const last = page.at(-1)
    return { notifications: page, cursor: rows.length > limit && last ? encodeCursor(last.createdAt, last.id) : null }
  }

  /**
   * How many unread notifications would show. The recipient is `(select $1)`, a
   * value the planner cannot see, so it plans every member's count alike and
   * Postgres keeps one plan for all. Seeing the member, it judged a member with few
   * notifications cheaper to plan for than the average one (a few members have
   * tens of thousands), and planned the count afresh on every call: 4 to 8 ms
   * each, more than running it (docs/adr/0040).
   */
  async unreadCount(viewerId: string): Promise<number> {
    const gistsOn = await gistsOpenTo(this.gate, viewerId)
    const { rows } = await this.db.execute<{ count: number }>(sql`
      select count(*)::int as count ${joins} where ${visible(viewerId, gistsOn, sql`(select ${viewerId}::uuid)`)} and n.read_at is null`)
    return rows[0]?.count ?? 0
  }

  /**
   * Marks read everything up to `newestSeenId`, the newest notification the
   * member has seen, so one that arrives while they read stays unread. Compared
   * in SQL: the database keeps microseconds that a JavaScript date would lose.
   */
  async markRead(viewerId: string, newestSeenId: string): Promise<void> {
    await this.db.execute(sql`
      update notifications set read_at = now()
      where recipient_id = ${viewerId} and read_at is null
        and created_at <= (select created_at from notifications where id = ${newestSeenId} and recipient_id = ${viewerId})`)
  }

  /** Everything is on until the member turns it off, except email for members who joined before it existed. */
  // `highlights` is there only while the weeklyHighlights flag is on for them.
  async preferences(memberId: string): Promise<NotificationPreferences> {
    const [off, [member], highlightsOffered] = await Promise.all([
      this.db.select({ kind: notificationOptOuts.kind }).from(notificationOptOuts).where(eq(notificationOptOuts.memberId, memberId)),
      this.db.select({ email: members.emailNotifications, highlights: members.weeklyHighlights }).from(members).where(eq(members.id, memberId)),
      this.flags?.isEnabled('weeklyHighlights', memberId) ?? false,
    ])
    return {
      email: member?.email ?? true,
      ...(highlightsOffered ? { highlights: member?.highlights ?? true } : {}),
      ...preferencesWithout(off.map((r) => r.kind)),
    }
  }

  /**
   * Turns kinds on (true) or off (false), and email and weekly highlights on or
   * off; anything left out stays as it is. Only other members' activity can be turned off: asking to
   * turn off a moderation or account notice changes nothing and throws
   * NotOptionalError. Turning email off does not touch the kinds.
   */
  async setPreferences(
    memberId: string,
    changes: Partial<Record<NotificationKind | 'email' | 'highlights', boolean>>,
  ): Promise<NotificationPreferences> {
    const { email, highlights, ...kinds } = changes
    const entries = Object.entries(kinds).filter(([, on]) => on !== undefined)
    const always = entries.map(([kind]) => kind).filter((kind) => !isOptional(kind))
    if (always.length) throw new NotOptionalError(`always sent: ${always.join(', ')}`)
    const turnedOff = entries.filter(([, on]) => !on).map(([kind]) => kind as OptionalNotificationKind)
    const turnedOn = entries.filter(([, on]) => on).map(([kind]) => kind as OptionalNotificationKind)
    await this.db.transaction(async (tx) => {
      if (turnedOff.length) {
        await tx
          .insert(notificationOptOuts)
          .values(turnedOff.map((kind) => ({ memberId, kind })))
          .onConflictDoNothing()
      }
      if (turnedOn.length) {
        await tx
          .delete(notificationOptOuts)
          .where(and(eq(notificationOptOuts.memberId, memberId), inArray(notificationOptOuts.kind, turnedOn)))
      }
      if (email !== undefined) await tx.update(members).set({ emailNotifications: email }).where(eq(members.id, memberId))
      if (highlights !== undefined) await tx.update(members).set({ weeklyHighlights: highlights }).where(eq(members.id, memberId))
    })
    return this.preferences(memberId)
  }
}

/** The start of a post's text, on one line, at most `max` characters. */
export const excerpt = (text: string, max = EXCERPT) => {
  // By code point, so an emoji is never cut in half.
  const chars = [...text.replace(/\s+/g, ' ').trim()]
  return chars.length > max ? `${chars.slice(0, max - 1).join('').trimEnd()}…` : chars.join('')
}
