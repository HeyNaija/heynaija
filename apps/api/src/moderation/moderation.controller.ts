import { REPORT_REASONS } from '@heynaija/db'
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common'
import { z } from 'zod'
import { type AuthedRequest, SessionGuard, SuspendedAllowedGuard } from '../auth/session.guard.js'
import { FeatureFlags } from '../flags/feature-flags.js'
import { handleParam, parse, slugParam } from '../http.js'
import { cleanLine, cleanLines, graphemes } from '../text.js'
import { RateLimiter } from '../rate-limit.js'
import { FEATURED_COMMUNITIES_MAX, ModerationService, ModerationTargetError, NotAModeratorError, RESOLUTIONS } from './moderation.service.js'

const reasons = REPORT_REASONS.filter((r) => r !== 'appeal')
// Only a post can be marked sensitive, so only a post can be reported for not being marked.
const unlabellable = reasons.filter((r) => r !== 'needs_label')
const details = z.string().trim().max(500).default('')
const note = z.object({ note: z.string().trim().max(500).default('') })

const reportBody = z.union([
  z.object({ postId: z.uuid(), reason: z.enum(reasons), details }),
  z.object({ handle: handleParam, reason: z.enum(unlabellable), details }),
  z.object({ gistId: z.uuid(), reason: z.enum(unlabellable), details }),
  z.object({ communitySlug: slugParam, reason: z.enum(unlabellable), details }),
])
// Report a safety concern, from Settings: about no one post or account, so what happened is required.
const concernBody = z.object({ reason: z.enum(unlabellable), details: z.string().trim().min(10).max(1000) })
const appealBody = z.object({ message: z.string().trim().min(10).max(1000) })
const resolveBody = note.extend({ resolution: z.enum(RESOLUTIONS) })

/** Length as the person typing sees it, and never more than this many characters. */
const line = (min: number, max: number, what: string) =>
  z
    .string()
    .transform(cleanLine)
    .refine((t) => graphemes(t) >= min, `${what} needs at least ${min} characters`)
    .refine((t) => t.length <= max * 16 && graphemes(t) <= max, `${what} is longer than ${max} characters`)

// A site moderator makes a community. The address is the web app's to suggest from the name.
const newCommunityBody = note.extend({
  slug: slugParam.min(3),
  name: line(3, 50, 'the name'),
  description: line(10, 300, 'the description'),
  // Blank lines carry nothing: the community page shows one rule a line.
  rules: z
    .string()
    .transform((t) => cleanLines(t).replace(/\n+/g, '\n'))
    .refine((t) => t.length <= 2000, 'the rules are longer than 2,000 characters')
    .default(''),
  moderator: z.preprocess((v) => (v === '' ? null : v), handleParam.nullable().default(null)),
})

// The featured communities, in order; an empty list features none.
const featuredBody = note.extend({ slugs: z.array(slugParam).max(FEATURED_COMMUNITIES_MAX) })

/** Maps the service's refusals onto HTTP: not allowed is 403, cannot be done is 400. */
async function guarded<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (err) {
    if (err instanceof NotAModeratorError) throw new ForbiddenException()
    if (err instanceof ModerationTargetError) throw new BadRequestException(err.message)
    throw err
  }
}

@Controller('v1')
export class ModerationController {
  constructor(
    @Inject(ModerationService) private readonly moderation: ModerationService,
    @Inject(RateLimiter) private readonly limits: RateLimiter,
    @Inject(FeatureFlags) private readonly flags: FeatureFlags,
  ) {}

  @Post('reports')
  @HttpCode(204)
  @UseGuards(SessionGuard)
  async report(@Req() req: AuthedRequest, @Body() body: unknown) {
    const input = parse(reportBody, body)
    if (input.reason === 'needs_label' && !(await this.flags.isEnabled('adultLabels', req.member.id))) {
      throw new BadRequestException({ code: 'feature_unavailable', message: 'Content warnings are not available yet' })
    }
    await this.limits.hit('report', req.member.id)
    await guarded(() => this.moderation.report(req.member.id, input, input.reason, input.details))
  }

  /** Report a safety concern (Settings): what a member saw or what happened to them, not tied to one post or account. */
  @Post('reports/concern')
  @HttpCode(204)
  @UseGuards(SessionGuard)
  async reportConcern(@Req() req: AuthedRequest, @Body() body: unknown) {
    const { reason, details } = parse(concernBody, body)
    await this.limits.hit('report', req.member.id)
    await guarded(() => this.moderation.reportConcern(req.member.id, reason, details))
  }

  @Post('appeals')
  @HttpCode(204)
  @UseGuards(SuspendedAllowedGuard)
  async appeal(@Req() req: AuthedRequest, @Body() body: unknown) {
    const { message } = parse(appealBody, body)
    await this.limits.hit('report', req.member.id)
    await guarded(() => this.moderation.appeal(req.member.id, message))
  }

  /** Where the member's latest appeal stands; null if they never appealed. */
  @Get('appeals/latest')
  @UseGuards(SuspendedAllowedGuard)
  async latestAppeal(@Req() req: AuthedRequest) {
    return { appeal: await this.moderation.latestAppeal(req.member.id) }
  }

