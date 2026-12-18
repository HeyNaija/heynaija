import { type Db, members, REPLY_AUDIENCES } from '@heynaija/db'
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpException,
  Inject,
  Logger,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common'
import { eq } from 'drizzle-orm'
import type { FastifyRequest } from 'fastify'
import { z } from 'zod'
import type { Env } from '../env.js'
import { FeatureFlags } from '../flags/feature-flags.js'
import { invitesRequired } from '../invites/invite-only.js'
import { InvitesService } from '../invites/invites.service.js'
import { ModerationService } from '../moderation/moderation.service.js'
import { GistsGate, gistStageFor, gistsShownTo } from '../gists/gists-enabled.guard.js'
import { seesAdultContent } from '../governance/adult-content.js'
import { ADULT_AGE, isAdultFor, MINIMUM_AGE, type SignupAgeDecision, signupAgeDecision } from '../governance/age.js'
import { ageStatusOf, GovernanceService } from '../governance/governance.service.js'
import { avatarPath } from '../media/media.service.js'
import { videoConfig, videoLimitsOf } from '../video/video-config.js'
import { VideoGate } from '../video/video-gate.js'
import { MembersService } from '../members/members.service.js'
import { isMinor, MINOR_REPLY_AUDIENCES } from '../governance/minors.js'
import { NotificationsService } from '../notifications/notifications.service.js'
import { RateLimiter, visitor } from '../rate-limit.js'
import { DB, ENV } from '../tokens.js'
import { AuthService, authRequest } from './auth.service.js'
import { assertFromKratos } from './kratos-webhook.js'
import { type AuthedRequest, SessionGuard } from './session.guard.js'

// identity_id is all zeros in the first hook (the account is not saved yet).
// adult_declared: the person ticked "I am 18 or older" on /join. birth_date: a
// date of birth, as YYYY-MM-DD, while signup asks for one (BIRTH_DATE_ENABLED),
// or from an app that still sends one. Both come from the hn_age cookie or the
// signup's transient_payload (infra/kratos/invite-check.jsonnet).
const registrationHook = z.object({
  identity_id: z.guid(),
  invite_code: z.string().max(100),
  handle: z.string().max(100),
  birth_date: z.string().max(20).default(''),
  adult_declared: z.boolean().default(false),
})
type RegistrationHook = z.infer<typeof registrationHook>
// previous_handle is the member's handle until this save; the same as `handle`
// when they changed something else.
const settingsHook = z.object({
  identity_id: z.guid(),
  handle: z.string().max(100),
  previous_handle: z.string().max(100),
})
const inviteCheckBody = z.object({ code: z.string().max(100) })
// The hn_age cookie's value when someone ticks "I am 18 or older" on /join (apps/web/lib/invite.ts).
const ADULT_BOX = '18-plus'
const ageCheckBody = z.object({ birthDate: z.string().max(20) })

// The shape Kratos expects from a webhook that aborts a flow; `text` is shown to
// the person on the signup form.
const rejectSignup = (text: string) =>
  new HttpException(
    { messages: [{ messages: [{ id: 4900001, text, type: 'error', context: {} }] }] },
    400,
  )

// The same, shown under the handle field in Settings. (At signup the field is
// hidden by the time the hooks run, so the signup uses a message above the form.)
const handleRefused = (id: number, text: string) =>
  new HttpException(
    { messages: [{ instance_ptr: '#/traits/handle', messages: [{ id, text, type: 'error', context: {} }] }] },
    400,
  )
const handleUnavailable = () => handleRefused(4900002, 'That handle is not available.')
const handleKept = () => handleRefused(4900003, 'Your account is being deleted, so its handle cannot change. Cancel the deletion first.')

@Controller()
export class AuthController {
  private readonly logger = new Logger(AuthController.name)

