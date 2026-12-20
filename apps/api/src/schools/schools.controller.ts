import {
  type CanActivate,
  Body,
  ConflictException,
  Controller,
  Delete,
  type ExecutionContext,
  ForbiddenException,
  Get,
  HttpCode,
  HttpException,
  Inject,
  Injectable,
  NotFoundException,
  Param,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common'
import { BadRequestException } from '@nestjs/common'
import { ORG_FINDABLE, ORG_KINDS, ORG_OPERATING } from '@heynaija/db'
import { z } from 'zod'
import { type AuthedRequest, type MaybeAuthedRequest, OptionalSessionGuard, SessionGuard } from '../auth/session.guard.js'
import { FeatureFlags } from '../flags/feature-flags.js'
import { handleParam, parse, routeNotFound } from '../http.js'
import { RateLimiter } from '../rate-limit.js'
import { SCHOOL_REPORT_REASONS, SchoolChangesService } from './school-changes.js'
import { PEOPLE_LISTS, SchoolPeopleService } from './school-people.js'
import { places, PossibleDuplicatesError, SchoolRefusedError, SchoolsService } from './schools.service.js'

/**
 * First guard on every Find your set route after OptionalSessionGuard (so a flag's
 * list of members can see the viewer) and before SessionGuard (so a signed-out
 * caller learns nothing either): while the findYourSet flag is off for the caller,
 * the route answers like one that is not there (docs/adr/0050).
 */
@Injectable()
export class FindYourSetGuard implements CanActivate {
  constructor(@Inject(FeatureFlags) private readonly flags: FeatureFlags) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<MaybeAuthedRequest>()
    const open = req.member ? await this.flags.isEnabled('findYourSet', req.member.id) : await this.flags.onForAnyone('findYourSet')
    if (open) return true
    throw routeNotFound(req)
  }
}

const year = z.coerce.number().int().min(1000).max(9999)
const schoolSlug = z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/).max(80)
const country = z.string().regex(/^[A-Z]{2}$/)
const placeSlug = z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/).max(60)

const searchQuery = z.object({
  country: country.default('NG'),
  state: placeSlug.optional(),
  lga: placeSlug.optional(),
  town: z.string().max(60).optional(),
  year: year.optional(),
  q: z.string().max(120).optional(),
})

const entryBody = z.object({
  startYear: year,
  endYear: year,
  leftEarly: z.boolean().default(false),
  siteId: z.uuid().nullable().default(null),
  findable: z.enum(ORG_FINDABLE).default('only_me'),
  onProfile: z.boolean().default(false),
  // Who is who (docs/adr/0051): left out keeps them as they are, null or blank empties them.
  knownAs: z.string().max(400).nullable().optional(),
  classOrCourse: z.string().max(400).nullable().optional(),
  // Your set, when not the year you finished, and a second set you were in (docs/adr/0051):
  // left out keeps them, null clears them.
  setYear: year.nullable().optional(),
  otherSetYear: year.nullable().optional(),
})

const newSchoolBody = z.object({
  kind: z.enum(ORG_KINDS),
  name: z.string().max(400),
  otherNames: z.array(z.string().max(400)).max(10).default([]),
  place: z.object({
    country: country.default('NG'),
    state: placeSlug.nullable().default(null),
    lga: placeSlug.nullable().default(null),
    town: z.string().max(400),
    landmark: z.string().max(400).nullable().default(null),
  }),
  operating: z.enum(ORG_OPERATING).default('unknown'),
  closedYear: year.nullable().default(null),
  entry: entryBody.omit({ siteId: true }),
  confirmNew: z.boolean().default(false),
})

const peopleQuery = z.object({
  list: z.enum(PEOPLE_LISTS),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  cursor: z.string().max(200).optional(),
})

const handleBody = z.object({ handle: handleParam })

