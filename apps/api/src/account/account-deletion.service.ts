import { ageAssurances, type Db, governanceAuditLog, identityVerifications, members, privacyRequests } from '@heynaija/db'
import { Inject, Injectable, Logger, Optional } from '@nestjs/common'
import { and, asc, eq, inArray, isNull, lte, or, type SQL, sql } from 'drizzle-orm'
import { AppleTokensService } from '../apple/apple-tokens.service.js'
import { AuthService } from '../auth/auth.service.js'
import { EMAIL_ADDRESSES, type EmailAddresses } from '../email/addresses.js'
import type { Env } from '../env.js'
import { removeFromAllowLists } from '../flags/feature-flags.js'
import { GistsService } from '../gists/gists.service.js'
import { ACCOUNT_MEDIA_KINDS, MediaService } from '../media/media.service.js'
import { VideoService } from '../video/video.service.js'
import { HANDLE_HOLD_DAYS, MembersService } from '../members/members.service.js'
import { DB, ENV } from '../tokens.js'
import { DAY_MS, OPEN_REQUEST } from './privacy-requests.service.js'

/**
 * What an erased account's handle becomes. Never a real handle: Kratos allows
 * only [a-z0-9_], so no /u/ address, lookup or @mention can reach it.
 */
export const tombstoneHandle = (memberId: string) => `deleted-${memberId.slice(0, 8).toLowerCase()}`

export type DeletionErrorCode = 'no_member' | 'site_moderator' | 'erased' | 'too_late' | 'not_due' | 'still_active' | 'no_request'

export class AccountDeletionError extends Error {
  constructor(
    readonly code: DeletionErrorCode,
    message: string,
  ) {
    super(message)
  }
}

export const DELETION_NOTICES = Symbol('DELETION_NOTICES')

/** What Games does before an account's rows go (docs/adr/0028): gives its Lichess token back to Lichess. */
export const GAMES_ERASER = Symbol('GAMES_ERASER')
export interface GamesEraser {
  revokeFor(memberId: string): Promise<void>
}

/** Emails about a deletion. Optional: without them nothing is emailed. */
export interface DeletionNotices {
  /** The deletion was asked for: when the account will be erased, and how to cancel. */
  scheduled(memberId: string, scheduledFor: Date): Promise<void>
  /** To the address the account had, once it is erased. */
  erased(email: string): Promise<void>
}

export type DeletionState = { state: 'none' } | { state: 'scheduled'; scheduledFor: Date } | { state: 'erased' }

/**
 * Deleting an account, start to finish (docs/adr/0016): asked for, the account
 * leaves the site at once; ACCOUNT_DELETION_GRACE_DAYS later it is erased,
 * unless its owner cancels first. Self-service and operators go through here.
 * Logs carry member IDs only, never emails, handles or content.
 */