  constructor(
    @Inject(InvitesService) private readonly invites: InvitesService,
    @Inject(ModerationService) private readonly moderation: ModerationService,
    @Inject(NotificationsService) private readonly notifications: NotificationsService,
    @Inject(RateLimiter) private readonly limits: RateLimiter,
    @Inject(ENV) private readonly env: Env,
    @Inject(DB) private readonly db: Db,
    @Inject(AuthService) private readonly auth: Pick<AuthService, 'invalidateSessionCache'>,
    @Inject(MembersService) private readonly members: MembersService,
    @Inject(GovernanceService) private readonly governance: GovernanceService,
    @Inject(FeatureFlags) private readonly flags: FeatureFlags,
    @Inject(VideoGate) private readonly videoGate: Pick<VideoGate, 'effective'>,
    @Inject(GistsGate) private readonly gistsGate: Pick<GistsGate, 'access'>,
  ) {}

  @Get('v1/me')
  @UseGuards(SessionGuard)
  async me(@Req() req: AuthedRequest) {
    const [scope, unread, features, birthDateNeeded, age, [row]] = await Promise.all([
      this.moderation.scope(req.member.id),
      this.notifications.unreadCount(req.member.id),
      this.flags.all(req.member.id),
      this.governance.birthDateNeeded(req.member.id),
      ageStatusOf(this.db, req.member.id),
      this.db
        .select({
          avatarMediaId: members.avatarMediaId,
          displayName: members.displayName,
          bio: members.bio,
          onboardedAt: members.onboardedAt,
          labelPosts: members.labelPosts,
          showSensitiveMedia: members.showSensitiveMedia,
          showGamesOnProfile: members.showGamesOnProfile,
          adult: seesAdultContent(req.member.id),
          minor: isMinor(req.member.id),
        })
        .from(members)
        .where(eq(members.id, req.member.id)),
    ])
    // videoPosts is the flag AND the scanner rule (ADR 0019 section 4.7) AND an adult
    // (section 4.6), never the flag alone.
    const videoPosts = this.videoGate.effective(features.videoPosts) && isAdultFor(age, 'video_posting')
    // gists is the flag AND LiveKit (gists-enabled.guard.ts).
    const gistsAccess = await this.gistsGate.access()
    const gists = gistsShownTo(gistsAccess, req.member)
    // `moderates` only decides whether the web app shows the moderation link; every
    // moderation endpoint checks the role again.
    return {
      ...req.member,
      avatar: avatarPath(row?.avatarMediaId ?? null),
      displayName: row?.displayName ?? null,
      bio: row?.bio ?? '',
      unreadNotifications: unread,
      moderates: scope.siteWide || scope.communityIds.length > 0,
      // False until the member finishes or skips the welcome flow; the web app's
      // home page sends them to /welcome until then.
      // With the welcome flow switched off nobody is sent to it.
      onboarded: !features.onboarding || Boolean(row?.onboardedAt),
      // True until a member who joined before signup asked for a date of birth
      // gives theirs; the web app shows nothing else until then (ADR 0020).
      birthDateNeeded,
      // What is switched on for this member: the database-backed flags (docs/feature-flags.md),
      // games among them (docs/adr/0028), with videoPosts and gists as they take effect, rules in code included,
      // and findYourSet for adults only (docs/adr/0050).
      features: { ...features, videoPosts, gists, findYourSet: features.findYourSet && isAdultFor(age, 'find_your_set') },
      // Whether this member may host a Gist and speak in one, or only listen to them:
      // under 18 and unknown ages listen (ADR 0020, section 4). Never true without `gists`.
      gistStage: gistStageFor(gistsAccess, req.member, age),
      // Posts marked sensitive (ADR 0020): whether this member counts as an adult for
      // them (only then can they see or mark any), whether everything they post is
      // marked (by them, or by a moderator), and whether their pictures and video
      // are shown to them without a cover.
      sensitive: {
        adult: row?.adult ?? false,
        markPosts: row?.labelPosts ?? null,
        showMedia: row?.showSensitiveMedia ?? false,
      },
      // Whether other members see this member's games on their profile (docs/adr/0028, 12 December 2026):
      // the switch in Settings and on the Chess page. Off until they turn it on.
      gamesOnProfile: row?.showGamesOnProfile ?? false,
      // Who the composer may let reply to a new post, the default first: a minor's
      // conversations open as far as "following" at most (ADR 0020).
      replyAudiences: row?.minor ? MINOR_REPLY_AUDIENCES : REPLY_AUDIENCES,
      // The limits the composer checks a chosen video against before sending it: this server's own settings.
      videoLimits: videoPosts ? videoLimitsOf(videoConfig(this.env)) : null,
    }
  }