// Step 3 (docs/adr/0052): changes to a school.
const yearOrNull = year.nullable().default(null)
const nameValueBody = z.object({ name: z.string().max(400), shortForm: z.boolean().default(false), fromYear: yearOrNull, toYear: yearOrNull })
const siteValueBody = z.object({
  country: country.default('NG'),
  state: placeSlug.nullable().default(null),
  lga: placeSlug.nullable().default(null),
  town: z.string().max(400),
  landmark: z.string().max(400).nullable().default(null),
  fromYear: yearOrNull,
  toYear: yearOrNull,
})
const changeBody = z.discriminatedUnion('what', [
  z.object({ what: z.literal('name'), targetId: z.uuid().nullable().default(null), after: nameValueBody.nullable() }),
  z.object({ what: z.literal('site'), targetId: z.uuid().nullable().default(null), after: siteValueBody.nullable() }),
  z.object({
    what: z.literal('details'),
    after: z.object({ kind: z.enum(ORG_KINDS), openedYear: yearOrNull, operating: z.enum(ORG_OPERATING), closedYear: yearOrNull }),
  }),
])
const mergeBody = z.object({ with: schoolSlug })
const answerBody = z.object({ yes: z.boolean() })
const noteBody = z.object({ note: z.string().max(500).default('') })
const reportBody = z.object({ reason: z.enum(SCHOOL_REPORT_REASONS), details: z.string().max(500).default('') })
const historyQuery = z.object({ cursor: z.string().max(60).optional() })

const handleOf = (handle: string): string => {
  const parsed = handleParam.safeParse(handle)
  if (!parsed.success) throw new NotFoundException()
  return parsed.data
}

const changeIdOf = (id: string): string => {
  if (!z.uuid().safeParse(id).success) throw new NotFoundException()
  return id
}

const slugOf = (slug: string): string => {
  if (!schoolSlug.safeParse(slug).success) throw new NotFoundException()
  return slug
}

/** A refusal as an HTTP answer, with a code the pages and apps can tell apart and words for the member. */
async function answer<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (err) {
    if (err instanceof PossibleDuplicatesError) {
      throw new ConflictException({ code: 'possible_duplicates', message: err.message, matches: err.matches })
    }
    if (err instanceof SchoolRefusedError) {
      const body = { code: err.code, message: err.message }
      if (err.status === 403) throw new ForbiddenException(body)
      if (err.status === 404) throw new NotFoundException(body)
      if (err.status === 409) throw new ConflictException(body)
      if (err.status === 429) throw new HttpException(body, 429)
      throw new BadRequestException(body)
    }
    throw err
  }
}

const GUARDS = [OptionalSessionGuard, FindYourSetGuard, SessionGuard] as const

/** The list of schools (docs/adr/0050): the place pickers, search, a school's page, and adding a school that is not here yet. */
@Controller('v1/schools')
@UseGuards(...GUARDS)
export class SchoolsController {
  constructor(
    @Inject(SchoolsService) private readonly schools: SchoolsService,
    @Inject(RateLimiter) private readonly limits: RateLimiter,
  ) {}

  /** Nigeria's states and LGAs, and the countries for a school abroad. The same for everyone. */
  @Get('places')
  places() {
    return places()
  }

  @Get('search')
  async search(@Req() req: AuthedRequest, @Query() query: unknown) {
    const parsed = parse(searchQuery, query)
    await this.limits.hit('search', req.member.id)
    return { schools: await answer(() => this.schools.search(req.member.id, parsed)) }
  }

  /** A new school with your years at it. 409 `possible_duplicates` with `matches` until `confirmNew`. */
  @Post()
  async create(@Req() req: AuthedRequest, @Body() body: unknown) {
    const input = parse(newSchoolBody, body)
    await this.limits.hit('action', req.member.id)
    return answer(() => this.schools.create(req.member.id, input))
  }

  @Get(':slug')
  async school(@Req() req: AuthedRequest, @Param('slug') slug: string) {
    return answer(() => this.schools.school(req.member.id, slugOf(slug)))
  }
}

