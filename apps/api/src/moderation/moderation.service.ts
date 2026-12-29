import {
  communities,
  communityMemberships,
  type Db,
  gistMembers,
  gistReportParticipants,
  gists,
  media as mediaTable,
  members,
  moderationActions,
  posts,
  REPORT_REASONS,
  reports,
  STANDARD_COMMUNITY_RULES,
  URGENT_REPORT_REASONS,
} from '@heynaija/db'
import { Inject, Injectable, Logger, Optional } from '@nestjs/common'
import { and, desc, eq, inArray, isNotNull, isNull, notInArray, or, sql } from 'drizzle-orm'
import { managesPhoto } from '../communities/photo-managers.js'
import { circleOpenTo } from '../circles/circle-access.js'
import { countsAsAdult } from '../governance/adult-content.js'
import { memberOpensGist } from '../gists/gist-open.js'
import { GistsService } from '../gists/gists.service.js'
import { avatarPath, communityPhotoPath, MEDIA_JOBS, MediaService, type PlacementJobs } from '../media/media.service.js'
import { localMediaUrls, MEDIA_URLS, type MediaUrls } from '../media/media-urls.js'
import { type NewNotification, notify } from '../notifications/notifications.service.js'
import { communityMark, gifOf, type ImageRow, imagesOf, type PostGif, type PostImage, toPostImages } from '../posts/posts.service.js'
import { VideoService } from '../video/video.service.js'
import { nameIn } from '../schools/schools.service.js'
import { DB } from '../tokens.js'
import { electionReportsFirst } from './election-days.js'
import { type ModeratorLabel, moderatorLabel } from './moderator-labels.js'
import { SAFETY_ALERTS, type SafetyAlerts } from './safety-alerts.js'

export type ReportReason = Exclude<(typeof REPORT_REASONS)[number], 'appeal'>

/** Whether a report needs a person soon: child sexual abuse or exploitation, or other illegal content. */
export const isUrgent = (reason: string): boolean => (URGENT_REPORT_REASONS as readonly string[]).includes(reason)

/** How an urgent reason reads in a safety alert. */
const URGENT_WORDS: Record<(typeof URGENT_REPORT_REASONS)[number], string> = {
  child_safety: 'child sexual abuse or exploitation',
  illegal: 'illegal content',
}
const urgentWords = (reason: string) => URGENT_WORDS[reason as keyof typeof URGENT_WORDS] ?? reason

export const RESOLUTIONS = [
  'dismiss',
  // A safety concern (Settings), dealt with: it names nothing to act on here, so closing it is the decision.
  'handled',
  'remove_post',
  'label_post',
  // Labels the post "Unverified result: check INEC's IReV" (docs/adr/0049): it stays up, for everyone.
  'label_unverified',
  'suspend_member',
  'reinstate_member',
  'remove_avatar',
  'clear_profile',
  'remove_community_photo',
  'end_gist',
] as const
export type Resolution = (typeof RESOLUTIONS)[number]

export class NotAModeratorError extends Error {}
export class ModerationTargetError extends Error {}

/** How many communities may be featured at once: the most the list beside the feed shows. */
export const FEATURED_COMMUNITIES_MAX = 5

/** A community a site moderator makes from the moderation page. */
export type NewCommunity = {
  /** Its address, /c/<slug>. Never changes. */
  slug: string
  name: string
  description: string
  /** One rule a line. Empty: the standard rules the seeded communities started with. */
  rules: string
  /** The handle of its first moderator, appointed as from the roster; null for none yet. */
  moderator: string | null
}

// Reinstating lifts the suspension, but an account waiting to be deleted stays
// off the site until its owner cancels the deletion (docs/adr/0016).
const reinstated = { active: sql<boolean>`${members.deletionRequestedAt} is null`, status: null }

/** What a moderator may act on: everything, or only posts in certain communities. */
export type Scope = { siteWide: boolean; communityIds: string[] }

export type QueueItem = {
  id: string
  reason: (typeof REPORT_REASONS)[number]
  details: string
  createdAt: Date
  /** Null when the upload scanner filed it. */
  reporterHandle: string | null
  /**
   * Sent from Settings (Report a safety concern): about no one post, account, Gist or
   * photo, so the details are all there is. Only site moderators see these.
   */
  concern: boolean
  /** How many open reports there are about the same post or account. */
  reportCount: number
  post: {
    id: string
    text: string
    /**
     * What it said when it was reported, if its author has edited it since
     * (docs/adr/0059); null when it still says what was reported.
     */
    textWhenReported: string | null
    images: PostImage[]
    /** Has a video, shown or held: the queue shows a label, not the video (phase 3). */
    hasVideo: boolean
    /** A GIF by its provider and id: not scanned by us, loaded from the provider, so the queue shows it for the moderator to judge. */
    gif: PostGif | null
    authorHandle: string
    communityName: string | null
    /** Its author counts as an adult, so it can be marked sensitive; a minor's post that needs a mark is removed instead (ADR 0020). */
    markable: boolean
    /** A moderator's label it already carries (docs/adr/0049), shown on the report; null when none. */
    moderatorLabel: ModeratorLabel | null
  } | null
  /** For reports about an account: what the moderator needs to judge it. */
  member: { handle: string; active: boolean; displayName: string | null; bio: string; avatar: string | null } | null
  /** For reports about a community's photo: the photo as reported; `photo` is null once it is no longer published (replaced or removed). */
  communityPhoto: { slug: string; name: string; photo: string | null } | null
  /** For reports about a school on Find your set (docs/adr/0052): which, and whether its details are locked. Site moderators only. */
  school: { slug: string; name: string; locked: boolean } | null
  /** For reports about a Gist: what it was, and who was in it when it was reported. There is no audio. */
  gist: {
    id: string
    title: string
    status: 'scheduled' | 'live' | 'ended'
    hostHandle: string
    communityName: string | null
    startedAt: Date | null
    participants: { handle: string; role: string }[]
  } | null
}

export type LogEntry = {
  id: string
  action: string
  note: string
  createdAt: Date
  actorHandle: string
  postId: string | null
  memberHandle: string | null
  /** Role changes, a new community, its photo: the community concerned. */
  communityName: string | null
  /** Its address, /c/<slug>, so the log can link a community just made. */
  communitySlug: string | null
  /** Ending a Gist: its title. */
  gistTitle: string | null
  /** Locking a school or undoing a change to it (docs/adr/0052): the school, and its address. */
  schoolName: string | null
  schoolSlug: string | null
}

/** A post that carries a moderator's label now (docs/adr/0049), as the moderation page lists it. */
export type LabelledPost = {
  postId: string
  text: string
  label: ModeratorLabel
  authorHandle: string
  communityName: string | null
  /** Deleted by its author or taken down since: the label stays on the record, out of sight. */
  gone: boolean
  /** When it was labelled, and by whom: from the decision log; null if the log has no entry. */
  labelledAt: Date | null
  labelledBy: string | null
}

/** Who moderates each community, for site moderators assigning roles. */
export type ModeratorRoster = { slug: string; name: string; moderators: { handle: string; displayName: string | null }[] }[]

