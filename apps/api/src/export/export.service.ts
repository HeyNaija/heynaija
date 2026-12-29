import {
  ageAssurances,
  blocks,
  bookmarks,
  communities,
  communityMemberships,
  communityTeams,
  competitionEntries,
  competitionInvites,
  competitions,
  type Db,
  follows,
  gameProfiles,
  gameSeasons,
  governanceMemberships,
  ideas,
  ideaVotes,
  lichessAccounts,
  identityVerifications,
  likes,
  media,
  members,
  moderationActions,
  mutes,
  notificationOptOuts,
  notifications,
  pollOptions,
  pollVotes,
  postMentions,
  postVersions,
  postPolls,
  posts,
  problemDetails,
  pushDevices,
  pushSubscriptions,
  reports,
  kenoTickets,
  reposts,
  seasonScores,
  storyFollows,
  profileBells,
  memberOrgs,
  circleChoices,
  orgChanges,
  orgChangeVotes,
  orgNames,
  orgSites,
  orgUnknowns,
  orgs,
  gistReminders,
  gists,
  xpTotals,
} from '@heynaija/db'
import { circleNameOf } from '../circles/circle-access.js'
import { Inject, Injectable, Optional } from '@nestjs/common'
import { aliasedTable, and, asc, eq, isNotNull, or, sql } from 'drizzle-orm'
import { avatarPath } from '../media/media.service.js'
import { localMediaUrls, MEDIA_URLS, type MediaUrls } from '../media/media-urls.js'
import { masterKey, posterKey } from '../video/video-keys.js'
import { adultContentAllowed } from '../governance/adult-content.js'
import { gistsOpenTo, postShown, preferencesWithout } from '../notifications/notifications.service.js'
import { GistsGate } from '../gists/gists-enabled.guard.js'
import { describeTime } from '../games/chess/time-controls.js'
import { DB } from '../tokens.js'

/** Bumped whenever the shape below changes, so people and tools can tell exports apart. */
export const EXPORT_FORMAT = 'heynaija-export/36'

/**
 * Everything HeyNaija holds about one member, for them to download (PLAN.md §1:
 * members own their data). It covers what they made and chose; other people's
 * data appears only as handles (who they follow, who follows them). Reports made
 * about them are left out, because those carry the reporter's identity; the
 * moderation decisions taken on their account and posts are included.
 */