  @Get('moderation/reports')
  @UseGuards(SessionGuard)
  queue(@Req() req: AuthedRequest) {
    return guarded(() => this.moderation.queue(req.member.id))
  }

  @Get('moderation/log')
  @UseGuards(SessionGuard)
  log(@Req() req: AuthedRequest) {
    return guarded(() => this.moderation.log(req.member.id))
  }

  @Post('moderation/reports/:id/resolve')
  @HttpCode(204)
  @UseGuards(SessionGuard)
  async resolve(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown) {
    const { resolution, note: why } = parse(resolveBody, body)
    const reportId = parse(z.uuid(), id)
    await guarded(() => this.moderation.resolve(req.member.id, reportId, resolution, why))
  }

  @Post('moderation/posts/:id/restore')
  @HttpCode(204)
  @UseGuards(SessionGuard)
  async restore(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown) {
    const postId = parse(z.uuid(), id)
    await guarded(() => this.moderation.restorePost(req.member.id, postId, parse(note, body ?? {}).note))
  }

  /** Takes a moderator's sensitive mark off a post, on appeal (ADR 0020). */
  @Post('moderation/posts/:id/unlabel')
  @HttpCode(204)
  @UseGuards(SessionGuard)
  async unlabel(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown) {
    const postId = parse(z.uuid(), id)
    await guarded(() => this.moderation.unlabelPost(req.member.id, postId, parse(note, body ?? {}).note))
  }

  /** Takes a moderator's Unverified result label off a post (docs/adr/0049). Site moderators only. */
  @Post('moderation/posts/:id/unlabel-unverified')
  @HttpCode(204)
  @UseGuards(SessionGuard)
  async unlabelUnverified(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown) {
    const postId = parse(z.uuid(), id)
    await guarded(() => this.moderation.unlabelUnverified(req.member.id, postId, parse(note, body ?? {}).note))
  }

  /** The posts that carry a moderator's label now (docs/adr/0049). Site moderators only. */
  @Get('moderation/labelled')
  @UseGuards(SessionGuard)
  async labelled(@Req() req: AuthedRequest) {
    return { posts: await guarded(() => this.moderation.labelledPosts(req.member.id)) }
  }

  @Post('moderation/members/:handle/reinstate')
  @HttpCode(204)
  @UseGuards(SessionGuard)
  async reinstate(@Req() req: AuthedRequest, @Param('handle') handle: string, @Body() body: unknown) {
    const who = parse(handleParam, handle)
    await guarded(() => this.moderation.setSuspended(req.member.id, who, false, parse(note, body ?? {}).note))
  }

  /** Every community and who moderates it. Site moderators only. */
  @Get('moderation/moderators')
  @UseGuards(SessionGuard)
  roster(@Req() req: AuthedRequest) {
    return guarded(() => this.moderation.moderatorRoster(req.member.id))
  }

  @Post('moderation/communities/:slug/photo/remove')
  @HttpCode(204)
  @UseGuards(SessionGuard)
  async removeCommunityPhoto(@Req() req: AuthedRequest, @Param('slug') slug: string, @Body() body: unknown) {
    await guarded(() => this.moderation.removeCommunityPhoto(req.member.id, parse(slugParam, slug), parse(note, body ?? {}).note))
  }

  /** A site moderator makes a new community, with its first moderator if one is named. */
  @Post('moderation/communities')
  @UseGuards(SessionGuard)
  async createCommunity(@Req() req: AuthedRequest, @Body() body: unknown) {
    const { note: why, ...community } = parse(newCommunityBody, body)
    return guarded(() => this.moderation.createCommunity(req.member.id, community, why))
  }

  /** A site moderator sets which communities are featured, first in every list of communities. */
  @Put('moderation/communities/featured')
  @HttpCode(204)
  @UseGuards(SessionGuard)
  async setFeaturedCommunities(@Req() req: AuthedRequest, @Body() body: unknown) {
    const { note: why, slugs } = parse(featuredBody, body)
    await guarded(() => this.moderation.setFeaturedCommunities(req.member.id, slugs, why))
  }

  @Put('moderation/communities/:slug/moderators/:handle')
  @HttpCode(204)
  @UseGuards(SessionGuard)
  async grant(@Req() req: AuthedRequest, @Param('slug') slug: string, @Param('handle') handle: string, @Body() body: unknown) {
    const [where, who] = [parse(slugParam, slug), parse(handleParam, handle)]
    await guarded(() => this.moderation.assignCommunityModerator(req.member.id, who, where, true, parse(note, body ?? {}).note))
  }

  @Delete('moderation/communities/:slug/moderators/:handle')
  @HttpCode(204)
  @UseGuards(SessionGuard)
  async revoke(@Req() req: AuthedRequest, @Param('slug') slug: string, @Param('handle') handle: string) {
    const [where, who] = [parse(slugParam, slug), parse(handleParam, handle)]
    await guarded(() => this.moderation.assignCommunityModerator(req.member.id, who, where, false))
  }
}