@Injectable()
export class ModerationService {
  private readonly logger = new Logger(ModerationService.name)

  constructor(
    @Inject(DB) private readonly db: Db,
    // Moves taken-down images out of public view. Optional so tests about
    // decisions alone need no storage.
    @Optional() @Inject(MediaService) private readonly media?: MediaService,
    @Optional() @Inject(SAFETY_ALERTS) private readonly alerts?: SafetyAlerts,
    // Ends a reported Gist. Optional so tests of other decisions need no LiveKit.
    @Optional() @Inject(GistsService) private readonly gists?: Pick<GistsService, 'endNow'>,
    // Takes a post's video down with it (ADR 0019 section 4.3). Optional like media.
    @Optional() @Inject(VideoService) private readonly videos?: VideoService,
    // Moves a post's files when a moderator marks it sensitive or takes the mark off (ADR 0025).
    @Optional() @Inject(MEDIA_JOBS) private readonly placement?: PlacementJobs,
    // Signs a marked post's pictures for the moderators reviewing it.
    @Optional() @Inject(MEDIA_URLS) private readonly urls: MediaUrls = localMediaUrls('/media'),
  ) {}

  /**
   * Storage work after a decision is committed. A failure is logged, not thrown:
   * the decision stands and the hourly sweep finishes moving the files.
   */
  private async afterwards(what: string, work: () => Promise<void>): Promise<void> {
    try {
      await work()
    } catch (err) {
      this.logger.error(`${what} failed; the hourly sweep will retry (for a video that is the video sweep, which re-hides a ready video of a removed post or one under an open illegal report): ${(err as Error).message}`)
    }
  }

  async scope(memberId: string): Promise<Scope> {
    const [[member], moderated] = await Promise.all([
      this.db.select({ role: members.role }).from(members).where(eq(members.id, memberId)),
      this.db
        .select({ id: communityMemberships.communityId })
        .from(communityMemberships)
        .innerJoin(communities, eq(communities.id, communityMemberships.communityId))
        .where(
          and(
            eq(communityMemberships.memberId, memberId),
            eq(communityMemberships.role, 'moderator'),
            eq(communities.active, true),
          ),
        ),
    ])
    return { siteWide: member?.role === 'moderator', communityIds: moderated.map((c) => c.id) }
  }

  private async requireModerator(memberId: string): Promise<Scope> {
    const scope = await this.scope(memberId)
    if (!scope.siteWide && scope.communityIds.length === 0) throw new NotAModeratorError()
    return scope
  }

  /**
   * Files a report about a post, an account, a Gist or a community's photo.
   * Reporting the same thing again while the first report is still open changes
   * nothing, unless the new report says it is illegal and the open one did not.
   */
  async report(
    reporterId: string,
    target: { postId: string } | { handle: string } | { gistId: string } | { communitySlug: string },
    reason: ReportReason,
    details = '',
  ): Promise<void> {
    if ('gistId' in target) return this.reportGist(reporterId, target.gistId, reason, details)
    let postId: string | null = null
    let memberId: string | null = null
    let communityId: string | null = null
    let photoMediaId: string | null = null

    if ('communitySlug' in target) {
      const [community] = await this.db
        .select({ id: communities.id, photoMediaId: communities.photoMediaId, mine: managesPhoto(reporterId) })
        .from(communities)
        .where(and(eq(communities.slug, target.communitySlug), eq(communities.active, true)))
      if (!community?.photoMediaId) throw new ModerationTargetError('that community has no photo')
      // Whoever can change the photo can simply remove it.
      if (community.mine) throw new ModerationTargetError('you can remove this photo yourself')
      communityId = community.id
      photoMediaId = community.photoMediaId
    } else if ('postId' in target) {
      const [post] = await this.db
        .select({ id: posts.id, authorId: posts.authorId })
        .from(posts)
        .where(and(
          eq(posts.id, target.postId),
          isNull(posts.deletedAt),
          isNull(posts.removedAt),
          // A circle's post is reported only by someone in the circle (docs/adr/0053).
          circleOpenTo(reporterId, sql`${posts.circleId}`, sql`${posts.authorId}`),
        ))
      if (!post) throw new ModerationTargetError('that post is no longer available')
      if (post.authorId === reporterId) throw new ModerationTargetError('you cannot report your own post')
      postId = post.id
    } else {
      const [member] = await this.db
        .select({ id: members.id })
        .from(members)
        .where(and(eq(members.handle, target.handle), eq(members.active, true)))
        .orderBy(sql`${members.lastSeenAt} desc nulls last`)
        .limit(1)
      if (!member) throw new ModerationTargetError('that member is no longer available')
      if (member.id === reporterId) throw new ModerationTargetError('you cannot report yourself')
      memberId = member.id
    }

    const [existing] = await this.db
      .select({ id: reports.id, reason: reports.reason })
      .from(reports)
      .where(
        and(
          eq(reports.reporterId, reporterId),
          eq(reports.status, 'open'),
          postId
            ? eq(reports.postId, postId)
            : communityId
              ? and(eq(reports.communityId, communityId), eq(reports.photoMediaId, photoMediaId!))
              : eq(reports.memberId, memberId!),
        ),
      )
    if (existing) {
      // The same report again changes nothing, except one now saying the content is illegal or child abuse:
      // that is decided apart and hides a post's video at once, so the open report becomes an urgent one.
      if (!isUrgent(reason) || isUrgent(existing.reason)) return
      await this.db
        .update(reports)
        .set({ reason, ...(details ? { details } : {}) })
        .where(and(eq(reports.id, existing.id), eq(reports.status, 'open')))
    } else {
      await this.db.insert(reports).values({ reporterId, postId, memberId, communityId, photoMediaId, reason, details })
    }
    // Illegal content and child abuse may need taking down and reporting quickly,
    // so a person hears about it rather than waiting for a moderator to open the queue.
    if (isUrgent(reason)) {
      // Unlike an image, a video reported as illegal is hidden at once, pending review (ADR 0019 open question 6).
      if (postId) await this.afterwards(`hiding the video of reported post ${postId}`, async () => void (await this.videos?.hideReportedVideos(postId)))
      await this.alerts?.alert(`A member reported ${urgentWords(reason)}`, [
        postId
          ? `A post (${postId}) was reported for ${urgentWords(reason)}.`
          : communityId
            ? `A community photo (community ${communityId}) was reported for ${urgentWords(reason)}.`
            : `An account (${memberId}) was reported for ${urgentWords(reason)}.`,
        'Reports like this are at the top of the moderation queue.',
      ])
    }
  }

  /**
   * Report a safety concern, from Settings: about no one post, account or Gist, so a
   * member can tell us what they saw or what happened to them, and anything else
   * that is wrong, without leaving the app (Google Play's Child Safety Standards
   * ask for this). Only site moderators see it. A child-safety or illegal-content
   * one alerts whoever handles safety, like any other report of it.
   */
  async reportConcern(reporterId: string, reason: ReportReason, details: string): Promise<void> {
    if (reason === 'needs_label') throw new ModerationTargetError('only a post can be reported as not marked sensitive')
    await this.db.insert(reports).values({ reporterId, reason, details })
    if (isUrgent(reason)) {
      await this.alerts?.alert(`A member reported ${urgentWords(reason)}`, [
        `A member reported ${urgentWords(reason)} through Report a safety concern, not about one post or account. What they wrote is in the moderation queue.`,
        'Reports like this are at the top of the moderation queue.',
      ])
    }
  }

