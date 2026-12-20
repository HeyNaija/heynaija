import { Body, Controller, Get, HttpCode, Inject, NotFoundException, Param, Post, Put, Query, Req, UseGuards } from '@nestjs/common'
import { z } from 'zod'
import { type AuthedRequest, OptionalSessionGuard, SessionGuard } from '../auth/session.guard.js'
import { paged, pageQuery, parse } from '../http.js'
import { RateLimiter } from '../rate-limit.js'
import { FindYourSetGuard } from '../schools/schools.controller.js'
import { CircleRefusedError, circleHttpError } from './circle-errors.js'
import { CirclesService } from './circles.service.js'

const peopleQuery = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(20),
  cursor: z.string().max(200).optional(),
})
const followingBody = z.object({ on: z.boolean() })

// Same answer for a circle that is not there and a malformed address: nothing to learn by probing.
const circleId = (id: string): string => {
  if (!z.uuid().safeParse(id).success) throw new NotFoundException()
  return id
}

/** A refusal as an HTTP answer, with a code the pages and apps can tell apart and words for the member. */
async function answer<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (err) {
    if (err instanceof CircleRefusedError) throw circleHttpError(err)
    throw err
  }
}

/**
 * Circles (docs/adr/0053): your circles, a circle's posts and people, and your
 * choices about each. Posting into one is `POST /v1/posts` with `circle`. Behind the
 * findYourSet flag, like the rest of Find your set.
 */
@Controller('v1/circles')
@UseGuards(OptionalSessionGuard, FindYourSetGuard, SessionGuard)
export class CirclesController {
  constructor(
    @Inject(CirclesService) private readonly circles: CirclesService,
    @Inject(RateLimiter) private readonly limits: RateLimiter,
  ) {}

  @Get()
  async mine(@Req() req: AuthedRequest) {
    return { circles: await answer(() => this.circles.mine(req.member.id)) }
  }

  @Get(':id')
  async circle(@Req() req: AuthedRequest, @Param('id') id: string) {
    return answer(() => this.circles.circle(req.member.id, circleId(id)))
  }

  @Get(':id/posts')
  async posts(@Req() req: AuthedRequest, @Param('id') id: string, @Query() query: unknown) {
    const { limit, cursor } = parse(pageQuery, query)
    return answer(() => paged(() => this.circles.postsOf(req.member.id, circleId(id), limit, cursor)))
  }

  @Get(':id/people')
  async people(@Req() req: AuthedRequest, @Param('id') id: string, @Query() query: unknown) {
    const { limit, cursor } = parse(peopleQuery, query)
    return answer(() => paged(() => this.circles.people(req.member.id, circleId(id), limit, cursor)))
  }

  /** "Leave this circle". */
  @Post(':id/leave')
  @HttpCode(204)
  async leave(@Req() req: AuthedRequest, @Param('id') id: string) {
    await this.limits.hit('action', req.member.id)
    await answer(() => this.circles.leave(req.member.id, circleId(id)))
  }

  /** "Join again". */
  @Post(':id/join')
  @HttpCode(204)
  async join(@Req() req: AuthedRequest, @Param('id') id: string) {
    await this.limits.hit('action', req.member.id)
    await answer(() => this.circles.join(req.member.id, circleId(id)))
  }

  /** "Show in my Following feed". */
  @Put(':id/following')
  @HttpCode(204)
  async following(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown) {
    const { on } = parse(followingBody, body)
    await this.limits.hit('action', req.member.id)
    await answer(() => this.circles.setInFollowing(req.member.id, circleId(id), on))
  }
}