/** Your own schools: the list in Settings, and adding, changing or removing one. */
@Controller('v1/me/schools')
@UseGuards(...GUARDS)
export class OwnSchoolsController {
  constructor(
    @Inject(SchoolsService) private readonly schools: SchoolsService,
    @Inject(RateLimiter) private readonly limits: RateLimiter,
    @Inject(SchoolPeopleService) private readonly people: SchoolPeopleService,
  ) {}

  /**
   * A page of one list of people at one of your schools (docs/adr/0051): `set`,
   * `years` or `school`. 403 `not_yours` or `only_me` while you cannot see them.
   */
  @Get(':slug/people')
  async peopleList(@Req() req: AuthedRequest, @Param('slug') slug: string, @Query() query: unknown) {
    const { list, limit, cursor } = parse(peopleQuery, query)
    await this.limits.hit('schoolPeople', req.member.id)
    return answer(() => this.people.people(req.member.id, slugOf(slug), list, limit, cursor))
  }

  /** "I don't know this person": hides them from your lists at this school. */
  @Post(':slug/hidden')
  @HttpCode(204)
  async hide(@Req() req: AuthedRequest, @Param('slug') slug: string, @Body() body: unknown) {
    const { handle } = parse(handleBody, body)
    await this.limits.hit('action', req.member.id)
    await answer(() => this.people.hide(req.member.id, slugOf(slug), handle))
  }

  /** Shows someone you hid at this school again. */
  @Delete(':slug/hidden/:handle')
  @HttpCode(204)
  async unhide(@Req() req: AuthedRequest, @Param('slug') slug: string, @Param('handle') handle: string) {
    await this.limits.hit('action', req.member.id)
    await answer(() => this.people.unhide(req.member.id, slugOf(slug), handleOf(handle)))
  }

  /** Shows everyone you hid at this school again. */
  @Delete(':slug/hidden')
  @HttpCode(204)
  async unhideAll(@Req() req: AuthedRequest, @Param('slug') slug: string) {
    await this.limits.hit('action', req.member.id)
    await answer(() => this.people.unhide(req.member.id, slugOf(slug), null))
  }

  @Get()
  async mine(@Req() req: AuthedRequest) {
    return { schools: await answer(() => this.schools.mine(req.member.id)) }
  }

  /** Adds a school that is already here, or changes your years or choices at one of yours. */
  @Put(':slug')
  async set(@Req() req: AuthedRequest, @Param('slug') slug: string, @Body() body: unknown) {
    const entry = parse(entryBody, body)
    await this.limits.hit('action', req.member.id)
    const school = slugOf(slug)
    return answer(() =>
      this.schools.setEntry(req.member.id, school, entry, async () => {
        try {
          await this.limits.hit('schoolYears', `${req.member.id}:${school}`)
        } catch (err) {
          if (err instanceof HttpException && err.getStatus() === 429) {
            throw new SchoolRefusedError(
              'years_changed_too_often',
              'You have changed your years at this school too often. You can change them again in a few weeks.',
              429,
            )
          }
          throw err
        }
      }),
    )
  }

  @Delete(':slug')
  @HttpCode(204)
  async remove(@Req() req: AuthedRequest, @Param('slug') slug: string) {
    await this.limits.hit('action', req.member.id)
    if (!(await this.schools.remove(req.member.id, slugOf(slug)))) throw new NotFoundException()
  }
}

/**
 * Members correct the list (docs/adr/0052): a school's history, suggesting a change
 * or a merge, answering, withdrawing, undoing; "This isn't my school"; Report this
 * school; and, for site moderators, locking a school and undoing at once.
 */
@Controller('v1')
@UseGuards(...GUARDS)
export class SchoolChangesController {
  constructor(
    @Inject(SchoolChangesService) private readonly changes: SchoolChangesService,
    @Inject(RateLimiter) private readonly limits: RateLimiter,
  ) {}

