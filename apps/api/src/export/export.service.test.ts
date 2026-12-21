import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, beforeEach, test } from 'node:test'
import { memberOrgs, orgNames, orgSites, orgs, orgUnknowns, chessChallenges, chessGames, competitionEntries, kenoRounds, kenoTickets, competitions, gameProfiles, gameSeasons, gistMembers, gists, lichessAccounts, media, members, notifications, posts, seasonScores, triviaAnswers, triviaQuestions, triviaResults, triviaRounds } from '@heynaija/db'
import { eq } from 'drizzle-orm'
import { GovernanceService } from '../governance/governance.service.js'
import { MembersService } from '../members/members.service.js'
import { ModerationService } from '../moderation/moderation.service.js'
import { NotificationsService } from '../notifications/notifications.service.js'
import { PostsService } from '../posts/posts.service.js'
import { db, migrate, pool, reset } from '../test-db.js'
import { EXPORT_FORMAT, ExportService } from './export.service.js'

let flagOn = true
const service = new ExportService(db, { access: async () => ({ member: () => flagOn, anyone: true }) })
const postsService = new PostsService(db)
const membersService = new MembersService(db)
const moderation = new ModerationService(db)
const notificationsService = new NotificationsService(db)
const ada = randomUUID()
const bayo = randomUUID()
const chi = randomUUID()

before(migrate)
beforeEach(async () => {
  await reset()
  flagOn = true
  await db.insert(members).values([
    { id: ada, handle: 'ada', displayName: 'Ada O.', bio: 'Lagos' },
    { id: bayo, handle: 'bayo' },
    { id: chi, handle: 'chi' },
  ])
})
after(() => pool.end())

test('an export holds what the member made and chose, by handle', async () => {
  const kept = await postsService.create(ada, 'kept')
  const gone = await postsService.create(ada, 'deleted later')
  await postsService.remove(ada, gone.id)
  const theirs = await postsService.create(bayo, 'by bayo')
  await postsService.like(ada, theirs.id)
  await postsService.repost(ada, theirs.id)
  const quote = await postsService.create(ada, 'quoting bayo', { quote: theirs.id })
  await postsService.bookmark(ada, theirs.id)
  await membersService.follow(ada, 'bayo')
  await membersService.follow(chi, 'ada')
  // The bell on bayo's profile (docs/adr/0047) is ada's; chi's on hers is not.
  await membersService.setBell(ada, 'bayo', true)
  await membersService.setBell(chi, 'ada', true)
  await membersService.mute(ada, 'chi')
  await moderation.report(ada, { postId: theirs.id }, 'spam', 'selling followers')

  const data = (await service.export(ada, 'ada@example.test'))!
  assert.equal(data.format, EXPORT_FORMAT)
  assert.deepEqual(
    { handle: data.account.handle, email: data.account.email, name: data.account.displayName, bio: data.account.bio },
    { handle: 'ada', email: 'ada@example.test', name: 'Ada O.', bio: 'Lagos' },
  )
  // Not through the welcome flow yet; once through, when.
  assert.equal(data.account.onboardedAt, null)
  const onboardedAt = new Date('2026-10-18T09:00:00Z')
  await db.update(members).set({ onboardedAt }).where(eq(members.id, ada))
  assert.deepEqual((await service.export(ada, null))!.account.onboardedAt, onboardedAt)
  // The post kept at the top of the profile, once there is one.
  assert.equal(data.account.pinnedPostId, null)
  await postsService.pinToProfile(ada, kept.id)
  assert.equal((await service.export(ada, null))!.account.pinnedPostId, kept.id)
  // Deleted posts are still held, so they are in the export, marked as deleted.
  assert.deepEqual(
    data.posts.map((p) => [p.id, p.text, p.deletedAt !== null, p.quoteOf]),
    [
      [kept.id, 'kept', false, null],
      [gone.id, 'deleted later', true, null],
      [quote.id, 'quoting bayo', false, theirs.id],
    ],
  )
  assert.deepEqual(data.likes.map((l) => l.postId), [theirs.id])
  assert.deepEqual(data.reposts.map((r) => r.postId), [theirs.id])
  assert.deepEqual(data.bookmarks.map((b) => b.postId), [theirs.id])
  assert.deepEqual(data.following.map((f) => f.handle), ['bayo'])
  assert.deepEqual(data.followers.map((f) => f.handle), ['chi'])
  assert.deepEqual(data.bells.map((b) => b.handle), ['bayo'])
  assert.deepEqual(data.muted.map((m) => m.handle), ['chi'])
  assert.deepEqual(
    data.reportsYouMade.map((r) => [r.postId, r.reason, r.details]),
    [[theirs.id, 'spam', 'selling followers']],
  )
})