  /**
   * The web app's /logout calls this just before sending the browser to Kratos to
   * end the session, so the cached whoami answer for the cookie is not reused.
   * No guard: all it can do is make the caller's own next request ask Kratos.
   */
  @Post('v1/logout')
  @HttpCode(204)
  async logout(@Req() req: FastifyRequest) {
    await this.auth.invalidateSessionCache(authRequest(req))
  }

  /**
   * Lets /join tell someone their code is wrong before they fill in a signup form.
   * While joining needs no code (the inviteOnly flag off), any code will do: the
   * apps already on phones ask for one before anything else, and this lets them on.
   */
  @Post('v1/invites/check')
  @HttpCode(200)
  async checkInvite(@Req() req: FastifyRequest, @Body() body: unknown) {
    await this.limits.hit('inviteCheck', visitor(req))
    if (!(await invitesRequired(this.flags))) return { usable: true }
    const parsed = inviteCheckBody.safeParse(body)
    return { usable: parsed.success && (await this.invites.isUsable(parsed.data.code)) }
  }

  /**
   * The youngest age that may join now, for what /join and the apps say before
   * anyone types a date: 18 during the 18+ beta, 13 once under-18 accounts are
   * open (UNDER_18_ACCOUNTS_ENABLED, ADR 0020 section 5). The same for everyone.
   * With it, whether /join asks for a date of birth or the "I am 18 or older" box
   * (BIRTH_DATE_ENABLED, off since 8 November 2026), and whether it asks for an
   * invite code (`needsInvite`, the inviteOnly flag).
   */
  @Get('v1/signup/age')
  async joinAgeNow() {
    return { joinAge: this.joinAge(), asksBirthDate: this.env.BIRTH_DATE_ENABLED, needsInvite: await invitesRequired(this.flags) }
  }

  /**
   * Lets /join refuse someone too young before they fill in a signup form, so the
   * age rules live here and not in the web app. The registration webhook decides
   * again. The date is not kept or logged: this answers and forgets it.
   */
  @Post('v1/signup/age')
  @HttpCode(200)
  async checkAge(@Req() req: FastifyRequest, @Body() body: unknown) {
    await this.limits.hit('signupAge', visitor(req))
    const parsed = ageCheckBody.safeParse(body)
    const age = signupAgeDecision(parsed.success ? parsed.data.birthDate : null, new Date(), this.env.UNDER_18_ACCOUNTS_ENABLED)
    const outcome = age.allowed ? 'allowed' : age.reason === 'age_not_confirmed' ? 'not_a_date' : 'too_young'
    return { outcome, joinAge: this.joinAge() }
  }

  private assertFromKratos(secret: string | undefined) {
    assertFromKratos(secret, this.env.KRATOS_WEBHOOK_SECRET)
  }

  /**
   * Called by Kratos (never by browsers; the web app does not proxy /internal)
   * just before it saves a new account. A 2xx lets the signup proceed. Nothing is
   * spent here: the signup can still fail, for example on a duplicate email. A
   * handle someone gave up recently is refused (MembersService.handleHeld).
   * While joining needs no invite (the inviteOnly flag off), the code is not
   * checked; the handle and the age still are.
   */
  @Post('internal/kratos/registration')
  @HttpCode(200)
  async registration(@Headers('x-webhook-secret') secret: string | undefined, @Body() body: unknown) {
    this.assertFromKratos(secret)
    const parsed = registrationHook.safeParse(body)
    if (!parsed.success || ((await invitesRequired(this.flags)) && !(await this.invites.isUsable(parsed.data.invite_code)))) {
      throw rejectSignup('That invite code is not valid any more. Ask whoever invited you for a new one.')
    }
    if (await this.members.handleHeld(parsed.data.handle, null)) {
      throw rejectSignup('That handle is not available. Go back and choose another.')
    }
    // Checked here, not only on /join, so a signup that skips that page is refused too.
    const age = this.signupAge(parsed.data)
    if (!age.allowed) {
      throw rejectSignup(
        age.reason !== 'age_not_confirmed'
          ? `Sorry, you cannot join HeyNaija yet: it is open to people aged ${this.joinAge()} and over.`
          : this.env.BIRTH_DATE_ENABLED
            ? 'Go back to your invite link and enter your date of birth to join.'
            : 'Go back to your invite link and confirm you are 18 or older to join.',
      )
    }
    return {}
  }