  /**
   * A report about a Gist (docs/adr/0017). Only someone who has been in it may
   * report it, and not its host; a scheduled Gist, which nobody has been in yet,
   * by anyone who can open it (its title is all there is to report). It records
   * who is in the Gist at that moment, the evidence a moderator decides on, since
   * no audio is kept.
   */
  private async reportGist(reporterId: string, gistId: string, reason: ReportReason, details: string): Promise<void> {
    const [gist] = await this.db
      .select({
        hostId: gists.hostId,
        inside: gistMembers.joinedAt,
        waiting: sql<boolean>`${gists.status} = 'scheduled' and ${memberOpensGist(reporterId, sql`${gists.id}`)}`,
      })
      .from(gists)
      .leftJoin(gistMembers, and(eq(gistMembers.gistId, gists.id), eq(gistMembers.memberId, reporterId)))
      .where(eq(gists.id, gistId))
    // The same answer for a Gist that does not exist as for one they were never in.
    if (!gist || !(gist.inside || gist.waiting)) throw new ModerationTargetError('you can only report a Gist you have been in')
    if (gist.hostId === reporterId) throw new ModerationTargetError('you cannot report your own Gist')

    const [existing] = await this.db
      .select({ id: reports.id })
      .from(reports)
      .where(and(eq(reports.reporterId, reporterId), eq(reports.status, 'open'), eq(reports.gistId, gistId)))
    if (existing) return
    await this.db.transaction(async (tx) => {
      const [report] = await tx.insert(reports).values({ reporterId, gistId, reason, details }).returning({ id: reports.id })
      // In the room now: joined, not left, not removed.
      await tx.execute(sql`
        insert into ${gistReportParticipants} (report_id, member_id, role)
        select ${report!.id}, gm.member_id, gm.role from ${gistMembers} gm
        where gm.gist_id = ${gistId} and gm.joined_at is not null and gm.left_at is null and gm.removed_at is null`)
    })
    if (isUrgent(reason)) {
      await this.alerts?.alert(`A member reported ${urgentWords(reason)}`, [
        `A Gist (${gistId}) was reported for ${urgentWords(reason)}.`,
        'Reports like this are at the top of the moderation queue.',
      ])
    }
  }

  /**
   * The member's most recent appeal, so a suspended member can see whether it is
   * still waiting or was turned down. (An accepted appeal reinstates them, and
   * they hear about that as a notification.)
   */
  async latestAppeal(memberId: string): Promise<{ status: 'open' | 'actioned' | 'dismissed'; createdAt: Date; resolvedAt: Date | null } | null> {
    const [row] = await this.db
      .select({ status: reports.status, createdAt: reports.createdAt, resolvedAt: reports.resolvedAt })
      .from(reports)
      .where(and(eq(reports.reporterId, memberId), eq(reports.reason, 'appeal')))
      .orderBy(desc(reports.createdAt))
      .limit(1)
    return row ?? null
  }

  /**
   * A suspended member asks for the decision to be looked at again. One open
   * appeal at a time. Not while the account is waiting to be deleted: they can
   * cancel the deletion first (docs/adr/0016).
   */
  async appeal(memberId: string, message: string): Promise<void> {
    const [member] = await this.db
      .select({ active: members.active, deletionRequestedAt: members.deletionRequestedAt })
      .from(members)
      .where(eq(members.id, memberId))
    if (member?.deletionRequestedAt) {
      throw new ModerationTargetError('an account waiting to be deleted cannot appeal; cancel the deletion first')
    }
    if (!member || member.active) throw new ModerationTargetError('only a suspended account can appeal')

    const [existing] = await this.db
      .select({ id: reports.id })
      .from(reports)
      .where(and(eq(reports.reporterId, memberId), eq(reports.reason, 'appeal'), eq(reports.status, 'open')))
    if (existing) return
    await this.db.insert(reports).values({ reporterId: memberId, memberId, reason: 'appeal', details: message })
  }