test('a moderator’s label on the member’s post is in the export (docs/adr/0049)', async () => {
  const labelled = await postsService.create(ada, 'PU 004: 212, 187, 40')
  const plain = await postsService.create(ada, 'good morning')
  await db.update(posts).set({ moderatorLabel: 'unverified_result' }).where(eq(posts.id, labelled.id))
  const data = (await service.export(ada, null))!
  assert.deepEqual(
    data.posts.map((p) => [p.id, p.moderatorLabel]),
    [
      [labelled.id, 'unverified_result'],
      [plain.id, null],
    ],
  )
})

test('another member’s posts and reports about the member stay out', async () => {
  const theirs = await postsService.create(bayo, 'by bayo')
  const mine = await postsService.create(ada, 'mine')
  await moderation.report(bayo, { postId: mine.id }, 'harassment')

  const data = (await service.export(ada, null))!
  assert.deepEqual(data.posts.map((p) => p.id), [mine.id])
  assert.ok(!JSON.stringify(data).includes(theirs.id))
  assert.equal(data.reportsYouMade.length, 0)
  // Nothing in the export names who reported the member.
  assert.ok(!JSON.stringify(data).includes('bayo'))
})

test('a post with a GIF exports its provider, id and description; one without says null', async () => {
  const withGif = await postsService.create(ada, '', { gif: { provider: 'giphy', id: 'danceHall1', description: 'a man dancing' } })
  const plain = await postsService.create(ada, 'plain')
  const data = (await service.export(ada, null))!
  assert.deepEqual(data.posts.map((p) => [p.id, p.gif]), [
    [withGif.id, { provider: 'giphy', id: 'danceHall1', description: 'a man dancing' }],
    [plain.id, null],
  ])
})

test('each post lists the members it mentions, once each, by the handle they have now', async () => {
  const { id } = await postsService.create(ada, 'thanks @bayo, @chi and @bayo again')
  const plain = await postsService.create(ada, 'no one in particular')
  await db.update(members).set({ handle: 'bayo_new' }).where(eq(members.id, bayo))
  const data = (await service.export(ada, null))!
  assert.deepEqual(
    data.posts.map((p) => [p.id, p.mentions]),
    [
      [id, ['bayo_new', 'chi']],
      [plain.id, []],
    ],
  )
})

test('an export includes reply boundaries, polls the member created and their public ballots', async () => {
  const created = await postsService.create(ada, 'Choose a route', {
    replyAudience: 'following',
    poll: { multiple: true, options: ['Bus', 'Train', 'Walk'], expiresIn: 'never' },
  })
  const theirs = await postsService.create(bayo, 'Choose a meal', {
    poll: { multiple: false, options: ['Rice', 'Beans'], expiresIn: '7_days' },
  })
  const option = (await postsService.post(ada, theirs.id))!.poll!.options[1]!
  await postsService.votePoll(ada, theirs.id, [option.id])

  const data = (await service.export(ada, null))!
  const post = data.posts.find((row) => row.id === created.id)!
  assert.equal(post.replyAudience, 'following')
  assert.deepEqual(post.poll?.options.map((choice) => choice.text), ['Bus', 'Train', 'Walk'])
  assert.equal(post.poll?.multiple, true)
  assert.equal(post.poll?.expiresAt, null)
  assert.deepEqual(data.pollVotes.map((vote) => [vote.postId, vote.optionId, vote.option]), [[theirs.id, option.id, 'Beans']])
})

