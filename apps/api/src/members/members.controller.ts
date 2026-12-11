import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common'
import { z } from 'zod'
import {
  type AuthedRequest,
  type MaybeAuthedRequest,
  OptionalSessionGuard,
  SessionGuard,
} from '../auth/session.guard.js'
import { handleParam, paged, pageQuery, parse } from '../http.js'
import { PostsService, PROFILE_FILTERS } from '../posts/posts.service.js'
import { RateLimiter } from '../rate-limit.js'
import { FeatureFlags } from '../flags/feature-flags.js'
import { LabelNotAllowedError } from '../governance/adult-content.js'
import {
  BellRefusedError,
  CannotFollowSelfError,
  type FollowList,
  ListsHiddenError,
  MarkSetByModeratorError,
  MembersService,
  profileInput,
  sensitiveSettingsInput,
} from './members.service.js'

const memberPostsQuery = pageQuery.extend({ filter: z.enum(PROFILE_FILTERS).default('posts') })

const handleOf = (raw: string): string => {
  const parsed = handleParam.safeParse(raw)
  if (!parsed.success) throw new NotFoundException()
  return parsed.data
}

@Controller('v1/members')
export class MembersController {
  constructor(
    @Inject(MembersService) private readonly members: MembersService,
    @Inject(PostsService) private readonly posts: PostsService,
    @Inject(RateLimiter) private readonly limits: RateLimiter,
  ) {}

  @Get(':handle')
  @UseGuards(OptionalSessionGuard)
  async profile(@Req() req: MaybeAuthedRequest, @Param('handle') handle: string) {
    const viewerId = req.member?.id ?? null
    const profile = await this.members.profile(viewerId, handleOf(handle))
    if (profile) return profile
    // A handle given up recently: say which one its owner uses now, so the web
    // app can send old links there.
    const movedTo = await this.members.movedTo(viewerId, handleOf(handle))
    throw new NotFoundException(movedTo ? { movedTo } : undefined)
  }

  @Get(':handle/posts')
  @UseGuards(OptionalSessionGuard)
  async memberPosts(@Req() req: MaybeAuthedRequest, @Param('handle') handle: string, @Query() query: unknown) {
    const { limit, cursor, filter } = parse(memberPostsQuery, query)
    const viewerId = req.member?.id ?? null
    const profile = await this.members.profile(viewerId, handleOf(handle))
    if (!profile) throw new NotFoundException()
    const page = await paged(() => this.posts.byAuthor(viewerId, profile.id, limit, cursor, filter))
    // The first page of posts also brings the one pinned above them.
    if (filter !== 'posts' || cursor) return page
    return { ...page, pinned: await this.posts.pinnedOnProfile(viewerId, profile.id) }
  }

  // The lists on a profile (docs/adr/0046): for members only, as on X.
  @Get(':handle/followers')
  @UseGuards(SessionGuard)
  followers(@Req() req: AuthedRequest, @Param('handle') handle: string, @Query() query: unknown) {
    return this.followList(req, handle, 'followers', query)
  }

  @Get(':handle/following')
  @UseGuards(SessionGuard)
  following(@Req() req: AuthedRequest, @Param('handle') handle: string, @Query() query: unknown) {
    return this.followList(req, handle, 'following', query)
  }

  /** Followers of theirs whom the viewer follows too: X's "Followers you know". */
  @Get(':handle/followers/known')
  @UseGuards(SessionGuard)
  knownFollowers(@Req() req: AuthedRequest, @Param('handle') handle: string, @Query() query: unknown) {
    return this.followList(req, handle, 'known', query)
  }

  private async followList(req: AuthedRequest, handle: string, list: FollowList, query: unknown) {
    const { limit, cursor } = parse(pageQuery, query)
    await this.limits.hit('followList', req.member.id)
    try {
      const page = await paged(() => this.members.followList(req.member.id, handleOf(handle), list, limit, cursor))
      if (!page) throw new NotFoundException()
      return page
    } catch (err) {
      if (err instanceof ListsHiddenError) {
        throw new ForbiddenException({ code: err.reason === 'blocked' ? 'blocked' : 'lists_hidden', message: err.message })
      }
      throw err
    }
  }

  @Put(':handle/follow')
  @HttpCode(204)
  @UseGuards(SessionGuard)
  async follow(@Req() req: AuthedRequest, @Param('handle') handle: string) {
    await this.limits.hit('action', req.member.id)
    try {
      if (!(await this.members.follow(req.member.id, handleOf(handle)))) throw new NotFoundException()
    } catch (err) {
      if (err instanceof CannotFollowSelfError) throw new BadRequestException(err.message)
      throw err
    }
  }