  /**
   * Open reports this moderator may act on: child abuse and illegal content first,
   * then false election information around polling days (election-days.ts), then
   * oldest first.
   */
  async queue(moderatorId: string, now = new Date()): Promise<QueueItem[]> {
    const scope = await this.requireModerator(moderatorId)
    const electionFirst = electionReportsFirst(now)
    const rows = await this.db.execute<{
      id: string
      reason: QueueItem['reason']
      details: string
      created_at: Date
      reporter_handle: string | null
      report_count: number
      post_id: string | null
      post_text: string | null
      post_text_reported: string | null
      post_images: ImageRow[]
      post_has_video: boolean | null
      post_gif: PostGif | null
      post_author: string | null
      post_author_adult: boolean | null
      post_label: string | null
      community_name: string | null
      member_handle: string | null
      member_active: boolean | null
      member_name: string | null
      member_bio: string | null
      member_avatar: string | null
      community_slug: string | null
      community_title: string | null
      photo_media_id: string | null
      photo_status: string | null
      gist_id: string | null
      gist_title: string | null
      gist_status: 'scheduled' | 'live' | 'ended' | null
      gist_host: string | null
      gist_community: string | null
      gist_started_at: Date | null
      gist_participants: { handle: string; role: string }[] | null
      school_slug: string | null
      school_name: string | null
      school_locked: boolean | null
    }>(sql`
      select r.id, r.reason, r.details, r.created_at, rep.handle as reporter_handle,
        (select count(*)::int from reports o where o.status = 'open'
          and (o.id = r.id
            or (r.post_id is not null and o.post_id = r.post_id)
            or (r.gist_id is not null and o.gist_id = r.gist_id)
            or (r.community_id is not null and o.community_id = r.community_id and o.photo_media_id = r.photo_media_id)
            or (r.org_id is not null and o.org_id = r.org_id)
            or (r.post_id is null and r.gist_id is null and r.community_id is null and o.post_id is null and o.gist_id is null
              and o.community_id is null and o.member_id = r.member_id))) as report_count,
        p.id as post_id, p.text as post_text,
        (select v.text from post_versions v where v.post_id = p.id and v.replaced_at > r.created_at order by v.number limit 1) as post_text_reported,
        ${imagesOf(sql`p.id`)} as post_images,
        exists(select 1 from media vm where vm.post_id = p.id and vm.kind = 'post_video' and vm.status in ('ready', 'quarantined')) as post_has_video, ${gifOf('p')} as post_gif, pa.handle as post_author,
        case when p.id is null then null else ${countsAsAdult(sql`p.author_id`)} end as post_author_adult, p.moderator_label as post_label, c.name as community_name,
        tm.handle as member_handle, tm.active as member_active, tm.display_name as member_name,
        tm.bio as member_bio, tm.avatar_media_id as member_avatar,
        g.id as gist_id, g.title as gist_title, g.status as gist_status, gh.handle as gist_host, gc.name as gist_community,
        g.started_at as gist_started_at,
        case when g.id is null then null else (
          select coalesce(json_agg(json_build_object('handle', pm.handle, 'role', grp.role)
            order by grp.role = 'host' desc, grp.role = 'cohost' desc, grp.role = 'speaker' desc, pm.handle), '[]'::json)
          from gist_report_participants grp join members pm on pm.id = grp.member_id
          where grp.report_id = r.id) end as gist_participants,
        rc.slug as community_slug, rc.name as community_title, r.photo_media_id, ph.status as photo_status,
        so.slug as school_slug, case when so.id is null then null else ${nameIn(sql`so.id`, null)} end as school_name,
        so.locked_at is not null as school_locked
      from reports r
      left join members rep on rep.id = r.reporter_id
      left join posts p on p.id = r.post_id
      left join members pa on pa.id = p.author_id
      left join communities c on c.id = p.community_id
      left join members tm on tm.id = r.member_id
      left join gists g on g.id = r.gist_id
      left join members gh on gh.id = g.host_id
      left join communities gc on gc.id = g.community_id
      left join communities rc on rc.id = r.community_id
      left join media ph on ph.id = r.photo_media_id
      left join orgs so on so.id = r.org_id
      where r.status = 'open'
        and (${scope.siteWide} or coalesce(p.community_id, g.community_id) in ${scope.communityIds.length ? sql`(${sql.join(scope.communityIds.map((id) => sql`${id}`), sql`, `)})` : sql`(null)`})
      order by r.reason in (${sql.join(URGENT_REPORT_REASONS.map((r) => sql`${r}`), sql`, `)}) desc,
        ${electionFirst ? sql`r.reason = 'false_election_info' desc,` : sql``} r.created_at asc
      limit 200`)

    return rows.rows.map((r) => ({
      id: r.id,
      reason: r.reason,
      details: r.details,
      createdAt: new Date(r.created_at),
      reporterHandle: r.reporter_handle,
      concern: !r.post_id && !r.member_handle && !r.gist_id && !r.community_slug && !r.school_slug,
      reportCount: r.report_count,
      post: r.post_id
        ? { id: r.post_id, text: r.post_text!, textWhenReported: r.post_text_reported, images: toPostImages(r.post_images, this.urls), hasVideo: r.post_has_video === true, gif: r.post_gif, authorHandle: r.post_author!, communityName: r.community_name, markable: r.post_author_adult === true, moderatorLabel: moderatorLabel(r.post_label) }
        : null,
      member: r.member_handle
        ? {
            handle: r.member_handle,
            active: r.member_active!,
            displayName: r.member_name,
            bio: r.member_bio ?? '',
            avatar: avatarPath(r.member_avatar),
          }
        : null,
      communityPhoto: r.community_slug
        ? { slug: r.community_slug, name: r.community_title!, photo: r.photo_status === 'ready' ? communityPhotoPath(r.photo_media_id) : null }
        : null,
      school: r.school_slug ? { slug: r.school_slug, name: r.school_name ?? '', locked: r.school_locked === true } : null,
      gist: r.gist_id
        ? {
            id: r.gist_id,
            title: r.gist_title!,
            status: r.gist_status!,
            hostHandle: r.gist_host!,
            communityName: r.gist_community,
            startedAt: r.gist_started_at ? new Date(r.gist_started_at) : null,
            participants: r.gist_participants ?? [],
          }
        : null,
    }))
  }