test('an export says which kinds of activity the member is notified about', async () => {
  const allOn = { reply: true, like: true, repost: true, quote: true, mention: true, follow: true, story_update: true, chess_challenge: true, chess_game_started: true, community_announcement: true, new_post: true }
  assert.deepEqual((await service.export(ada, null))!.notificationPreferences, allOn)
  await notificationsService.setPreferences(ada, { like: false, follow: false })
  assert.deepEqual((await service.export(ada, null))!.notificationPreferences, { ...allOn, like: false, follow: false })
  // Only their own choices.
  assert.deepEqual((await service.export(bayo, null))!.notificationPreferences, allOn)
})

test('an export says whether weekly highlights are on, and when any were last sent', async () => {
  const first = (await service.export(ada, null))!
  assert.equal(first.weeklyHighlights, true)
  assert.equal(first.weeklyHighlightsLastSent, null)
  const sentAt = new Date('2026-11-08T17:02:00Z')
  await db.update(members).set({ highlightsSentAt: sentAt }).where(eq(members.id, ada))
  await notificationsService.setPreferences(ada, { highlights: false })
  const later = (await service.export(ada, null))!
  assert.equal(later.weeklyHighlights, false)
  assert.equal(later.weeklyHighlightsLastSent?.toISOString(), sentAt.toISOString())
  // Turning highlights off is not turning email off.
  assert.equal(later.emailNotifications, true)
})

test('an export says whether the member shows their games on their profile', async () => {
  assert.equal((await service.export(ada, null))!.showGamesOnProfile, false)
  await db.update(members).set({ showGamesOnProfile: true }).where(eq(members.id, ada))
  assert.equal((await service.export(ada, null))!.showGamesOnProfile, true)
})

test('an export says whether notifications are also emailed', async () => {
  assert.equal((await service.export(ada, null))!.emailNotifications, true)
  await notificationsService.setPreferences(ada, { email: false })
  assert.equal((await service.export(ada, null))!.emailNotifications, false)
  assert.equal((await service.export(bayo, null))!.emailNotifications, true)
})

test('an export holds your schools and what you added to the list, never others’ years (docs/adr/0050)', async () => {
  const [school] = await db.insert(orgs).values({ slug: 'fgc-enugu-enugu', kind: 'secondary_school', operating: 'open', createdBy: ada }).returning({ id: orgs.id })
  const orgId = school!.id
  await db.insert(orgNames).values([
    { orgId, name: 'Federal Government College, Enugu', searchName: 'federal government college enugu', createdBy: ada },
    { orgId, name: 'FGCE', searchName: 'fgce', shortForm: true, createdBy: bayo },
  ])
  const [site] = await db.insert(orgSites).values({ orgId, country: 'NG', state: 'enugu', lga: 'enugu-north', town: 'Enugu', createdBy: ada }).returning({ id: orgSites.id })
  await db.insert(memberOrgs).values([
    { memberId: ada, orgId, siteId: site!.id, startYear: 2006, endYear: 2012, findable: 'years', onProfile: true, knownAs: 'Ada Nwosu', classOrCourse: 'SS3B', otherSetYear: 2011 },
    { memberId: bayo, orgId, startYear: 2005, endYear: 2011 },
  ])

  const data = (await service.export(ada, null))!
  assert.equal(data.schools.length, 1)
  assert.deepEqual(
    { ...data.schools[0]!, addedAt: undefined },
    { school: 'fgc-enugu-enugu', kind: 'secondary_school', startYear: 2006, endYear: 2012, leftEarly: false, setYouPicked: null, otherSetYouPicked: 2011, place: 'Enugu', whoCanFindYou: 'years', showOnProfile: true, nameYouWentBy: 'Ada Nwosu', classOrCourse: 'SS3B', addedAt: undefined, movedFrom: null },
  )
  assert.deepEqual(
    data.schoolsYouAdded.schools.map(({ school, operating }) => ({ school, operating })),
    [{ school: 'fgc-enugu-enugu', operating: 'open' }],
  )
  assert.deepEqual(data.schoolsYouAdded.names.map((n) => n.name), ['Federal Government College, Enugu'])
  assert.deepEqual(data.schoolsYouAdded.places.map((p) => p.town), ['Enugu'])
  // Bayo's export has his short form and his years, nothing of Ada's.
  const his = (await service.export(bayo, null))!
  assert.deepEqual(his.schools.map((s) => s.endYear), [2011])
  assert.deepEqual(his.schoolsYouAdded.names.map((n) => n.name), ['FGCE'])
  assert.deepEqual(his.schoolsYouAdded.schools, [])
  assert.deepEqual(data.schoolPeopleYouHid, [])

  // "I don't know this person" (docs/adr/0051): in the export of whoever said it, not of the one it was about.
  await db.insert(orgUnknowns).values({ memberId: ada, orgId, otherId: bayo })
  const later = (await service.export(ada, null))!
  assert.deepEqual(later.schoolPeopleYouHid.map(({ school, handle }) => ({ school, handle })), [{ school: 'fgc-enugu-enugu', handle: 'bayo' }])
  assert.deepEqual((await service.export(bayo, null))!.schoolPeopleYouHid, [])
})