@Injectable()
export class ExportService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Optional() @Inject(GistsGate) private readonly gate: Pick<GistsGate, 'access'> | null = null,
    // A marked post's pictures and video are private (ADR 0025): their URLs are signed for the author.
    @Optional() @Inject(MEDIA_URLS) private readonly urls: MediaUrls = localMediaUrls('/media'),
  ) {}

  async export(memberId: string, email: string | null) {
    const db = this.db
    const gistsOn = await gistsOpenTo(this.gate, memberId)
    const [me] = await db.select().from(members).where(eq(members.id, memberId))
    if (!me) return null

    const other = aliasedTable(members, 'other')

    const [
      ownPosts,
      images,
      videos,
      mentioned,
      earlierWords,
      createdPollOptions,
      pollVotesCast,
      liked,
      reposted,
      saved,
      sentIdeas,
      votedFor,
      following,
      followers,
      followedStories,
      bells,
      reminders,
      muted,
      blocked,
      joined,
      reported,
      decisions,
      received,
      turnedOff,
      pushedTo,
      pushedToApps,
      ageRecords,
      verifications,
      [membership],
    ] = await Promise.all([
      db
        .select({
          id: posts.id,
          text: posts.text,
          createdAt: posts.createdAt,
          editedAt: posts.editedAt,
          replyTo: posts.replyParentId,
          quoteOf: posts.quotePostId,
          storyOf: posts.storyId,
          replyAudience: posts.replyAudience,
          community: communities.slug,
          // The circle it was posted in (docs/adr/0053), by name, or null.
          circle: circleNameOf(sql`${posts.circleId}`),
          deletedAt: posts.deletedAt,
          removedByModeratorAt: posts.removedAt,
          gistId: posts.gistId,
          hiddenByHostAt: posts.hiddenByHostAt,
          // Marked sensitive (ADR 0020): 'author' or 'moderator', or null.
          markedSensitive: posts.adultLabel,
          // A moderator's label (docs/adr/0049): 'unverified_result', or null.
          moderatorLabel: posts.moderatorLabel,
          gifProvider: posts.gifProvider,
          gifId: posts.gifId,
          // Links put behind words with the Link button: where the words are, and the address.
          linksBehindWords: posts.textLinks,
          gifAlt: posts.gifAlt,
        })
        .from(posts)
        .leftJoin(communities, eq(communities.id, posts.communityId))
        .where(eq(posts.authorId, memberId))
        .orderBy(asc(posts.createdAt)),
      db
        .select({ id: media.id, postId: media.postId, position: media.position, alt: media.alt, status: media.status, servedPrivately: media.servedPrivately })
        .from(media)
        .where(and(eq(media.ownerId, memberId), eq(media.kind, 'post_image'), isNotNull(media.postId)))
        .orderBy(asc(media.position)),
      // Their published videos (ADR 0019): only ones on a post and ready, as for images.
      db
        .select({ id: media.id, postId: media.postId, servedPrivately: media.servedPrivately })
        .from(media)
        .where(and(eq(media.ownerId, memberId), eq(media.kind, 'post_video'), eq(media.status, 'ready'), isNotNull(media.postId))),
      db
        .select({ postId: postMentions.postId, handle: other.handle })
        .from(postMentions)
        .innerJoin(posts, eq(posts.id, postMentions.postId))
        .innerJoin(other, eq(other.id, postMentions.memberId))
        .where(eq(posts.authorId, memberId))
        .orderBy(asc(postMentions.start)),
      db
        .select({
          postId: postVersions.postId,
          text: postVersions.text,
          linksBehindWords: postVersions.textLinks,
          publishedAt: postVersions.publishedAt,
          replacedAt: postVersions.replacedAt,
        })
        .from(postVersions)
        .innerJoin(posts, eq(posts.id, postVersions.postId))
        .where(eq(posts.authorId, memberId))
        .orderBy(asc(postVersions.number)),
      db
        .select({
          postId: postPolls.postId,
          multiple: postPolls.multiple,
          expiresAt: postPolls.expiresAt,
          optionId: pollOptions.id,
          option: pollOptions.text,
          position: pollOptions.position,
        })
        .from(postPolls)
        .innerJoin(posts, eq(posts.id, postPolls.postId))
        .innerJoin(pollOptions, eq(pollOptions.postId, postPolls.postId))
        .where(eq(posts.authorId, memberId))
        .orderBy(asc(pollOptions.position)),
      db
        .select({ postId: pollVotes.postId, optionId: pollVotes.optionId, option: pollOptions.text, at: pollVotes.createdAt })
        .from(pollVotes)
        .innerJoin(pollOptions, eq(pollOptions.id, pollVotes.optionId))
        .where(eq(pollVotes.memberId, memberId))
        .orderBy(asc(pollVotes.createdAt)),
      db.select({ postId: likes.postId, at: likes.createdAt }).from(likes).where(eq(likes.memberId, memberId)).orderBy(asc(likes.createdAt)),
      db.select({ postId: reposts.postId, at: reposts.createdAt }).from(reposts).where(eq(reposts.memberId, memberId)).orderBy(asc(reposts.createdAt)),
      db.select({ postId: bookmarks.postId, at: bookmarks.createdAt }).from(bookmarks).where(eq(bookmarks.memberId, memberId)).orderBy(asc(bookmarks.createdAt)),
      db
        .select({
          postId: ideas.postId,
          kind: ideas.kind,
          title: ideas.title,
          status: ideas.status,
          page: problemDetails.page,
          browser: problemDetails.browser,
          appVersion: problemDetails.appVersion,
        })
        .from(ideas)
        .innerJoin(posts, eq(posts.id, ideas.postId))
        .leftJoin(problemDetails, eq(problemDetails.postId, ideas.postId))
        .where(eq(posts.authorId, memberId))
        .orderBy(asc(ideas.createdAt)),
      db.select({ postId: ideaVotes.postId, at: ideaVotes.createdAt }).from(ideaVotes).where(eq(ideaVotes.memberId, memberId)).orderBy(asc(ideaVotes.createdAt)),
      db
        .select({ handle: other.handle, since: follows.createdAt })
        .from(follows)
        .innerJoin(other, eq(other.id, follows.followeeId))
        .where(eq(follows.followerId, memberId))
        .orderBy(asc(follows.createdAt)),
      db
        .select({ handle: other.handle, since: follows.createdAt })
        .from(follows)
        .innerJoin(other, eq(other.id, follows.followerId))
        .where(eq(follows.followeeId, memberId))
        .orderBy(asc(follows.createdAt)),
      db
        .select({ postId: storyFollows.storyId, since: storyFollows.createdAt })
        .from(storyFollows)
        .where(eq(storyFollows.memberId, memberId))
        .orderBy(asc(storyFollows.createdAt)),
      db
        .select({ handle: other.handle, since: profileBells.createdAt })
        .from(profileBells)
        .innerJoin(other, eq(other.id, profileBells.authorId))
        .where(eq(profileBells.memberId, memberId))
        .orderBy(asc(profileBells.createdAt)),
      db
        .select({ gistId: gistReminders.gistId, title: gists.title, scheduledFor: gists.scheduledFor, since: gistReminders.createdAt })
        .from(gistReminders)
        .innerJoin(gists, eq(gists.id, gistReminders.gistId))
        .where(eq(gistReminders.memberId, memberId))
        .orderBy(asc(gistReminders.createdAt)),
      db
        .select({ handle: other.handle, since: mutes.createdAt })
        .from(mutes)
        .innerJoin(other, eq(other.id, mutes.mutedId))
        .where(eq(mutes.muterId, memberId)),
      db
        .select({ handle: other.handle, since: blocks.createdAt })
        .from(blocks)
        .innerJoin(other, eq(other.id, blocks.blockedId))
        .where(eq(blocks.blockerId, memberId)),
      db
        .select({
          community: communities.slug,
          name: communities.name,
          role: communityMemberships.role,
          since: communityMemberships.joinedAt,
          // Whether you are told of its announcements (docs/adr/0029).
          announcements: communityMemberships.announcements,
        })
        .from(communityMemberships)
        .innerJoin(communities, eq(communities.id, communityMemberships.communityId))
        .where(eq(communityMemberships.memberId, memberId)),
      db
        .select({
          postId: reports.postId,
          aboutHandle: other.handle,
          reason: reports.reason,
          details: reports.details,
          status: reports.status,
          at: reports.createdAt,
        })
        .from(reports)
        .leftJoin(other, eq(other.id, reports.memberId))
        .where(eq(reports.reporterId, memberId))
        .orderBy(asc(reports.createdAt)),
      db
        .select({ action: moderationActions.action, postId: moderationActions.postId, at: moderationActions.createdAt })
        .from(moderationActions)
        .leftJoin(posts, eq(posts.id, moderationActions.postId))
        .where(or(eq(moderationActions.memberId, memberId), eq(posts.authorId, memberId)))
        .orderBy(asc(moderationActions.createdAt)),
      db
        .select({
          kind: notifications.kind,
          postId: sql<string | null>`case when ${postShown(memberId, gistsOn, { gist: sql`${posts.gistId}`, circle: sql`${posts.circleId}`, author: sql`${posts.authorId}`, recipient: sql`${notifications.recipientId}`, kind: sql`${notifications.kind}` })}
            and ${adultContentAllowed(memberId, sql`${posts.adultLabel}`, sql`${posts.authorId}`)} then ${notifications.postId} end`,
          at: notifications.createdAt,
          readAt: notifications.readAt,
        })
        .from(notifications)
        .leftJoin(posts, eq(posts.id, notifications.postId))
        .where(eq(notifications.recipientId, memberId))
        .orderBy(asc(notifications.createdAt)),
      db.select({ kind: notificationOptOuts.kind }).from(notificationOptOuts).where(eq(notificationOptOuts.memberId, memberId)),
      db
        .select({ since: pushSubscriptions.createdAt, lastPushedAt: pushSubscriptions.lastPushedAt })
        .from(pushSubscriptions)
        .where(eq(pushSubscriptions.memberId, memberId))
        .orderBy(asc(pushSubscriptions.createdAt)),
      db
        .select({ service: pushDevices.service, since: pushDevices.createdAt, lastPushedAt: pushDevices.lastPushedAt })
        .from(pushDevices)
        .where(eq(pushDevices.memberId, memberId))
        .orderBy(asc(pushDevices.createdAt)),
      db
        .select({
          band: ageAssurances.band,
          method: ageAssurances.method,
          at: ageAssurances.assuredAt,
          reviewAfter: ageAssurances.reviewAfter,
          // The date of birth you gave at signup, on the row it came with.
          birthDate: ageAssurances.birthDate,
          withdrawnAt: ageAssurances.withdrawnAt,
        })
        .from(ageAssurances)
        .where(eq(ageAssurances.memberId, memberId))
        .orderBy(asc(ageAssurances.assuredAt)),
      // The private person key is left out: it is derived with HeyNaija's secret,
      // means nothing outside HeyNaija, and would help anyone holding it link accounts.
      db
        .select({
          provider: identityVerifications.provider,
          status: identityVerifications.status,
          verifiedAt: identityVerifications.verifiedAt,
          expiresAt: identityVerifications.expiresAt,
          consentVersion: identityVerifications.consentVersion,
          consentedAt: identityVerifications.consentedAt,
          reviewedAt: identityVerifications.reviewedAt,
          revokedAt: identityVerifications.revokedAt,
          outcome: identityVerifications.outcome,
          at: identityVerifications.createdAt,
        })
        .from(identityVerifications)
        .where(eq(identityVerifications.memberId, memberId))
        .orderBy(asc(identityVerifications.createdAt)),
      db
        .select({
          status: governanceMemberships.status,
          optedInAt: governanceMemberships.optedInAt,
          documentsVersion: governanceMemberships.documentsVersion,
          suspendedUntil: governanceMemberships.suspendedUntil,
          suspensionReason: governanceMemberships.suspensionReason,
        })
        .from(governanceMemberships)
        .where(eq(governanceMemberships.memberId, memberId)),
    ])

    const imagesByPost = new Map<string, { url: string; description: string }[]>()
    for (const image of images) {
      if (!image.postId || image.status !== 'ready') continue
      const list = imagesByPost.get(image.postId) ?? []
      list.push({ url: this.urls.postImage(image.id, image.servedPrivately), description: image.alt })
      imagesByPost.set(image.postId, list)
    }
    const videosByPost = new Map<string, { url: string; poster: string }[]>()
    for (const video of videos) {
      if (!video.postId) continue
      const list = videosByPost.get(video.postId) ?? []
      // Paths on the site, as for images: the master playlist (every quality) and the poster.
      const base = video.servedPrivately ? this.urls.videoBase(video.id, true) : '/media'
      list.push({ url: `${base}/${masterKey(video.id)}`, poster: `${base}/${posterKey(video.id)}` })
      videosByPost.set(video.postId, list)
    }
    // The members each post mentions, once each, by the handle they have now.
    const mentionsByPost = new Map<string, string[]>()
    for (const { postId, handle } of mentioned) {
      const list = mentionsByPost.get(postId) ?? []
      if (!list.includes(handle)) list.push(handle)
      mentionsByPost.set(postId, list)
    }
    // What each post said before it was edited (docs/adr/0059), oldest first.
    const earlierByPost = new Map<string, Omit<(typeof earlierWords)[number], 'postId'>[]>()
    for (const { postId, ...version } of earlierWords) earlierByPost.set(postId, [...(earlierByPost.get(postId) ?? []), version])
    const pollsByPost = new Map<string, {
      multiple: boolean
      expiresAt: Date | null
      options: { id: string; text: string }[]
    }>()
    for (const row of createdPollOptions) {
      const poll = pollsByPost.get(row.postId) ?? { multiple: row.multiple, expiresAt: row.expiresAt, options: [] }
      poll.options.push({ id: row.optionId, text: row.option })
      pollsByPost.set(row.postId, poll)
    }

    return {
      format: EXPORT_FORMAT,
      exportedAt: new Date(),
      notes: [
        'Image and photo URLs are relative to the site, for example https://heynaija.ng/media/... .',
        'Pictures and video on posts marked sensitive are kept privately: their URLs are signed for you and stop working within two hours. Download your data again for new ones.',
        'Posts you deleted, and posts a moderator removed, are included with the date that happened: HeyNaija keeps them for moderation records.',
      ],
      account: {
        id: me.id,
        handle: me.handle,
        email,
        displayName: me.displayName,
        bio: me.bio,
        photo: avatarPath(me.avatarMediaId),
        joinedAt: me.createdAt,
        lastSeenAt: me.lastSeenAt,
        // When you finished or skipped the welcome flow; null if you have not yet.
        onboardedAt: me.onboardedAt,
        // The post you keep at the top of your profile, if any.
        pinnedPostId: me.pinnedPostId,
        role: me.role,
        active: me.active,
      },
      // Every statement about your age band and how it was made, with the date
      // of birth you gave at signup: empty for accounts made before HeyNaija
      // asked, which HeyNaija treats as unknown.
      age: ageRecords,
      identityVerifications: verifications,
      votingMembership: membership ?? null,
      posts: ownPosts.map(({ gifProvider, gifId, gifAlt, ...p }) => ({
        ...p,
        // A GIF from a provider: only its name and id are ours, with the description the member wrote.
        gif: gifProvider && gifId ? { provider: gifProvider, id: gifId, description: gifAlt ?? '' } : null,
        images: imagesByPost.get(p.id) ?? [],
        videos: videosByPost.get(p.id) ?? [],
        mentions: mentionsByPost.get(p.id) ?? [],
        earlierVersions: earlierByPost.get(p.id) ?? [],
        poll: pollsByPost.get(p.id) ?? null,
      })),
      pollVotes: pollVotesCast,
      likes: liked,
      reposts: reposted,
      bookmarks: saved,
      // Ideas and problems you sent to the board (each is also among your posts), with
      // where a problem happened as your browser said: only you and the board's moderators see that.
      ideas: sentIdeas,
      ideaVotes: votedFor,
      following,
      followers,
      // The stories you follow (docs/adr/0024), by their first post. Your own updates are among your posts, with storyOf.
      storiesFollowed: followedStories,
      // The profiles whose bell you turned on (docs/adr/0047): told about each of their new posts.
      bells,
      // The scheduled Gists you asked to be reminded of (docs/adr/0017), with their titles and times.
      gistReminders: reminders,
      muted,
      blocked,
      communities: joined,
      // Find your set (docs/adr/0050): the schools you added to your list, with your years and who may find you there.
      ...(await this.schools(memberId)),
      reportsYouMade: reported,
      moderationDecisionsAboutYou: decisions,
      // Which kinds of activity you are notified about. Moderation and account
      // notices are always sent, so they are not listed.
      notificationPreferences: preferencesWithout(turnedOff.map((r) => r.kind)),
      // Whether those notifications are also sent to your email address.
      emailNotifications: me.emailNotifications,
      // Whether you are sent weekly highlights when you have been away
      // (docs/adr/0027), and when we last sent you any.
      weeklyHighlights: me.weeklyHighlights,
      weeklyHighlightsLastSent: me.highlightsSentAt,
      // Whether everything you post is marked sensitive: your choice ('author'),
      // a moderator's ('moderator'), or not (null). And whether pictures and video
      // in posts marked sensitive are shown to you without a cover.
      markPostsSensitive: me.labelPosts,
      showSensitiveMedia: me.showSensitiveMedia,
      // Whether other members see your games (your Lichess name and ratings) on your profile.
      showGamesOnProfile: me.showGamesOnProfile,
      // The browsers they are pushed to: when each was turned on and last sent one.
      // A browser's push address is left out; it is only good for sending to it.
      pushNotifications: pushedTo,
      // The same for the HeyNaija app on your phones, with the push service each uses
      // (fcm on Android; apns, or apns_sandbox for a test build, on iOS); its token is left out likewise.
      appPushNotifications: pushedToApps,
      notifications: received,
      // Games (docs/adr/0028): your stats in each game, your points per season and
      // the competitions you entered.
      games: await this.games(memberId),
    }
  }

  /**
   * The schools on your list (docs/adr/0050), what you added to the list of
   * schools (schools, their names and their places), and the people you hid from
   * your lists at a school (docs/adr/0051), and the changes you suggested to schools
   * and your answers to others' (docs/adr/0052), and your choices about your circles
   * (docs/adr/0053). Others' years at a school are theirs, so none are here.
   */
  private async schools(memberId: string) {
    const db = this.db
    const hiddenMember = aliasedTable(members, 'hidden_member')
    const otherSchool = aliasedTable(orgs, 'other_school')
    const [entries, made, names, places, hidden, suggested, answered, circleChoicesMade] = await Promise.all([
      db
        .select({
          school: orgs.slug,
          kind: orgs.kind,
          startYear: memberOrgs.startYear,
          endYear: memberOrgs.endYear,
          leftEarly: memberOrgs.leftEarly,
          // The set you picked (docs/adr/0051), or null: the year you finished, or none if you left early.
          setYouPicked: memberOrgs.setYear,
          // A second set you were in there, or null.
          otherSetYouPicked: memberOrgs.otherSetYear,
          place: orgSites.town,
          whoCanFindYou: memberOrgs.findable,
          showOnProfile: memberOrgs.onProfile,
          nameYouWentBy: memberOrgs.knownAs,
          classOrCourse: memberOrgs.classOrCourse,
          addedAt: memberOrgs.createdAt,
          movedFrom: sql<string | null>`(select f.slug from orgs f where f.id = ${memberOrgs.mergedFrom})`,
        })
        .from(memberOrgs)
        .innerJoin(orgs, eq(orgs.id, memberOrgs.orgId))
        .leftJoin(orgSites, eq(orgSites.id, memberOrgs.siteId))
        .where(eq(memberOrgs.memberId, memberId))
        .orderBy(asc(memberOrgs.createdAt)),
      db
        .select({ school: orgs.slug, kind: orgs.kind, operating: orgs.operating, closedYear: orgs.closedYear, at: orgs.createdAt })
        .from(orgs)
        .where(eq(orgs.createdBy, memberId))
        .orderBy(asc(orgs.createdAt)),
      db
        .select({ school: orgs.slug, name: orgNames.name, shortForm: orgNames.shortForm, fromYear: orgNames.fromYear, toYear: orgNames.toYear, at: orgNames.createdAt })
        .from(orgNames)
        .innerJoin(orgs, eq(orgs.id, orgNames.orgId))
        .where(eq(orgNames.createdBy, memberId))
        .orderBy(asc(orgNames.createdAt)),
      db
        .select({
          school: orgs.slug,
          country: orgSites.country,
          state: orgSites.state,
          lga: orgSites.lga,
          town: orgSites.town,
          landmark: orgSites.landmark,
          fromYear: orgSites.fromYear,
          toYear: orgSites.toYear,
          at: orgSites.createdAt,
        })
        .from(orgSites)
        .innerJoin(orgs, eq(orgs.id, orgSites.orgId))
        .where(eq(orgSites.createdBy, memberId))
        .orderBy(asc(orgSites.createdAt)),
      db
        .select({ school: orgs.slug, handle: hiddenMember.handle, at: orgUnknowns.createdAt })
        .from(orgUnknowns)
        .innerJoin(orgs, eq(orgs.id, orgUnknowns.orgId))
        .innerJoin(hiddenMember, eq(hiddenMember.id, orgUnknowns.otherId))
        .where(eq(orgUnknowns.memberId, memberId))
        .orderBy(asc(orgUnknowns.createdAt)),
      db
        .select({
          school: orgs.slug,
          sameAs: otherSchool.slug,
          what: orgChanges.what,
          before: orgChanges.before,
          after: orgChanges.after,
          status: orgChanges.status,
          lapseReason: orgChanges.lapseReason,
          at: orgChanges.createdAt,
          decidedAt: orgChanges.decidedAt,
        })
        .from(orgChanges)
        .innerJoin(orgs, eq(orgs.id, orgChanges.orgId))
        .leftJoin(otherSchool, eq(otherSchool.id, orgChanges.otherOrgId))
        .where(eq(orgChanges.proposedBy, memberId))
        .orderBy(asc(orgChanges.createdAt)),
      db
        .select({ change: orgChangeVotes.changeId, school: orgs.slug, yes: orgChangeVotes.yes, at: orgChangeVotes.createdAt })
        .from(orgChangeVotes)
        .innerJoin(orgChanges, eq(orgChanges.id, orgChangeVotes.changeId))
        .innerJoin(orgs, eq(orgs.id, orgChanges.orgId))
        .where(and(eq(orgChangeVotes.memberId, memberId), sql`${orgChanges.proposedBy} is distinct from ${memberId}`))
        .orderBy(asc(orgChangeVotes.createdAt)),
      db
        .select({
          circle: circleNameOf(sql`${circleChoices.circleId}`),
          leftAt: circleChoices.leftAt,
          inFollowing: circleChoices.inFollowing,
          at: circleChoices.updatedAt,
        })
        .from(circleChoices)
        .where(eq(circleChoices.memberId, memberId))
        .orderBy(asc(circleChoices.updatedAt)),
    ])
    return {
      // Each school by its address (/schools/<school>); `place` is the town you chose when it had several;
      // `movedFrom` is the school you added, when a merge brought you here (docs/adr/0052).
      schools: entries,
      // Schools you added to the list, and the names and places you gave them. They stay on
      // the list for others when you erase your account, without your name on them.
      schoolsYouAdded: { schools: made, names, places },
      // People you said you do not know, at each school (docs/adr/0051), hidden from your lists there.
      schoolPeopleYouHid: hidden,
      // Changes you suggested to schools (docs/adr/0052): what, before and after, and what became of them.
      // `sameAs` is the other school of a merge.
      schoolChanges: suggested,
      // Your yes or no to changes others suggested.
      schoolAnswers: answered,
      // What you chose about your circles (docs/adr/0053): left (when) and whether their posts are in
      // your Following feed. Who is in a circle is worked out from your schools, so it is not kept.
      circleChoices: circleChoicesMade,
    }
  }

  private async games(memberId: string) {
    const [profiles, scores, entries, [lichess], challenges, played, tickets, xp, invites, teams, trivia] = await Promise.all([
      this.db
        .select({ game: gameProfiles.game, stats: gameProfiles.stats, since: gameProfiles.createdAt, updatedAt: gameProfiles.updatedAt })
        .from(gameProfiles)
        .where(eq(gameProfiles.memberId, memberId))
        .orderBy(asc(gameProfiles.game)),
      this.db
        .select({ season: gameSeasons.slug, game: seasonScores.game, points: seasonScores.points, xp: seasonScores.xp })
        .from(seasonScores)
        .innerJoin(gameSeasons, eq(gameSeasons.id, seasonScores.seasonId))
        .where(eq(seasonScores.memberId, memberId))
        .orderBy(asc(gameSeasons.startsAt), asc(seasonScores.game)),
      this.db
        .select({
          competition: competitions.name,
          game: competitions.game,
          enteredAt: competitionEntries.enteredAt,
          placement: competitionEntries.placement,
          score: competitionEntries.score,
        })
        .from(competitionEntries)
        .innerJoin(competitions, eq(competitions.id, competitionEntries.competitionId))
        .where(eq(competitionEntries.memberId, memberId))
        .orderBy(asc(competitionEntries.enteredAt)),
      // The linked Lichess account, never its token.
      this.db
        .select({ username: lichessAccounts.username, linkedAt: lichessAccounts.linkedAt, ratings: lichessAccounts.ratings, ratingsRefreshedAt: lichessAccounts.ratingsRefreshedAt })
        .from(lichessAccounts)
        .where(eq(lichessAccounts.memberId, memberId)),
      this.db.execute<{
        sent: boolean
        opponent: string
        rated: boolean
        clock_limit: number | null
        clock_increment: number | null
        days: number | null
        color: string
        status: string
        lichess_game_id: string | null
        created_at: Date
        responded_at: Date | null
      }>(sql`
        select c.challenger_id = ${memberId} as sent, o.handle as opponent, c.rated, c.clock_limit, c.clock_increment, c.days,
          c.color, c.status, c.lichess_game_id, c.created_at, c.responded_at
        from games.chess_challenges c
        join members o on o.id = case when c.challenger_id = ${memberId} then c.challenged_id else c.challenger_id end
        where c.challenger_id = ${memberId} or c.challenged_id = ${memberId}
        order by c.created_at`),
      this.db.execute<{
        id: string
        white: boolean
        opponent: string
        rated: boolean
        clock_limit: number | null
        clock_increment: number | null
        days: number | null
        status: string
        winner: string | null
        moves: string
        started_at: Date
        finished_at: Date | null
      }>(sql`
        select g.id, g.white_id = ${memberId} as white, o.handle as opponent, g.rated, g.clock_limit, g.clock_increment, g.days,
          g.status, g.winner, g.moves, g.started_at, g.finished_at
        from games.chess_games g
        join members o on o.id = case when g.white_id = ${memberId} then g.black_id else g.white_id end
        where g.white_id = ${memberId} or g.black_id = ${memberId}
        order by g.started_at`),
      this.db
        .select({ round: kenoTickets.roundNumber, numbers: kenoTickets.numbers, hits: kenoTickets.hits, points: kenoTickets.points, at: kenoTickets.createdAt })
        .from(kenoTickets)
        .where(eq(kenoTickets.memberId, memberId))
        .orderBy(asc(kenoTickets.createdAt)),
      this.db.select({ period: xpTotals.period, xp: xpTotals.xp }).from(xpTotals).where(eq(xpTotals.memberId, memberId)).orderBy(asc(xpTotals.period)),
      this.db
        .select({ competition: competitions.name, game: competitions.game, startsAt: competitions.startsAt })
        .from(competitionInvites)
        .innerJoin(competitions, eq(competitions.id, competitionInvites.competitionId))
        .where(eq(competitionInvites.memberId, memberId))
        .orderBy(asc(competitions.startsAt)),
      this.db
        .select({ community: communities.slug, lichessTeam: communityTeams.lichessTeamId, teamName: communityTeams.teamName, linkedAt: communityTeams.linkedAt })
        .from(communityTeams)
        .innerJoin(communities, eq(communities.id, communityTeams.communityId))
        .where(eq(communityTeams.linkedBy, memberId))
        .orderBy(asc(communityTeams.linkedAt)),
      this.trivia(memberId),
    ])
    return {
      profiles,
      seasonScores: scores,
      competitionEntries: entries,
      lichess: lichess ?? null,
      // Chess challenges you sent or got; `color` is what the challenger asked to play.
      chessChallenges: challenges.rows.map((c) => ({
        sent: c.sent,
        opponent: c.opponent,
        rated: c.rated,
        time: describeTime({ clockLimit: c.clock_limit, clockIncrement: c.clock_increment, days: c.days }).label,
        color: c.color,
        status: c.status,
        lichessGameId: c.lichess_game_id,
        at: new Date(c.created_at),
        answeredAt: c.responded_at ? new Date(c.responded_at) : null,
      })),
      // Chess games you played here, with every move (UCI) and how each ended.
      chessGames: played.rows.map((g) => ({
        lichessGameId: g.id,
        colour: g.white ? 'white' : 'black',
        opponent: g.opponent,
        rated: g.rated,
        time: describeTime({ clockLimit: g.clock_limit, clockIncrement: g.clock_increment, days: g.days }).label,
        status: g.status,
        result: g.finished_at ? (g.winner ? (g.winner === (g.white ? 'white' : 'black') ? 'won' : 'lost') : 'no winner') : 'in progress',
        moves: g.moves ? g.moves.split(' ') : [],
        startedAt: new Date(g.started_at),
        finishedAt: g.finished_at ? new Date(g.finished_at) : null,
      })),
      // Keno tickets you played (free, for points only): hits and points are empty until the round is drawn.
      kenoTickets: tickets,
      // Your Game Score: XP from every game, per season ("2026-11") and for all time ("all").
      gameScore: xp,
      // Invite-only competitions you were invited to.
      competitionInvites: invites,
      // Lichess teams you linked to a community you moderate.
      lichessTeamsLinked: teams,
      // Trivia (phase 7): rounds you played, every answer you gave, and rounds you hosted with their poster and questions.
      trivia,
    }
  }

  private async trivia(memberId: string) {
    const [results, answers, hosted] = await Promise.all([
      this.db.execute<{ round: string; title: string; published_at: Date | string | null; place: number; points: number; right_count: number; firsts: number }>(sql`
        select r.id as round, r.title, r.published_at, x.place, x.points, x.right_count, x.firsts
        from games.trivia_results x join games.trivia_rounds r on r.id = x.round_id
        where x.member_id = ${memberId} order by r.published_at`),
      this.db.execute<{
        round: string
        position: number
        prompt: string
        kind: string
        choices: string[] | null
        choice: number | null
        text: string | null
        correct: boolean | null
        points: number
        place: number | null
        ms: number | null
        answered_at: Date | string
      }>(sql`
        select a.round_id as round, q.position, q.prompt, q.kind, q.choices, a.choice, a.text, a.correct, a.points, a.place,
          (extract(epoch from (a.answered_at - q.opens_at)) * 1000)::int as ms, a.answered_at
        from games.trivia_answers a join games.trivia_questions q on q.id = a.question_id
        where a.member_id = ${memberId} order by a.answered_at`),
      this.db.execute<{ id: string; title: string; status: string; starts_at: Date | string; poster: unknown; questions: unknown }>(sql`
        select r.id, r.title, r.status, r.starts_at,
          case when pm.id is null then null else json_build_object('url', '/media/posts/' || pm.id, 'description', r.poster_alt) end as poster,
          coalesce((select json_agg(json_build_object('position', q.position, 'kind', q.kind, 'question', q.prompt, 'choices', q.choices,
            'rightChoice', q.correct_choice, 'accepted', q.accepted, 'note', q.explanation,
            'picture', case when m.id is null then null else json_build_object('url', '/media/posts/' || m.id, 'description', q.image_alt) end)
            order by q.position)
            from games.trivia_questions q left join media m on m.id = q.image_id and m.status = 'ready' and not m.served_privately
            where q.round_id = r.id), '[]'::json) as questions
        from games.trivia_rounds r
        left join media pm on pm.id = r.poster_image_id and pm.status = 'ready' and not pm.served_privately
        where r.host_id = ${memberId} order by r.starts_at`),
    ])
    return {
      rounds: results.rows.map((r) => ({ round: r.round, title: r.title, publishedAt: r.published_at ? new Date(r.published_at) : null, place: r.place, points: r.points, right: r.right_count, firsts: r.firsts })),
      answers: answers.rows.map((a) => ({
        round: a.round,
        question: a.position,
        prompt: a.prompt,
        answer: a.kind === 'choice' ? (a.choice !== null ? (a.choices?.[a.choice] ?? null) : null) : a.text,
        right: a.correct,
        points: a.points,
        place: a.place,
        msAfterOpening: a.ms,
        at: new Date(a.answered_at),
      })),
      hosted: hosted.rows.map((r) => ({ round: r.id, title: r.title, status: r.status, startsAt: new Date(r.starts_at), poster: r.poster, questions: r.questions })),
    }
  }
}