  /**
   * Decides a report. Every other open report about the same post or account is
   * closed with it, and the decision is written to the log.
   */
  async resolve(moderatorId: string, reportId: string, resolution: Resolution, note = ''): Promise<void> {
    const scope = await this.requireModerator(moderatorId)
    // A Gist is ended before the decision is written, so a LiveKit failure leaves
    // the report open to try again (GistsService.endNow).
    if (resolution === 'end_gist') await this.endReportedGist(scope, reportId)

    let removedAvatar: string | null = null
    let removedPost: string | null = null
    let labelledPost: string | null = null
    let removedCommunityPhoto: string | null = null
    let dismissedCommunityPhoto: string | null = null
    let dismissedPost: string | null = null

    await this.db.transaction(async (tx) => {
      const [report] = await tx
        .select({
          id: reports.id,
          reason: reports.reason,
          postId: reports.postId,
          memberId: reports.memberId,
          communityId: reports.communityId,
          photoMediaId: reports.photoMediaId,
          gistId: reports.gistId,
          orgId: reports.orgId,
          postAuthorId: posts.authorId,
          postAuthorAdult: countsAsAdult(sql`${posts.authorId}`),
          postLabel: posts.moderatorLabel,
          postCommunityId: posts.communityId,
          gistCommunityId: gists.communityId,
        })
        .from(reports)
        .leftJoin(posts, eq(posts.id, reports.postId))
        .leftJoin(gists, eq(gists.id, reports.gistId))
        .where(and(eq(reports.id, reportId), eq(reports.status, 'open')))
        .for('update', { of: reports })
      if (!report) throw new ModerationTargetError('that report is already resolved')

      const community = report.postCommunityId ?? report.gistCommunityId
      const inScope = scope.siteWide || (community !== null && scope.communityIds.includes(community))
      if (!inScope) throw new NotAModeratorError()

      const targetMemberId = report.memberId ?? report.postAuthorId
      let action: (typeof moderationActions.$inferInsert)['action']

      // Sent from Settings (Report a safety concern): nothing here to act on, only to close once dealt with.
      const concern = !report.postId && !report.memberId && !report.gistId && !report.communityId && !report.orgId
      // About a school (docs/adr/0052): dealt with on the school's own pages (lock, undo now), then closed here.
      const school = report.orgId !== null
      if (school && resolution !== 'dismiss' && resolution !== 'handled') {
        throw new ModerationTargetError('a school report is dealt with on the school’s pages, then closed as handled or dismissed')
      }

      if (resolution === 'dismiss') {
        action = 'dismiss_report'
        dismissedCommunityPhoto = report.photoMediaId
        dismissedPost = report.postId
      } else if (resolution === 'handled') {
        if (!concern && !school) throw new ModerationTargetError('only a safety concern or a school report is closed as handled; decide this one by what it is about')
        action = 'close_report'
      } else if (resolution === 'end_gist') {
        // Ended already, by endReportedGist.
        if (!report.gistId) throw new ModerationTargetError('this report is not about a Gist')
        action = 'end_gist'
      } else if (resolution === 'remove_post') {
        if (!report.postId) throw new ModerationTargetError('this report is not about a post')
        await tx.update(posts).set({ removedAt: new Date() }).where(eq(posts.id, report.postId))
        action = 'remove_post'
        removedPost = report.postId
      } else if (resolution === 'label_post') {
        // Marked sensitive (ADR 0020): it stays up, for adults only, and its author cannot take the mark off.
        if (!report.postId) throw new ModerationTargetError('this report is not about a post')
        // Only an adult's post carries a mark; a minor's that needs one is removed instead.
        if (!report.postAuthorAdult) throw new ModerationTargetError('its author is not counted as an adult, so it cannot be marked sensitive; remove it if it needs a mark')
        await tx.update(posts).set({ adultLabel: 'moderator' }).where(eq(posts.id, report.postId))
        action = 'label_post'
        labelledPost = report.postId
      } else if (resolution === 'label_unverified') {
        // "Unverified result: check INEC's IReV" (docs/adr/0049): it stays up for everyone who could see
        // it, with the label, and is never recommended. Unlike the sensitive mark it hides nothing, so
        // any author's post can carry it.
        if (!report.postId) throw new ModerationTargetError('this report is not about a post')
        if (report.postLabel) throw new ModerationTargetError('that post already has a moderator’s label')
        await tx.update(posts).set({ moderatorLabel: 'unverified_result' }).where(eq(posts.id, report.postId))
        action = 'label_unverified'
      } else if (resolution === 'remove_community_photo') {
        // Like any takedown of a community's photo, this is for site moderators only.
        if (!scope.siteWide) throw new NotAModeratorError()
        if (!report.communityId) throw new ModerationTargetError('this report is not about a community photo')
        const [current] = await tx
          .select({ photoMediaId: communities.photoMediaId })
          .from(communities)
          .where(eq(communities.id, report.communityId))
          .for('update')
        action = 'remove_community_photo'
        if (current?.photoMediaId && current.photoMediaId === report.photoMediaId) {
          await tx.update(communities).set({ photoMediaId: null }).where(eq(communities.id, report.communityId))
          removedCommunityPhoto = current.photoMediaId
        } else {
          // Replaced or removed since. Never take down a different photo; but if the
          // reported one is already out of public view, the report is settled by that.
          const [gone] = await tx
            .select({ status: mediaTable.status })
            .from(mediaTable)
            .where(eq(mediaTable.id, report.photoMediaId!))
          if (gone?.status !== 'quarantined' && gone?.status !== 'deleted') {
            throw new ModerationTargetError('that photo has already been replaced or removed')
          }
        }
      } else if (resolution === 'remove_avatar' || resolution === 'clear_profile') {
        // Changing someone's profile is for site moderators only, like suspension.
        if (!scope.siteWide) throw new NotAModeratorError()
        if (!report.memberId) throw new ModerationTargetError('this report is not about an account')
        const [target] = await tx
          .select({ avatarMediaId: members.avatarMediaId })
          .from(members)
          .where(eq(members.id, report.memberId))
          .for('update')
        if (resolution === 'remove_avatar') {
          if (!target?.avatarMediaId) throw new ModerationTargetError('that account has no profile photo')
          await tx.update(members).set({ avatarMediaId: null }).where(eq(members.id, report.memberId))
          removedAvatar = target.avatarMediaId
        } else {
          await tx.update(members).set({ displayName: null, bio: '' }).where(eq(members.id, report.memberId))
        }
        action = resolution
      } else {
        // Suspending and reinstating accounts is for site moderators only.
        if (!scope.siteWide) throw new NotAModeratorError()
        if (!targetMemberId) throw new ModerationTargetError('this report has no account to act on')
        const suspend = resolution === 'suspend_member'
        if (suspend) await this.assertSuspendable(tx, moderatorId, targetMemberId)
        await tx
          .update(members)
          .set(suspend ? { active: false, status: 'suspended' } : reinstated)
          .where(eq(members.id, targetMemberId))
        action = suspend ? 'suspend_member' : 'reinstate_member'
      }

      // A safety concern is about nothing another report could share, so it closes alone.
      const sameTarget = concern
        ? eq(reports.id, report.id)
        : report.orgId
          ? eq(reports.orgId, report.orgId)
          : report.postId
          ? eq(reports.postId, report.postId)
          : report.gistId
            ? eq(reports.gistId, report.gistId)
            : report.communityId
              ? and(eq(reports.communityId, report.communityId), eq(reports.photoMediaId, report.photoMediaId!))
              : and(isNull(reports.postId), isNull(reports.gistId), isNull(reports.communityId), eq(reports.memberId, report.memberId!))
      const closed = await tx
        .update(reports)
        .set({ status: resolution === 'dismiss' ? 'dismissed' : 'actioned', resolvedAt: new Date(), resolvedBy: moderatorId })
        .where(
          and(
            eq(reports.status, 'open'),
            or(
              eq(reports.id, report.id),
              // Dismissing a report that is not about illegal content or child abuse must not close such a report
              // on the same post: that one is decided on its own, and the video it hid stays hidden until then.
              resolution === 'dismiss' && !isUrgent(report.reason)
                ? and(sameTarget, notInArray(reports.reason, [...URGENT_REPORT_REASONS]))
                : sameTarget,
            ),
          ),
        )
        .returning({ reporterId: reports.reporterId, reason: reports.reason })

      // Tell the people affected. A suspended member cannot read notifications, so
      // suspension and a rejected appeal show on their account page instead.
      const told: NewNotification[] = []
      if (action === 'remove_post' && report.postAuthorId) {
        told.push({ recipientId: report.postAuthorId, kind: 'post_removed', postId: report.postId, detail: report.reason })
      }
      if (action === 'label_post' && report.postAuthorId) {
        told.push({ recipientId: report.postAuthorId, kind: 'post_labelled', postId: report.postId })
      }
      if (action === 'label_unverified' && report.postAuthorId) {
        told.push({ recipientId: report.postAuthorId, kind: 'post_unverified', postId: report.postId })
      }
      if (action === 'reinstate_member' && targetMemberId) {
        told.push({ recipientId: targetMemberId, kind: 'account_reinstated' })
      }
      if ((action === 'remove_avatar' || action === 'clear_profile') && targetMemberId) {
        told.push({ recipientId: targetMemberId, kind: action === 'remove_avatar' ? 'avatar_removed' : 'profile_cleared' })
      }
      const reporters = new Set(
        closed.flatMap((r) => (r.reason !== 'appeal' && r.reporterId ? [r.reporterId] : [])),
      )
      for (const reporterId of reporters) {
        told.push({
          recipientId: reporterId,
          kind: 'report_resolved',
          postId: report.postId,
          subjectId: report.postId ? null : report.memberId,
          communityId: report.communityId,
          // A Gist report or a safety concern names no post or member, so the wording needs telling apart.
          // A school report reads like a safety concern's, so the apps need no new wording.
          detail: `${report.gistId ? 'gist_' : concern || school ? 'concern_' : ''}${resolution === 'dismiss' ? 'dismissed' : 'actioned'}`,
        })
      }
      await notify(tx, told)

      await tx.insert(moderationActions).values({
        actorId: moderatorId,
        action,
        postId: report.postId,
        memberId: targetMemberId,
        communityId: report.communityId,
        reportId: report.id,
        gistId: report.gistId,
        orgId: report.orgId,
        note,
      })
    })

    if (removedPost) {
      const postId = removedPost
      await this.afterwards(`quarantining images of post ${postId}`, async () => void (await this.media?.quarantinePostImages(postId)))
      await this.afterwards(`quarantining the video of post ${postId}`, async () => void (await this.videos?.quarantinePostVideos(postId)))
    }
    if (labelledPost) {
      // Its pictures and video leave the public bucket (ADR 0025).
      const postId = labelledPost
      await this.afterwards(`queueing the move of post ${postId}'s media to the private place`, async () => void (await this.placement?.placePostMedia(postId)))
    }
    if (removedCommunityPhoto) {
      const mediaId = removedCommunityPhoto
      await this.afterwards(`quarantining community photo ${mediaId}`, async () => void (await this.media?.quarantineCommunityPhoto(mediaId)))
    }
    if (dismissedCommunityPhoto && this.media) {
      // A photo replaced or removed while reported was kept only for this decision.
      // Still the community's photo, it stays; if deleting fails, it stays private.
      const mediaId = dismissedCommunityPhoto
      await this.media.discardClearedCommunityPhoto(mediaId).catch((err: Error) => {
        this.logger.error(`deleting dismissed community photo ${mediaId} failed; its files stay private: ${err.message}`)
      })
    }
    if (dismissedPost) {
      // A video hidden by an illegal report comes back when the report is dismissed (unless something else keeps it down).
      const postId = dismissedPost
      await this.afterwards(`releasing the video of dismissed post ${postId}`, async () => void (await this.videos?.releaseIfCleared(postId)))
    }
    if (removedAvatar) {
      const mediaId = removedAvatar
      await this.afterwards(`quarantining profile photo ${mediaId}`, async () => void (await this.media?.quarantineAvatar(mediaId)))
    }
  }