test('an unknown member has no export', async () => {
  assert.equal(await service.export(randomUUID(), null), null)
})

test('an export includes the age confirmation and verification history, but never the person key', async () => {
  const locked = { NIN_VERIFICATION_ENABLED: false, BINDING_GOVERNANCE_VOTING_ENABLED: false, UNDER_18_ACCOUNTS_ENABLED: false, BIRTH_DATE_ENABLED: false }
  const approved = new GovernanceService(db, { ...locked, NIN_VERIFICATION_ENABLED: true, IDENTITY_KEY_SECRET: 'k'.repeat(32) })

  const before = (await service.export(ada, null))!
  assert.deepEqual(before.age, [])
  assert.deepEqual(before.identityVerifications, [])
  assert.equal(before.votingMembership, null)

  await approved.recordAgeDeclaration(ada, '1990-03-27')
  await approved.recordVerification(
    ada,
    { provider: 'ninauth', subject: 'person-ada', over18: true, verifiedAt: new Date(), expiresAt: null },
    { version: 'consent-1', at: new Date() },
  )
  const data = (await service.export(ada, null))!
  assert.deepEqual(
    data.age.map((a) => [a.band, a.method, a.birthDate]),
    [
      ['18_plus', 'self_declared', '1990-03-27'],
      ['18_plus', 'identity_provider', null],
    ],
  )
  assert.deepEqual(data.identityVerifications.map((v) => v.status), ['verified'])
  const text = JSON.stringify(data)
  assert.equal(text.includes('personKey'), false)
  assert.equal(text.includes('person-ada'), false)
})

test('an export includes the member’s games: stats, season scores and competition entries', async () => {
  assert.deepEqual((await service.export(ada, null))!.games, { profiles: [], seasonScores: [], competitionEntries: [], lichess: null, chessChallenges: [], chessGames: [], kenoTickets: [], gameScore: [], competitionInvites: [], lichessTeamsLinked: [], trivia: { rounds: [], answers: [], hosted: [] } })

  const [season] = await db
    .insert(gameSeasons)
    .values({ slug: '2026-11', startsAt: new Date('2026-11-01T00:00:00Z'), endsAt: new Date('2026-12-01T00:00:00Z') })
    .returning({ id: gameSeasons.id })
  const [competition] = await db
    .insert(competitions)
    .values({
      game: 'keno',
      name: 'November draw',
      format: 'points',
      eligibility: 'open',
      entryOpensAt: new Date('2026-11-01T00:00:00Z'),
      entryClosesAt: new Date('2026-11-10T00:00:00Z'),
      startsAt: new Date('2026-11-10T00:00:00Z'),
      endsAt: new Date('2026-11-20T00:00:00Z'),
      standingsSource: 'keno_points',
      createdBy: bayo,
    })
    .returning({ id: competitions.id })
  await db.insert(gameProfiles).values([
    { memberId: ada, game: 'keno', stats: { rounds: 4 } },
    { memberId: bayo, game: 'keno', stats: { rounds: 9 } },
  ])
  await db.insert(seasonScores).values({ seasonId: season!.id, memberId: ada, game: 'keno', points: 12, xp: 6 })
  await db.insert(competitionEntries).values({ competitionId: competition!.id, memberId: ada, placement: 2, score: 12 })

  const { games } = (await service.export(ada, null))!
  assert.deepEqual(
    games.profiles.map((p) => [p.game, p.stats]),
    [['keno', { rounds: 4 }]],
  )
  assert.deepEqual(games.seasonScores, [{ season: '2026-11', game: 'keno', points: 12, xp: 6 }])
  assert.deepEqual(
    games.competitionEntries.map((e) => [e.competition, e.game, e.placement, e.score]),
    [['November draw', 'keno', 2, 12]],
  )
})