@Injectable()
export class AccountDeletionService {
  private readonly logger = new Logger(AccountDeletionService.name)

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(ENV) private readonly env: Pick<Env, 'ACCOUNT_DELETION_GRACE_DAYS' | 'PRIVACY_REQUEST_DUE_DAYS'>,
    @Inject(AuthService) private readonly auth: Pick<AuthService, 'revokeAllSessions' | 'deactivateIdentity' | 'deleteIdentity'>,
    @Inject(EMAIL_ADDRESSES) private readonly addresses: EmailAddresses,
    @Inject(MediaService) private readonly media: Pick<MediaService, 'eraseFilesOf'>,
    @Inject(MembersService) private readonly memberships: Pick<MembersService, 'holdHandle'>,
    @Inject(GistsService) private readonly gists: Pick<GistsService, 'endHostedBy'>,
    @Optional() @Inject(DELETION_NOTICES) private readonly notices?: DeletionNotices,
    // Their videos out of storage (ADR 0019). Optional like the notices: tests and the CLI that never erase need none.
    @Optional() @Inject(VideoService) private readonly videos?: Pick<VideoService, 'eraseFilesOf'>,
    // Sign in with Apple revoked (ADR 0026). Optional likewise.
    @Optional() @Inject(AppleTokensService) private readonly apple?: Pick<AppleTokensService, 'revokeFor'>,
    @Optional() @Inject(GAMES_ERASER) private readonly games?: GamesEraser,
  ) {}

  async state(memberId: string): Promise<DeletionState> {
    const [member] = await this.db
      .select({ scheduledFor: members.deletionScheduledFor, deletedAt: members.deletedAt })
      .from(members)
      .where(eq(members.id, memberId))
    if (member?.deletedAt) return { state: 'erased' }
    return member?.scheduledFor ? { state: 'scheduled', scheduledFor: member.scheduledFor } : { state: 'none' }
  }

  /** The accounts whose erase is due and not yet done, longest waiting first. */
  async due(now = new Date()): Promise<string[]> {
    const rows = await this.db
      .select({ id: members.id })
      .from(members)
      .where(and(lte(members.deletionScheduledFor, now), isNull(members.deletedAt)))
      .orderBy(asc(members.deletionScheduledFor))
    return rows.map((r) => r.id)
  }

  /**
   * Takes the account off the site and schedules its erase, recorded as a
   * privacy request: a new one, or `requestId`, a deletion request recorded when
   * it arrived by email (so its due date runs from then). `immediate` (operators
   * only) erases it within the hour. Asking again changes nothing, except that
   * `immediate` brings the erase forward and `requestId` is linked to the
   * account, so the erase completes it too. A site moderator cannot ask for
   * themselves: they are demoted first (`pnpm mod:revoke`), as before a suspension.
   */
  async request(
    memberId: string,
    {
      channel,
      handledBy = null,
      immediate = false,
      requestId,
    }: { channel: 'self_service' | 'email'; handledBy?: string | null; immediate?: boolean; requestId?: string },
    now = new Date(),
  ): Promise<{ scheduledFor: Date; alreadyRequested: boolean }> {
    const result = await this.db.transaction(async (tx) => {
      const [member] = await tx
        .select({
          role: members.role,
          deletionRequestedAt: members.deletionRequestedAt,
          deletionScheduledFor: members.deletionScheduledFor,
          deletedAt: members.deletedAt,
        })
        .from(members)
        .where(eq(members.id, memberId))
        .for('update')
      if (!member) throw new AccountDeletionError('no_member', 'no such member')
      if (member.deletedAt) throw new AccountDeletionError('erased', 'that account has already been erased')
      if (channel === 'self_service' && member.role === 'moderator') {
        throw new AccountDeletionError('site_moderator', 'a site moderator cannot delete their own account; ask to be demoted first')
      }
      // The request recorded when the email arrived becomes this account's, scheduled
      // now or before: the erase completes it either way.
      const link = async (id: string) => {
        const linked = await tx
          .update(privacyRequests)
          .set({ memberId, status: 'in_progress', handledBy })
          .where(
            and(
              eq(privacyRequests.id, id),
              eq(privacyRequests.kind, 'deletion'),
              inArray(privacyRequests.status, OPEN_REQUEST),
              or(isNull(privacyRequests.memberId), eq(privacyRequests.memberId, memberId)),
            ),
          )
          .returning({ id: privacyRequests.id })
        if (!linked.length) throw new AccountDeletionError('no_request', 'no open deletion request with that ID for this account')
      }

      if (member.deletionRequestedAt && member.deletionScheduledFor) {
        if (requestId) await link(requestId)
        if (!immediate || member.deletionScheduledFor <= now) return { scheduledFor: member.deletionScheduledFor, alreadyRequested: true }
        await tx.update(members).set({ deletionScheduledFor: now }).where(eq(members.id, memberId))
        return { scheduledFor: now, alreadyRequested: true }
      }

      const scheduledFor = immediate ? now : new Date(now.getTime() + this.env.ACCOUNT_DELETION_GRACE_DAYS * DAY_MS)
      // `status` is left alone: a suspension outlives a cancelled deletion. Going
      // inactive moves their likes, replies and reposts out of the counts, in this
      // transaction (members_active_counts, migrations 0011 and 0015).
      await tx
        .update(members)
        .set({ active: false, deletionRequestedAt: now, deletionScheduledFor: scheduledFor })
        .where(eq(members.id, memberId))
      if (requestId) {
        await link(requestId)
      } else {
        await tx.insert(privacyRequests).values({
          memberId,
          kind: 'deletion',
          channel,
          status: 'in_progress',
          receivedAt: now,
          dueBy: new Date(now.getTime() + this.env.PRIVACY_REQUEST_DUE_DAYS * DAY_MS),
          handledBy,
        })
      }
      return { scheduledFor, alreadyRequested: false }
    })

    // Signed out everywhere. If Kratos cannot be reached they stay signed in but
    // shut out (SessionGuard reads `active` on every request), and the erase
    // ends their sessions again.
    try {
      await this.auth.revokeAllSessions(memberId)
    } catch (err) {
      this.logger.warn(`could not end the sessions of member ${memberId}; the erase will: ${(err as Error).message}`)
    }
    if (!result.alreadyRequested && this.notices) {
      try {
        await this.notices.scheduled(memberId, result.scheduledFor)
      } catch (err) {
        // Not the message: a mail server's can name the address it refused.
        this.logger.warn(`could not email member ${memberId} that their deletion is scheduled: ${(err as Error).name}`)
      }
    }
    return result
  }

  /**
   * Called off before the erase. Back on the site unless suspended: deletion and
   * suspension are separate. False if no deletion was asked for.
   */
  async cancel(memberId: string, now = new Date()): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const [member] = await tx
        .select({
          status: members.status,
          deletionRequestedAt: members.deletionRequestedAt,
          deletionScheduledFor: members.deletionScheduledFor,
          deletedAt: members.deletedAt,
        })
        .from(members)
        .where(eq(members.id, memberId))
        .for('update')
      if (!member) throw new AccountDeletionError('no_member', 'no such member')
      if (!member.deletionRequestedAt) return false
      // The erase locks the same row, so a cancel cannot slip in once it has begun.
      if (member.deletedAt || !member.deletionScheduledFor || member.deletionScheduledFor <= now) {
        throw new AccountDeletionError('too_late', 'the account is already being erased')
      }
      // Going active again puts their likes, replies and reposts back in the counts.
      await tx
        .update(members)
        .set({ deletionRequestedAt: null, deletionScheduledFor: null, active: member.status !== 'suspended' })
        .where(eq(members.id, memberId))
      await tx
        .update(privacyRequests)
        .set({ status: 'cancelled', closedAt: now })
        .where(and(eq(privacyRequests.memberId, memberId), eq(privacyRequests.kind, 'deletion'), inArray(privacyRequests.status, OPEN_REQUEST)))
      return true
    })
  }

  /**
   * Erases an account whose deletion is due. Safe to repeat after a failure at
   * any step: each step done already changes nothing, and `deleted_at` is set
   * only once all of them are done, so the erase job keeps trying until then.
   */
  async erase(memberId: string, now = new Date()): Promise<'erased' | 'already_erased' | 'cancelled'> {
    const [member] = await this.db
      .select({
        deletionRequestedAt: members.deletionRequestedAt,
        deletionScheduledFor: members.deletionScheduledFor,
        deletedAt: members.deletedAt,
      })
      .from(members)
      .where(eq(members.id, memberId))
    if (!member) throw new AccountDeletionError('no_member', 'no such member')
    if (member.deletedAt) return 'already_erased'
    if (!member.deletionRequestedAt) return 'cancelled'
    if (!member.deletionScheduledFor || member.deletionScheduledFor > now) throw new AccountDeletionError('not_due', 'that deletion is not due yet')

    // 1. The address for the last email, while Kratos still has it (null once the
    //    identity is switched off or deleted).
    const email = await this.addresses.addressFor(memberId)
    // 2. Signed out everywhere, in case they signed in during the grace period.
    await this.auth.revokeAllSessions(memberId)
    // 3. A live Gist they host ends, room and all: once its rows go, nothing would close the room.
    await this.gists.endHostedBy(memberId)
    //    And a linked Lichess account's token goes back to Lichess, while it can still be read.
    await this.games?.revokeFor(memberId)
    // 3b. Sign in with Apple revoked, as Apple requires, while its token is still kept.
    await this.apple?.revokeFor(memberId)
    // 4. Everything in the app's database.
    const erased = await this.eraseRows(memberId, now)
    if (!erased) return 'cancelled'
    // 5. Their images out of storage and the CDN's cache; evidence kept privately.
    await this.media.eraseFilesOf(memberId)
    await this.videos?.eraseFilesOf(memberId)
    // 6. The last email, then the identity switched off, which hides its address
    //    from step 1: a retry after that sends nothing. Only a failure between the
    //    two can send it twice.
    if (email && this.notices) {
      await this.notices.erased(email)
      await this.auth.deactivateIdentity(memberId)
    }
    // 7. The sign-in account: email, sign-in methods and any session left.
    await this.auth.deleteIdentity(memberId)
    // 8. Done.
    await this.db.transaction(async (tx) => {
      await tx.update(members).set({ deletedAt: now }).where(and(eq(members.id, memberId), isNull(members.deletedAt)))
      await tx
        .update(privacyRequests)
        .set({ status: 'completed', closedAt: now })
        .where(and(eq(privacyRequests.memberId, memberId), eq(privacyRequests.kind, 'deletion'), inArray(privacyRequests.status, OPEN_REQUEST)))
    })
    this.logger.log(`erased member ${memberId}`)
    return 'erased'
  }

  /**
   * One transaction doing what the inventory in docs/adr/0016 says for each
   * table. Every statement can run twice. False if the deletion was cancelled
   * before the row could be locked.
   */
  private async eraseRows(memberId: string, now: Date): Promise<boolean> {
    const orphaned = await this.db.transaction(async (tx) => {
      const [member] = await tx
        .select({
          handle: members.handle,
          active: members.active,
          deletionRequestedAt: members.deletionRequestedAt,
          deletionScheduledFor: members.deletionScheduledFor,
        })
        .from(members)
        .where(eq(members.id, memberId))
        .for('update')
      if (!member?.deletionRequestedAt) return null
      if (!member.deletionScheduledFor || member.deletionScheduledFor > now) throw new AccountDeletionError('not_due', 'that deletion is not due yet')
      // The counters were settled when the account went inactive, and the
      // triggers below count active members only. Erasing an active account
      // would leave its likes and replies counted for good.
      if (member.active) throw new AccountDeletionError('still_active', `member ${memberId} is active; it cannot be erased`)

      const run = (query: SQL) => tx.execute(query)
      // Posts kept as evidence: taken down by a moderator, or reported at any time.
      const evidence = sql`(select p.id from posts p where p.author_id = ${memberId} and (p.removed_at is not null
        or exists(select 1 from reports r where r.post_id = p.id)
        or exists(select 1 from moderation_actions a where a.post_id = p.id)))`
      const ordinary = sql`(select id from posts where author_id = ${memberId} and id not in ${evidence})`
      const own = sql`(select id from posts where author_id = ${memberId})`

      // Images: kept while they are evidence, and so is the photo while a report
      // about the account is open. The rest are marked deleted; their files go
      // after the transaction (MediaService.eraseFilesOf). Only their own kinds of
      // image: a community photo they uploaded is the community's and stays.
      await run(sql`update media set status = 'deleted'
        where owner_id = ${memberId} and status in ('pending', 'processing', 'ready')
          and kind in (${sql.join(ACCOUNT_MEDIA_KINDS.map((kind) => sql`${kind}`), sql`, `)})
          and not (kind = 'post_image' and post_id is not null and post_id in ${evidence})
          and not (kind = 'avatar' and id is not distinct from (select avatar_media_id from members where id = ${memberId})
            and exists(select 1 from reports r where r.member_id = ${memberId} and r.post_id is null
              and r.status = 'open' and r.reason <> 'appeal'))`)

      // Videos (ADR 0019): the same rule as images. Kept while the post is evidence (a still-public one is
      // moved to the private bucket afterwards), as is a blocked one; every other, of any state, is marked
      // deleted and its files, scan results and renditions go after the transaction (VideoService.eraseFilesOf).
      await run(sql`update media set status = 'deleted'
        where owner_id = ${memberId} and kind = 'post_video'
          and status in ('pending', 'uploading', 'processing', 'ready', 'quarantined', 'rejected', 'failed')
          and not (post_id is not null and post_id in ${evidence})`)

      // Posts stay as rows: the parents of other people's replies, and what
      // reports, likes and notifications point at. The author is inactive, so
      // setting deleted_at changes no reply count.
      await run(sql`update posts set deleted_at = coalesce(deleted_at, ${now}::timestamptz) where author_id = ${memberId} and id in ${evidence}`)
      await run(sql`update posts set deleted_at = coalesce(deleted_at, ${now}::timestamptz), text = '', text_links = null, edited_at = null, link_url = null, quote_post_id = null, gif_provider = null, gif_id = null, gif_alt = null
        where author_id = ${memberId} and id not in ${evidence}`)
      await run(sql`delete from post_mentions where member_id = ${memberId} or post_id in ${ordinary}`)
      await run(sql`delete from post_hashtags where post_id in ${ordinary}`)
      // What their posts said before they edited them (docs/adr/0059).
      await run(sql`delete from post_versions where post_id in ${ordinary}`)
      await run(sql`update ideas set title = '' where post_id in ${ordinary}`)
      await run(sql`delete from problem_details where post_id in ${own}`)
      // A poll on an ordinary post goes with it (options and votes cascade); one on an
      // evidence post stays until the retention sweep.
      await run(sql`delete from post_polls where post_id in ${ordinary}`)
      await run(sql`update communities set pinned_post_id = null where pinned_post_id in ${own}`)

      // What they did. The member is inactive, so the like and repost triggers change no count.
      await run(sql`delete from likes where member_id = ${memberId}`)
      await run(sql`delete from reposts where member_id = ${memberId}`)
      // Their votes in polls: inactive, so the vote trigger changes no count either.
      await run(sql`delete from poll_votes where member_id = ${memberId}`)
      await run(sql`delete from bookmarks where member_id = ${memberId}`)
      await run(sql`delete from idea_votes where member_id = ${memberId}`)
      await run(sql`delete from follows where follower_id = ${memberId} or followee_id = ${memberId}`)
      // The stories they followed, and everyone's follows of their stories (docs/adr/0024).
      await run(sql`delete from story_follows where member_id = ${memberId} or story_id in ${own}`)
      // The bells they rang on others' profiles, and everyone's on theirs (docs/adr/0047).
      await run(sql`delete from profile_bells where member_id = ${memberId} or author_id = ${memberId}`)
      // Their schools and years (docs/adr/0050). Schools, names and places they added
      // stay on the list for the others who went there, without their name on them.
      await run(sql`delete from member_orgs where member_id = ${memberId}`)
      // "I don't know this person" (docs/adr/0051), said by them or about them.
      await run(sql`delete from org_unknowns where member_id = ${memberId} or other_id = ${memberId}`)
      // Their choices about their circles (docs/adr/0053). Who is in a circle is worked out from
      // member_orgs, gone above; their posts in circles go with their other posts.
      await run(sql`delete from circle_choices where member_id = ${memberId}`)
      await run(sql`update orgs set created_by = null where created_by = ${memberId}`)
      await run(sql`update org_names set created_by = null where created_by = ${memberId}`)
      await run(sql`update org_sites set created_by = null where created_by = ${memberId}`)
      // Their answers to changes (docs/adr/0052) go; changes they suggested stay in the
      // schools' history without their name.
      await run(sql`delete from org_change_votes where member_id = ${memberId}`)
      await run(sql`update org_changes set proposed_by = null where proposed_by = ${memberId}`)
      await run(sql`delete from blocks where blocker_id = ${memberId} or blocked_id = ${memberId}`)
      await run(sql`delete from mutes where muter_id = ${memberId} or muted_id = ${memberId}`)

      // Communities they alone moderated, to log once it is done: site moderators
      // cover every community, but someone should appoint a new one.
      const { rows: unmoderated } = await tx.execute<{ slug: string }>(sql`
        select c.slug from community_memberships cm join communities c on c.id = cm.community_id and c.active
        where cm.member_id = ${memberId} and cm.role = 'moderator'
          and not exists(select 1 from community_memberships o join members m on m.id = o.member_id and m.active
            where o.community_id = cm.community_id and o.role = 'moderator' and o.member_id <> ${memberId})`)
      await run(sql`delete from community_memberships where member_id = ${memberId}`)

      // Gists (docs/adr/0017). One they hosted is nothing without its host and title, so
      // it goes with everyone's place in it; it has already ended if it was live
      // (GistsService.reconcile disconnects an inactive member, then ends a Gist whose
      // host has been gone two minutes). A Gist someone reported, or a moderator ended,
      // stays as evidence, like a reported post: its title and host (the tombstone); who
      // was in it is the report's own record (gist_report_participants), which stays. One
      // with replies from other members stays too, its title blanked: their replies are theirs,
      // and PostsService reads them only through a Gist whose host is still a member.
      // Their place in other people's Gists goes; `role_changed_by` and `removed_by`
      // naming them stay, pointing at the tombstone. A Gist of theirs still scheduled is
      // ended (GistsService.endHostedBy did so first; this covers a retry), and the
      // reminders on their Gists go, as do their own reminders on other people's.
      await run(sql`update gists set status = 'ended', ended_at = coalesce(ended_at, ${now}::timestamptz) where host_id = ${memberId} and status = 'scheduled'`)
      await run(sql`delete from gist_reminders where member_id = ${memberId} or gist_id in (select id from gists where host_id = ${memberId})`)
      await run(sql`delete from gist_members where gist_id in (select id from gists where host_id = ${memberId})`)
      await run(sql`update gists set title = 'Deleted Gist'
        where host_id = ${memberId} and id in (select gist_id from posts where gist_id is not null and author_id <> ${memberId})
          and id not in (select gist_id from reports where gist_id is not null)
          and id not in (select gist_id from moderation_actions where gist_id is not null)`)
      await run(sql`update posts set gist_id = null
        where author_id = ${memberId} and gist_id in (select id from gists where host_id = ${memberId}
          and id not in (select gist_id from reports where gist_id is not null)
          and id not in (select gist_id from moderation_actions where gist_id is not null)
          and id not in (select gist_id from posts where gist_id is not null and author_id <> ${memberId}))`)
      await run(sql`delete from gists where host_id = ${memberId}
        and id not in (select gist_id from reports where gist_id is not null)
        and id not in (select gist_id from moderation_actions where gist_id is not null)
        and id not in (select gist_id from posts where gist_id is not null)`)
      await run(sql`delete from gist_members where member_id = ${memberId}`)

      // Games (docs/adr/0028): their stats, scores, entries and game history go.
      // Competitions they created as a moderator stay, pointing at the tombstone,
      // like other moderators' records; so do the result posts, as posts.
      await run(sql`delete from games.game_events where member_id = ${memberId}`)
      await run(sql`delete from games.competition_entries where member_id = ${memberId}`)
      await run(sql`delete from games.season_scores where member_id = ${memberId}`)
      await run(sql`delete from games.game_profiles where member_id = ${memberId}`)
      // Chess (docs/adr/0028): the linked Lichess account and any linking under way, and
      // every challenge they sent or got (their notifications go with them).
      // Their games go too (notifications with them); The Arbiter's threads and results stay, as
      // posts naming the tombstone.
      await run(sql`delete from games.chess_games where white_id = ${memberId} or black_id = ${memberId}`)
      await run(sql`delete from games.chess_challenges where challenger_id = ${memberId} or challenged_id = ${memberId}`)
      await run(sql`delete from games.lichess_link_attempts where member_id = ${memberId}`)
      await run(sql`delete from games.lichess_accounts where member_id = ${memberId}`)
      // Keno (docs/adr/0028, phase 4): their tickets. The rounds are shared and stay.
      await run(sql`delete from games.keno_tickets where member_id = ${memberId}`)
      // Their Game Score (phase 5) and any competition invitations.
      await run(sql`delete from games.xp_totals where member_id = ${memberId}`)
      await run(sql`delete from games.competition_invites where member_id = ${memberId}`)
      // A community's Lichess team they linked (phase 6) stays linked; who linked it is forgotten.
      await run(sql`update games.community_teams set linked_by = null where linked_by = ${memberId}`)
      // Trivia (phase 7): their answers and round results go; other players' places, points and
      // firsts stay as published, a first they held naming the tombstone. Rounds they hosted: any
      // not over are called off; finished ones keep their rows with the questions blanked and
      // no poster, as their posts' text is. The Arbiter's posts stay, as posts.
      await run(sql`delete from games.trivia_answers where member_id = ${memberId}`)
      await run(sql`delete from games.trivia_results where member_id = ${memberId}`)
      await run(sql`
        update games.trivia_rounds set status = 'cancelled', ended_at = coalesce(ended_at, ${now}::timestamptz), version = version + 1
        where host_id = ${memberId} and status in ('draft', 'scheduled', 'live', 'reviewing')`)
      await run(sql`update games.trivia_rounds set title = '', poster_image_id = null, poster_alt = '' where host_id = ${memberId}`)
      await run(sql`
        update games.trivia_questions set prompt = '', choices = null, correct_choice = null, accepted = null, explanation = null, image_id = null, image_alt = ''
        where round_id in (select id from games.trivia_rounds where host_id = ${memberId})`)

      await run(sql`delete from notifications where recipient_id = ${memberId} or actor_id = ${memberId}`)
      await run(sql`delete from notification_opt_outs where member_id = ${memberId}`)
      await run(sql`delete from push_subscriptions where member_id = ${memberId}`)
      await run(sql`delete from push_devices where member_id = ${memberId}`)
      await run(sql`delete from apple_tokens where member_id = ${memberId}`)
      await run(sql`delete from profile_badges where member_id = ${memberId}`)
      await run(sql`delete from invite_redemptions where identity_id = ${memberId}`)
      // Their place on feature flags' allow-lists goes. Flag changes they made as a
      // site moderator stay in the flag log, which names members by ID, so it shows
      // the tombstone.
      await removeFromAllowLists(tx, memberId)
      // Reports about them and the ones they made stay, as evidence. An appeal
      // still open has nothing left to decide.
      await run(sql`update reports set status = 'dismissed', resolved_at = ${now}
        where reporter_id = ${memberId} and reason = 'appeal' and status = 'open'`)

      // Handles: old holds that have run out go; the one they have now is held for
      // HANDLE_HOLD_DAYS, so nobody can take it straight away (docs/adr/0004).
      // Renames are refused while a deletion is pending, so it is the one Kratos has.
      // A hold has run out by the erase's own `now`, as in RetentionService.sweep.
      await run(sql`delete from released_handles
        where member_id = ${memberId} and released_at <= ${now}::timestamptz - make_interval(days => ${HANDLE_HOLD_DAYS})`)
      if (member.handle !== tombstoneHandle(memberId)) await this.memberships.holdHandle(memberId, member.handle, tx)

      // The age record goes; the audit log keeps that an 18+ declaration was made,
      // and when. A live identity verification is revoked so the person can verify
      // another account; its row stays as the record (switched off: none exist).
      await tx.delete(ageAssurances).where(eq(ageAssurances.memberId, memberId))
      const revoked = await tx
        .update(identityVerifications)
        .set({ status: 'revoked', revokedAt: now, outcome: 'member_deleted' })
        .where(and(eq(identityVerifications.memberId, memberId), inArray(identityVerifications.status, ['pending', 'verified'])))
        .returning({ id: identityVerifications.id })
      if (revoked.length) {
        await tx.insert(governanceAuditLog).values({ subjectId: memberId, event: 'verification_revoked', reason: 'member_deleted', createdAt: now })
      }

      // The tombstone: nothing personal left, still there for everything that points at it.
      await tx
        .update(members)
        .set({
          handle: tombstoneHandle(memberId),
          displayName: null,
          bio: '',
          avatarMediaId: null,
          role: 'member',
          lastSeenAt: null,
          onboardedAt: null,
          emailNotifications: false,
          lastNotificationEmailAt: null,
          weeklyHighlights: false,
          highlightsSettledAt: null,
          highlightsSentAt: null,
          pinnedPostId: null,
        })
        .where(eq(members.id, memberId))
      return unmoderated.map((r) => r.slug)
    })
    if (orphaned === null) return false
    if (orphaned.length) this.logger.warn(`erasing member ${memberId} left communities with no moderator: ${orphaned.join(', ')}`)
    return true
  }
}