  /**
   * Takes a community's photo out of public view, keeping the files privately.
   * Site moderators only; the community's own moderators can replace or remove
   * the photo themselves but a takedown is a logged decision.
   */
  async removeCommunityPhoto(moderatorId: string, slug: string, note = ''): Promise<void> {
    if (!(await this.requireModerator(moderatorId)).siteWide) throw new NotAModeratorError()
    const removed = await this.db.transaction(async (tx) => {
      const [community] = await tx
        .select({ id: communities.id, photoMediaId: communities.photoMediaId })
        .from(communities)
        .where(eq(communities.slug, slug))
        .for('update')
      if (!community) throw new ModerationTargetError(`no community "${slug}"`)
      if (!community.photoMediaId) throw new ModerationTargetError('that community has no photo')
      await tx.update(communities).set({ photoMediaId: null }).where(eq(communities.id, community.id))
      // Reports about this photo are settled by its removal; their reporters hear.
      const closed = await tx
        .update(reports)
        .set({ status: 'actioned', resolvedAt: new Date(), resolvedBy: moderatorId })
        .where(
          and(eq(reports.status, 'open'), eq(reports.communityId, community.id), eq(reports.photoMediaId, community.photoMediaId)),
        )
        .returning({ id: reports.id, reporterId: reports.reporterId })
      const reporters = new Set(closed.flatMap((r) => (r.reporterId ? [r.reporterId] : [])))
      await notify(
        tx,
        [...reporters].map((recipientId) => ({
          recipientId,
          kind: 'report_resolved' as const,
          communityId: community.id,
          detail: 'actioned',
        })),
      )
      await tx.insert(moderationActions).values({
        actorId: moderatorId,
        action: 'remove_community_photo',
        communityId: community.id,
        reportId: closed[0]?.id,
        note,
      })
      return community.photoMediaId
    })
    await this.afterwards(`quarantining community photo ${removed}`, async () => void (await this.media?.quarantineCommunityPhoto(removed)))
  }

  /** Ends the Gist a report is about, if this moderator may decide that report. */
  private async endReportedGist(scope: Scope, reportId: string): Promise<void> {
    const [report] = await this.db
      .select({ gistId: reports.gistId, communityId: gists.communityId, status: gists.status })
      .from(reports)
      .leftJoin(gists, eq(gists.id, reports.gistId))
      .where(and(eq(reports.id, reportId), eq(reports.status, 'open')))
    if (!report) throw new ModerationTargetError('that report is already resolved')
    if (!report.gistId) throw new ModerationTargetError('this report is not about a Gist')
    if (!scope.siteWide && !(report.communityId !== null && scope.communityIds.includes(report.communityId))) {
      throw new NotAModeratorError()
    }
    if (report.status === 'ended') return
    if (!this.gists) throw new ModerationTargetError('Gists are not running here')
    await this.gists.endNow(report.gistId)
  }

  private async assertSuspendable(tx: Pick<Db, 'select'>, moderatorId: string, targetId: string): Promise<void> {
    if (targetId === moderatorId) throw new ModerationTargetError('you cannot suspend yourself')
    const [target] = await tx.select({ role: members.role }).from(members).where(eq(members.id, targetId))
    // A site moderator has to be demoted (pnpm mod:revoke) before they can be suspended.
    if (target?.role === 'moderator') throw new ModerationTargetError('site moderators cannot be suspended')
  }

  /** Puts back a post a moderator took down. Site moderators only. */
  async restorePost(moderatorId: string, postId: string, note = ''): Promise<void> {
    if (!(await this.requireModerator(moderatorId)).siteWide) throw new NotAModeratorError()
    const restored = await this.db
      .update(posts)
      .set({ removedAt: null })
      .where(and(eq(posts.id, postId), sql`${posts.removedAt} is not null`))
      .returning({ authorId: posts.authorId })
    if (restored.length === 0) throw new ModerationTargetError('that post is not removed')
    await this.db.insert(moderationActions).values({ actorId: moderatorId, action: 'restore_post', postId, note })
    await notify(this.db, [{ recipientId: restored[0]!.authorId, kind: 'post_restored', postId }])
    await this.afterwards(`releasing images of post ${postId}`, async () => void (await this.media?.releasePostImages(postId)))
    await this.afterwards(`releasing the video of post ${postId}`, async () => void (await this.videos?.releasePostVideos(postId)))
  }

  /**
   * Takes a moderator's sensitive mark off a post, on appeal (ADR 0020). Site
   * moderators only. The author's own mark is theirs to take off, and in a
   * community marked sensitive the post keeps the community's.
   */
  async unlabelPost(moderatorId: string, postId: string, note = ''): Promise<void> {
    if (!(await this.requireModerator(moderatorId)).siteWide) throw new NotAModeratorError()
    const unlabelled = await this.db
      .update(posts)
      .set({ adultLabel: communityMark(sql`"posts"."community_id"`) })
      .where(and(eq(posts.id, postId), eq(posts.adultLabel, 'moderator')))
      .returning({ id: posts.id })
    if (unlabelled.length === 0) throw new ModerationTargetError('that post has no mark from a moderator')
    await this.db.insert(moderationActions).values({ actorId: moderatorId, action: 'unlabel_post', postId, note })
    // Back on the public path with the mark gone (ADR 0025).
    await this.afterwards(`queueing the move of post ${postId}'s media to the public place`, async () => void (await this.placement?.placePostMedia(postId)))
  }