test('an export includes the linked Lichess account, never its token, and the chess challenges', async () => {
  await db.insert(lichessAccounts).values({
    memberId: ada,
    lichessId: 'ada',
    username: 'Ada',
    tokenBox: 'v1.SEALED-TOKEN',
    scopes: 'challenge:write',
    ratings: { rapid: { rating: 1500, games: 20, provisional: false } },
  })
  await db.insert(chessChallenges).values({ challengerId: bayo, challengedId: ada, rated: true, clockLimit: 600, clockIncrement: 5, expiresAt: new Date() })
  const { games } = (await service.export(ada, null))!
  assert.equal(games.lichess!.username, 'Ada')
  assert.deepEqual(games.lichess!.ratings, { rapid: { rating: 1500, games: 20, provisional: false } })
  assert.ok(!JSON.stringify(games).includes('SEALED-TOKEN'))
  assert.deepEqual(
    games.chessChallenges.map((c) => [c.sent, c.opponent, c.rated, c.time, c.status]),
    [[false, 'bayo', true, '10+5', 'pending']],
  )
  await db.insert(chessGames).values({ id: 'gm000001', whiteId: ada, blackId: bayo, rated: true, clockLimit: 600, clockIncrement: 5, status: 'mate', winner: 'white', moves: 'e2e4 e7e5', finishedAt: new Date() })
  const [game] = (await service.export(ada, null))!.games.chessGames
  assert.deepEqual([game!.colour, game!.opponent, game!.result, game!.moves, game!.time], ['white', 'bayo', 'won', ['e2e4', 'e7e5'], '10+5'])
})

test('the export has your Trivia answers and results, and the rounds you hosted with their poster and questions', async () => {
  const opens = new Date('2026-11-15T19:00:00Z')
  const [round] = await db.insert(triviaRounds).values({ hostId: bayo, title: 'Anime night', status: 'published', startsAt: opens, publishedAt: new Date('2026-11-15T19:10:00Z') }).returning()
  const [q] = await db
    .insert(triviaQuestions)
    .values({ roundId: round!.id, position: 1, kind: 'choice', prompt: 'Who?', choices: ['Light', 'L'], correctChoice: 0, opensAt: opens, closesAt: new Date(opens.getTime() + 20_000), judgedAt: opens })
    .returning()
  await db.insert(triviaAnswers).values({ questionId: q!.id, memberId: ada, roundId: round!.id, choice: 0, correct: true, place: 1, points: 15, answeredAt: new Date(opens.getTime() + 2_410) })
  await db.insert(triviaResults).values({ roundId: round!.id, memberId: ada, points: 15, rightCount: 1, firsts: 1, timeMs: 2410, place: 1 })

  const mine = (await service.export(ada, null))!.games.trivia
  assert.deepEqual(mine.rounds.map((r) => [r.title, r.place, r.points, r.right, r.firsts]), [['Anime night', 1, 15, 1, 1]])
  assert.deepEqual(mine.answers.map((a) => [a.question, a.answer, a.right, a.points, a.place, a.msAfterOpening]), [[1, 'Light', true, 15, 1, 2410]])
  assert.deepEqual(mine.hosted, [])
  // A later round of theirs, with a poster.
  const [poster] = await db
    .insert(media)
    .values({ ownerId: bayo, kind: 'post_image', status: 'ready', contentType: 'image/webp', bytes: 1000, width: 800, height: 600, readyAt: new Date() })
    .returning({ id: media.id })
  await db.insert(triviaRounds).values({ hostId: bayo, title: 'Poster night', startsAt: new Date('2026-11-22T19:00:00Z'), posterImageId: poster!.id, posterAlt: 'A notebook' })
  const hosts = (await service.export(bayo, null))!.games.trivia
  assert.deepEqual(hosts.answers, [])
  assert.deepEqual(hosts.hosted.map((r) => [r.title, r.poster]), [['Anime night', null], ['Poster night', { url: `/media/posts/${poster!.id}`, description: 'A notebook' }]])
  assert.deepEqual(hosts.hosted[0]!.questions, [{ position: 1, kind: 'choice', question: 'Who?', choices: ['Light', 'L'], rightChoice: 0, accepted: null, note: null, picture: null }])
})