  @Delete(':handle/follow')
  @HttpCode(204)
  @UseGuards(SessionGuard)
  async unfollow(@Req() req: AuthedRequest, @Param('handle') handle: string) {
    if (!(await this.members.unfollow(req.member.id, handleOf(handle)))) throw new NotFoundException()
  }

  /** The bell on a profile (docs/adr/0047): told about each of their new posts. Only for someone you follow. */
  @Put(':handle/bell')
  @HttpCode(204)
  @UseGuards(SessionGuard)
  async ringBell(@Req() req: AuthedRequest, @Param('handle') handle: string) {
    await this.setBell(req, handle, true)
  }

  @Delete(':handle/bell')
  @HttpCode(204)
  @UseGuards(SessionGuard)
  async silenceBell(@Req() req: AuthedRequest, @Param('handle') handle: string) {
    await this.setBell(req, handle, false)
  }

  private async setBell(req: AuthedRequest, handle: string, on: boolean) {
    await this.limits.hit('action', req.member.id)
    try {
      if (!(await this.members.setBell(req.member.id, handleOf(handle), on))) throw new NotFoundException()
    } catch (err) {
      if (err instanceof BellRefusedError) throw new ForbiddenException({ code: err.reason, message: err.message })
      throw err
    }
  }

  @Put(':handle/block')
  @HttpCode(204)
  @UseGuards(SessionGuard)
  async block(@Req() req: AuthedRequest, @Param('handle') handle: string) {
    await this.limits.hit('action', req.member.id)
    if (!(await this.members.block(req.member.id, handleOf(handle)))) throw new NotFoundException()
  }

  @Delete(':handle/block')
  @HttpCode(204)
  @UseGuards(SessionGuard)
  async unblock(@Req() req: AuthedRequest, @Param('handle') handle: string) {
    await this.members.unblock(req.member.id, handleOf(handle))
  }

  @Put(':handle/mute')
  @HttpCode(204)
  @UseGuards(SessionGuard)
  async mute(@Req() req: AuthedRequest, @Param('handle') handle: string) {
    await this.limits.hit('action', req.member.id)
    if (!(await this.members.mute(req.member.id, handleOf(handle)))) throw new NotFoundException()
  }

  @Delete(':handle/mute')
  @HttpCode(204)
  @UseGuards(SessionGuard)
  async unmute(@Req() req: AuthedRequest, @Param('handle') handle: string) {
    await this.members.unmute(req.member.id, handleOf(handle))
  }
}

/** The member's own name and bio. */
@Controller('v1/me/profile')
export class OwnProfileController {
  constructor(
    @Inject(MembersService) private readonly members: MembersService,
    @Inject(RateLimiter) private readonly limits: RateLimiter,
  ) {}

  @Put()
  @HttpCode(204)
  @UseGuards(SessionGuard)
  async update(@Req() req: AuthedRequest, @Body() body: unknown) {
    const profile = parse(profileInput, body)
    await this.limits.hit('profile', req.member.id)
    await this.members.updateProfile(req.member.id, profile)
  }
}

/** The member's own choices about posts marked sensitive (ADR 0020). */
@Controller('v1/me/sensitive')
export class OwnSensitiveSettingsController {
  constructor(
    @Inject(MembersService) private readonly members: MembersService,
    @Inject(RateLimiter) private readonly limits: RateLimiter,
    @Inject(FeatureFlags) private readonly flags: FeatureFlags,
  ) {}

  @Put()
  @HttpCode(204)
  @UseGuards(SessionGuard)
  async update(@Req() req: AuthedRequest, @Body() body: unknown) {
    const settings = parse(sensitiveSettingsInput, body)
    // Marking everything you post is gated by adultLabels; stopping always works.
    if (settings.markPosts && !(await this.flags.isEnabled('adultLabels', req.member.id))) {
      throw new BadRequestException({ code: 'feature_unavailable', message: 'Content warnings are not available yet' })
    }
    await this.limits.hit('profile', req.member.id)
    try {
      await this.members.setSensitiveSettings(req.member.id, settings)
    } catch (err) {
      if (err instanceof LabelNotAllowedError) throw new ForbiddenException({ code: 'label_not_allowed', message: err.message })
      if (err instanceof MarkSetByModeratorError) throw new ForbiddenException({ code: 'set_by_moderator', message: err.message })
      throw err
    }
  }
}