  /**
   * Called by Kratos just before it saves a change a member made in Settings. A
   * handle someone else gave up recently is refused; one the member gives up is
   * held for them. Kratos itself refuses a handle another account has now. An
   * account waiting to be deleted keeps its handle, which the erase holds
   * (docs/adr/0016).
   */
  @Post('internal/kratos/settings')
  @HttpCode(200)
  async settings(@Headers('x-webhook-secret') secret: string | undefined, @Body() body: unknown) {
    this.assertFromKratos(secret)
    const parsed = settingsHook.safeParse(body)
    if (!parsed.success) throw new BadRequestException()
    const { identity_id: memberId, handle, previous_handle: previous } = parsed.data
    if (handle === previous) return {}
    const [member] = await this.db
      .select({ deletionRequestedAt: members.deletionRequestedAt })
      .from(members)
      .where(eq(members.id, memberId))
    if (member?.deletionRequestedAt) throw handleKept()
    if (await this.members.handleHeld(handle, memberId)) throw handleUnavailable()
    await this.members.holdHandle(memberId, previous)
    return {}
  }

  /**
   * Called by Kratos once the account exists: this is where the invite is spent.
   * A code that came with the signup is spent even while joining needs none (the
   * inviteOnly flag off), if it has a use left, so an invite link still records
   * where someone came from; without one, the account joins all the same.
   */
  @Post('internal/kratos/registered')
  @HttpCode(200)
  async registered(@Headers('x-webhook-secret') secret: string | undefined, @Body() body: unknown) {
    this.assertFromKratos(secret)
    const parsed = registrationHook.safeParse(body)
    if (!parsed.success) {
      this.logger.warn('signup webhook with a body it could not read')
      return { redeemed: false }
    }
    const redeemed = await this.invites.redeem(parsed.data.invite_code, parsed.data.identity_id)
    // Losing a race for the last use, while joining needs an invite, leaves an
    // account without membership; the session guard refuses it. Kratos cannot
    // undo the signup at this point.
    const joined = redeemed || !(await invitesRequired(this.flags))
    if (!joined) this.logger.warn(`signup without a redeemable invite: ${parsed.data.identity_id}`)
    if (joined) {
      // The same decision as the first hook, which refused anything else.
      const age = this.signupAge(parsed.data)
      if (age.allowed) await this.governance.recordAgeDeclaration(parsed.data.identity_id, age.birthDate)
    }
    return { redeemed }
  }

  /**
   * What a signup's age allows. While signup asks for a date of birth, only a
   * date counts (signupAgeDecision). Otherwise the "I am 18 or older" box is
   * enough, and a date sent instead (the apps still send one) is checked the same
   * way but not kept: the record says only 18 or older. The box's cookie value
   * may also arrive as birth_date, from a Kratos still on the webhook body before
   * adult_declared came back.
   */
  private signupAge(body: RegistrationHook): SignupAgeDecision {
    const now = new Date()
    if (this.env.BIRTH_DATE_ENABLED) return signupAgeDecision(body.birth_date || null, now, this.env.UNDER_18_ACCOUNTS_ENABLED)
    if (body.adult_declared || body.birth_date === ADULT_BOX) return { allowed: true, birthDate: null }
    const age = signupAgeDecision(body.birth_date || null, now, false)
    return age.allowed ? { allowed: true, birthDate: null } : age
  }

  /** The youngest age that may join now: 18 during the 18+ beta, 13 once under-18 accounts are open. */
  private joinAge(): number {
    return this.env.UNDER_18_ACCOUNTS_ENABLED ? MINIMUM_AGE : ADULT_AGE
  }
}