test('the export has your Keno tickets, and only yours', async () => {
  const [round] = await db.insert(kenoRounds).values({ drawsAt: new Date(), seedHash: 'h', seedSealed: 's' }).returning()
  await db.insert(kenoTickets).values([
    { memberId: ada, roundNumber: round!.number, numbers: [3, 7, 11], tableVersion: 'v1', hits: 2, points: 1 },
    { memberId: bayo, roundNumber: round!.number, numbers: [80], tableVersion: 'v1' },
  ])
  const { kenoTickets: tickets } = (await service.export(ada, null))!.games
  assert.deepEqual(tickets.map((t) => [t.round, t.numbers, t.hits, t.points]), [[round!.number, [3, 7, 11], 2, 1]])
})

test('an export lists a post’s ready video (path and poster); held, unattached and others’ videos stay out', async () => {
  const withVideo = await postsService.create(ada, 'my clip')
  const plain = await postsService.create(ada, 'no clip')
  const other = await postsService.create(bayo, 'theirs')
  const row = (ownerId: string, status: typeof media.$inferInsert['status'], postId: string | null) =>
    db.insert(media).values({ ownerId, kind: 'post_video', status, contentType: 'video/mp4', bytes: 1, postId, position: postId ? 0 : null }).returning({ id: media.id }).then((r) => r[0]!.id)
  const ready = await row(ada, 'ready', withVideo.id)
  await row(ada, 'quarantined', plain.id)
  await row(ada, 'ready', null)
  await row(bayo, 'ready', other.id)

  const data = (await service.export(ada, null))!
  assert.equal(data.format, EXPORT_FORMAT)
  const byText = (text: string) => data.posts.find((p) => p.text === text)!
  assert.deepEqual(byText('my clip').videos, [{ url: `/media/videos/${ready}/hls/master.m3u8`, poster: `/media/videos/${ready}/poster.webp` }])
  assert.deepEqual(byText('no clip').videos, [])
})

test('an export marks a reply in a Gist with its Gist and says when the host hid it', async () => {
  const [{ id: gist }] = (await db.insert(gists).values({ hostId: bayo, title: 'Room' }).returning({ id: gists.id })) as [{ id: string }]
  const inGist = await postsService.create(ada, 'Hello room', { gist })
  const plain = await postsService.create(ada, 'Hello feed')
  await postsService.hideInGist(gist, inGist.id, true)

  const data = (await service.export(ada, null))!
  const byId = (id: string) => data.posts.find((p) => p.id === id)!
  assert.equal(byId(inGist.id).gistId, gist)
  assert.notEqual(byId(inGist.id).hiddenByHostAt, null)
  assert.equal(byId(plain.id).gistId, null)
  assert.equal(byId(plain.id).hiddenByHostAt, null)
})

test('an export lists a notification about a Gist reply without its post once the member can no longer open the Gist', async () => {
  const [{ id: room }] = (await db.insert(gists).values({ hostId: ada, title: 'Room' }).returning({ id: gists.id })) as [{ id: string }]
  const { id: reply } = await postsService.create(bayo, 'a reply', { gist: room })
  await db.insert(notifications).values([
    { recipientId: ada, kind: 'reply', actorId: bayo, postId: reply },
    { recipientId: chi, kind: 'report_resolved', postId: reply, detail: 'actioned' },
  ])
  await db.insert(gistMembers).values({ gistId: room, memberId: chi, role: 'listener', removedAt: new Date() })
  assert.equal((await service.export(ada, null))!.notifications.find((n) => n.kind === 'reply')?.postId, reply)
  assert.equal((await service.export(chi, null))!.notifications.find((n) => n.kind === 'report_resolved')?.postId, null)
  flagOn = false
  assert.equal((await service.export(ada, null))!.notifications.find((n) => n.kind === 'reply')?.postId, null)
})