  /**
   * Takes a moderator's label off a post (docs/adr/0049). Site moderators only,
   * as for the sensitive mark. The author is not told, as for the sensitive mark.
   */
  async unlabelUnverified(moderatorId: string, postId: string, note = ''): Promise<void> {
    if (!(await this.requireModerator(moderatorId)).siteWide) throw new NotAModeratorError()
    await this.db.transaction(async (tx) => {
      const unlabelled = await tx
        .update(posts)
        .set({ moderatorLabel: null })
        .where(and(eq(posts.id, postId), eq(posts.moderatorLabel, 'unverified_result')))
        .returning({ authorId: posts.authorId })
      if (unlabelled.length === 0) throw new ModerationTargetError('that post has no Unverified result label')
      await tx.insert(moderationActions).values({ actorId: moderatorId, action: 'unlabel_unverified', postId, memberId: unlabelled[0]!.authorId, note })
    })
  }

  /**
   * The posts that carry a moderator's label now (docs/adr/0049), newest label
   * first, for site moderators to find and take off. The decision log holds only
   * the latest decisions, so on a busy day a label falls out of it within hours.
   */
  async labelledPosts(moderatorId: string, limit = 200): Promise<LabelledPost[]> {
    if (!(await this.requireModerator(moderatorId)).siteWide) throw new NotAModeratorError()
    const { rows } = await this.db.execute<{
      id: string
      text: string
      label: string
      author_handle: string
      community_name: string | null
      removed: boolean
      labelled_at: Date | null
      labelled_by: string | null
    }>(sql`
      select p.id, p.text, p.moderator_label as label, a.handle as author_handle, c.name as community_name,
        (p.deleted_at is not null or p.removed_at is not null) as removed, l.created_at as labelled_at, lm.handle as labelled_by
      from posts p
      join members a on a.id = p.author_id
      left join communities c on c.id = p.community_id
      left join lateral (
        select ma.created_at, ma.actor_id from moderation_actions ma
        where ma.post_id = p.id and ma.action = 'label_unverified'
        order by ma.created_at desc limit 1
      ) l on true
      left join members lm on lm.id = l.actor_id
      where p.moderator_label is not null
      order by l.created_at desc nulls last, p.created_at desc, p.id desc
      limit ${limit}`)
    return rows.flatMap((r) => {
      const label = moderatorLabel(r.label)
      return label
        ? [{
            postId: r.id,
            text: r.text,
            label,
            authorHandle: r.author_handle,
            communityName: r.community_name,
            gone: r.removed,
            labelledAt: r.labelled_at ? new Date(r.labelled_at) : null,
            labelledBy: r.labelled_by,
          }]
        : []
    })
  }

  /**
   * Suspends or reinstates an account directly, without a report. Site
   * moderators only. An account waiting to be deleted can be suspended too, so
   * cancelling the deletion does not bring it back (docs/adr/0016).
   */
  async setSuspended(moderatorId: string, handle: string, suspended: boolean, note = ''): Promise<void> {
    if (!(await this.requireModerator(moderatorId)).siteWide) throw new NotAModeratorError()
    const [target] = await this.db
      .select({ id: members.id })
      .from(members)
      .where(
        and(
          eq(members.handle, handle),
          isNull(members.deletedAt),
          suspended ? sql`${members.status} is distinct from 'suspended'` : eq(members.status, 'suspended'),
        ),
      )
      .orderBy(sql`${members.lastSeenAt} desc nulls last`)
      .limit(1)
    if (!target) throw new ModerationTargetError(suspended ? 'no active member with that handle' : 'no suspended member with that handle')
    if (suspended) await this.assertSuspendable(this.db, moderatorId, target.id)

    await this.db
      .update(members)
      .set(suspended ? { active: false, status: 'suspended' } : reinstated)
      .where(eq(members.id, target.id))
    await this.db.insert(moderationActions).values({
      actorId: moderatorId,
      action: suspended ? 'suspend_member' : 'reinstate_member',
      memberId: target.id,
      note,
    })
    if (!suspended) await notify(this.db, [{ recipientId: target.id, kind: 'account_reinstated' }])
  }

  /** Recent decisions. Community moderators see only their own. */
  async log(moderatorId: string, limit = 50): Promise<LogEntry[]> {
    const scope = await this.requireModerator(moderatorId)
    const rows = await this.db.execute<{
      id: string
      action: string
      note: string
      created_at: Date
      actor_handle: string
      post_id: string | null
      member_handle: string | null
      community_name: string | null
      community_slug: string | null
      gist_title: string | null
      school_name: string | null
      school_slug: string | null
    }>(sql`
      select a.id, a.action, a.note, a.created_at, actor.handle as actor_handle, a.post_id, tm.handle as member_handle,
        c.name as community_name, c.slug as community_slug, g.title as gist_title,
        so.slug as school_slug, case when so.id is null then null else ${nameIn(sql`so.id`, null)} end as school_name
      from moderation_actions a
      join members actor on actor.id = a.actor_id
      left join members tm on tm.id = a.member_id
      left join communities c on c.id = a.community_id
      left join gists g on g.id = a.gist_id
      left join orgs so on so.id = a.org_id
      where ${scope.siteWide} or a.actor_id = ${moderatorId}
      order by a.created_at desc
      limit ${limit}`)
    return rows.rows.map((r) => ({
      id: r.id,
      action: r.action,
      note: r.note,
      createdAt: new Date(r.created_at),
      actorHandle: r.actor_handle,
      postId: r.post_id,
      memberHandle: r.member_handle,
      communityName: r.community_name,
      communitySlug: r.community_slug,
      gistTitle: r.gist_title,
      schoolName: r.school_name,
      schoolSlug: r.school_slug,
    }))
  }

  // --- Roles: site-wide ones only from the mod:grant / mod:revoke commands; community ones from the roster too ---

  private async memberIdForHandle(handle: string): Promise<string> {
    const [member] = await this.db
      .select({ id: members.id })
      .from(members)
      .where(eq(members.handle, handle))
      .orderBy(sql`${members.lastSeenAt} desc nulls last`)
      .limit(1)
    if (!member) throw new ModerationTargetError(`no member @${handle} (they must have signed in at least once)`)
    return member.id
  }

  async setSiteModerator(handle: string, on: boolean): Promise<void> {
    const id = await this.memberIdForHandle(handle)
    await this.db.update(members).set({ role: on ? 'moderator' : 'member' }).where(eq(members.id, id))
  }