  /** The school's history, newest first. */
  @Get('schools/:slug/changes')
  async history(@Req() req: AuthedRequest, @Param('slug') slug: string, @Query() query: unknown) {
    const { cursor } = parse(historyQuery, query)
    return answer(() => this.changes.history(req.member.id, slugOf(slug), cursor ?? null))
  }

  /** Suggests a change to a name, a place or the details. Live at once when no other member could answer it. */
  @Post('schools/:slug/changes')
  async propose(@Req() req: AuthedRequest, @Param('slug') slug: string, @Body() body: unknown) {
    const input = parse(changeBody, body)
    await this.limits.hit('schoolChanges', req.member.id)
    return { change: await answer(() => this.changes.propose(req.member.id, slugOf(slug), input)) }
  }

  /** "This is the same school as…" another school. */
  @Post('schools/:slug/merge')
  async merge(@Req() req: AuthedRequest, @Param('slug') slug: string, @Body() body: unknown) {
    const { with: other } = parse(mergeBody, body)
    await this.limits.hit('schoolChanges', req.member.id)
    return { change: await answer(() => this.changes.proposeMerge(req.member.id, slugOf(slug), other)) }
  }

  @Post('schools/changes/:id/vote')
  async vote(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown) {
    const { yes } = parse(answerBody, body)
    await this.limits.hit('action', req.member.id)
    return { change: await answer(() => this.changes.answer(req.member.id, changeIdOf(id), yes)) }
  }

  @Post('schools/changes/:id/withdraw')
  async withdraw(@Req() req: AuthedRequest, @Param('id') id: string) {
    await this.limits.hit('action', req.member.id)
    return { change: await answer(() => this.changes.withdraw(req.member.id, changeIdOf(id))) }
  }

  /** Suggests undoing a live change. */
  @Post('schools/changes/:id/undo')
  async undo(@Req() req: AuthedRequest, @Param('id') id: string) {
    await this.limits.hit('schoolChanges', req.member.id)
    return { change: await answer(() => this.changes.proposeUndo(req.member.id, changeIdOf(id))) }
  }

  /** Site moderators: undoes a live change at once. */
  @Post('schools/changes/:id/undo-now')
  async undoNow(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown) {
    const { note } = parse(noteBody, body ?? {})
    await this.limits.hit('action', req.member.id)
    return { change: await answer(() => this.changes.undoNow(req.member.id, changeIdOf(id), note)) }
  }

  @Post('schools/:slug/lock')
  @HttpCode(204)
  async lock(@Req() req: AuthedRequest, @Param('slug') slug: string, @Body() body: unknown) {
    const { note } = parse(noteBody, body ?? {})
    await this.limits.hit('action', req.member.id)
    await answer(() => this.changes.lock(req.member.id, slugOf(slug), note))
  }

  @Post('schools/:slug/unlock')
  @HttpCode(204)
  async unlock(@Req() req: AuthedRequest, @Param('slug') slug: string, @Body() body: unknown) {
    const { note } = parse(noteBody, body ?? {})
    await this.limits.hit('action', req.member.id)
    await answer(() => this.changes.unlock(req.member.id, slugOf(slug), note))
  }

  /** Report this school, to site moderators. */
  @Post('schools/:slug/report')
  @HttpCode(204)
  async report(@Req() req: AuthedRequest, @Param('slug') slug: string, @Body() body: unknown) {
    const { reason, details } = parse(reportBody, body)
    await this.limits.hit('report', req.member.id)
    await answer(() => this.changes.report(req.member.id, slugOf(slug), reason, details))
  }

  /** What waits for your answer at your schools. */
  @Get('me/schools/questions')
  async questions(@Req() req: AuthedRequest) {
    return { changes: await answer(() => this.changes.questions(req.member.id)) }
  }

  /** "This isn't my school": back to the school you added, after a merge brought you here. */
  @Post('me/schools/:slug/not-mine')
  async notMine(@Req() req: AuthedRequest, @Param('slug') slug: string) {
    await this.limits.hit('action', req.member.id)
    return answer(() => this.changes.notMine(req.member.id, slugOf(slug)))
  }
}