  /**
   * A site moderator makes someone a community moderator, or stops them being
   * one. Logged, and the member is told. Site-wide roles are not assignable here:
   * they stay a command-line job for whoever runs the service.
   */
  async assignCommunityModerator(actorId: string, handle: string, slug: string, on: boolean, note = ''): Promise<void> {
    if (!(await this.requireModerator(actorId)).siteWide) throw new NotAModeratorError()
    const memberId = await this.memberIdForHandle(handle)
    const [community] = await this.db
      .select({
        id: communities.id,
        isModerator: sql<boolean>`exists(select 1 from community_memberships cm where cm.community_id = "communities"."id" and cm.member_id = ${memberId} and cm.role = 'moderator')`,
      })
      .from(communities)
      .where(and(eq(communities.slug, slug), eq(communities.active, true)))
    if (!community) throw new ModerationTargetError(`no community "${slug}"`)
    if (community.isModerator === on) {
      throw new ModerationTargetError(on ? `@${handle} already moderates it` : `@${handle} does not moderate it`)
    }
    const [target] = await this.db.select({ active: members.active }).from(members).where(eq(members.id, memberId))
    if (on && !target?.active) throw new ModerationTargetError('a suspended account cannot be a moderator')

    await this.setCommunityModerator(handle, slug, on)
    await this.db.insert(moderationActions).values({
      actorId,
      action: on ? 'grant_community_moderator' : 'revoke_community_moderator',
      memberId,
      communityId: community.id,
      note,
    })
    await notify(this.db, [
      { recipientId: memberId, kind: on ? 'moderator_granted' : 'moderator_revoked', communityId: community.id },
    ])
  }

  /**
   * A site moderator makes a new community, such as a department's group or a
   * club, and may name its first moderator at the same time. Both are logged, and
   * the moderator is told, as when appointed from the roster. Nothing is made if
   * the address or the name is taken, or the moderator cannot be one.
   */
  async createCommunity(actorId: string, input: NewCommunity, note = ''): Promise<{ slug: string }> {
    if (!(await this.requireModerator(actorId)).siteWide) throw new NotAModeratorError()
    const moderatorId = input.moderator ? await this.memberIdForHandle(input.moderator) : null
    if (moderatorId) {
      const [target] = await this.db.select({ active: members.active }).from(members).where(eq(members.id, moderatorId))
      if (!target?.active) throw new ModerationTargetError('a suspended account cannot be a moderator')
    }
    // Two lists showing the same name would leave members guessing which is which.
    const [sameName] = await this.db
      .select({ id: communities.id })
      .from(communities)
      .where(and(eq(communities.active, true), sql`lower(${communities.name}) = lower(${input.name})`))
    if (sameName) throw new ModerationTargetError(`there is already a community called ${input.name}`)

    const communityId = await this.db.transaction(async (tx) => {
      const [made] = await tx
        .insert(communities)
        .values({ slug: input.slug, name: input.name, description: input.description, rules: input.rules || STANDARD_COMMUNITY_RULES })
        .onConflictDoNothing({ target: communities.slug })
        .returning({ id: communities.id })
      // Taken by another community, a closed one included: an address keeps its posts' links.
      if (!made) throw new ModerationTargetError(`the address /c/${input.slug} is taken`)
      // The clock, not the transaction's start, so the log lists the appointment after the community.
      await tx
        .insert(moderationActions)
        .values({ actorId, action: 'create_community', communityId: made.id, note, createdAt: sql`clock_timestamp()` })
      if (moderatorId) {
        await tx.insert(communityMemberships).values({ communityId: made.id, memberId: moderatorId, role: 'moderator' })
        await tx.insert(moderationActions).values({
          actorId,
          action: 'grant_community_moderator',
          memberId: moderatorId,
          communityId: made.id,
          createdAt: sql`clock_timestamp()`,
        })
      }
      return made.id
    })
    if (moderatorId) await notify(this.db, [{ recipientId: moderatorId, kind: 'moderator_granted', communityId }])
    return { slug: input.slug }
  }

  /**
   * A site moderator chooses the featured communities, in order: they come first
   * in every list of communities. An empty list features none. Each community
   * newly featured or moved is logged as feature_community, each taken off as
   * unfeature_community, with the moderator's note.
   */
  async setFeaturedCommunities(actorId: string, slugs: string[], note = ''): Promise<void> {
    if (!(await this.requireModerator(actorId)).siteWide) throw new NotAModeratorError()
    if (slugs.length > FEATURED_COMMUNITIES_MAX) throw new ModerationTargetError(`at most ${FEATURED_COMMUNITIES_MAX} communities are featured`)
    if (new Set(slugs).size !== slugs.length) throw new ModerationTargetError('a community is chosen twice')
    const open = slugs.length
      ? await this.db
          .select({ id: communities.id, slug: communities.slug })
          .from(communities)
          .where(and(eq(communities.active, true), inArray(communities.slug, slugs)))
      : []
    const missing = slugs.find((slug) => !open.some((c) => c.slug === slug))
    if (missing) throw new ModerationTargetError(`there is no open community at /c/${missing}`)
    const ids = slugs.map((slug) => open.find((c) => c.slug === slug)!.id)

    await this.db.transaction(async (tx) => {
      const before = await tx
        .select({ id: communities.id, rank: communities.featuredRank })
        .from(communities)
        .where(isNotNull(communities.featuredRank))
        .for('update')
      // Cleared first, so a community moving to another's place never meets it there.
      await tx.update(communities).set({ featuredRank: null }).where(isNotNull(communities.featuredRank))
      const was = new Map(before.map((row) => [row.id, row.rank]))
      for (const [index, id] of ids.entries()) {
        await tx.update(communities).set({ featuredRank: index + 1 }).where(eq(communities.id, id))
        if (was.get(id) === index + 1) continue
        await tx
          .insert(moderationActions)
          .values({ actorId, action: 'feature_community', communityId: id, note, createdAt: sql`clock_timestamp()` })
      }
      for (const { id } of before.filter((row) => !ids.includes(row.id))) {
        await tx
          .insert(moderationActions)
          .values({ actorId, action: 'unfeature_community', communityId: id, note, createdAt: sql`clock_timestamp()` })
      }
    })
  }

  /** Every active community and its moderators. Site moderators only. */
  async moderatorRoster(actorId: string): Promise<ModeratorRoster> {
    if (!(await this.requireModerator(actorId)).siteWide) throw new NotAModeratorError()
    const { rows } = await this.db.execute<{
      slug: string
      name: string
      moderators: { handle: string; displayName: string | null }[]
    }>(sql`
      select c.slug, c.name,
        coalesce((select json_agg(json_build_object('handle', m.handle, 'displayName', m.display_name) order by m.handle)
          from community_memberships cm join members m on m.id = cm.member_id and m.active
          where cm.community_id = c.id and cm.role = 'moderator'), '[]'::json) as moderators
      from communities c
      where c.active
      order by c.name`)
    return rows
  }

  /** Granting also joins the member to the community if they had not already. */
  async setCommunityModerator(handle: string, slug: string, on: boolean): Promise<void> {
    const memberId = await this.memberIdForHandle(handle)
    const [community] = await this.db.select({ id: communities.id }).from(communities).where(eq(communities.slug, slug))
    if (!community) throw new ModerationTargetError(`no community "${slug}"`)

    if (on) {
      await this.db
        .insert(communityMemberships)
        .values({ communityId: community.id, memberId, role: 'moderator' })
        .onConflictDoUpdate({
          target: [communityMemberships.communityId, communityMemberships.memberId],
          set: { role: 'moderator' },
        })
    } else {
      await this.db
        .update(communityMemberships)
        .set({ role: 'member' })
        .where(and(eq(communityMemberships.communityId, community.id), eq(communityMemberships.memberId, memberId)))
    }
  }
}
