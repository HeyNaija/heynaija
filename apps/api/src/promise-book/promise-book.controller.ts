import { BadRequestException, Body, Controller, ForbiddenException, Get, Inject, NotFoundException, Param, Post, Put, Req, UseGuards } from '@nestjs/common'
import { z } from 'zod'
import { type AuthedRequest, SessionGuard } from '../auth/session.guard.js'
import { FeatureFlags } from '../flags/feature-flags.js'
import { parse } from '../http.js'
import { LinksService } from '../links/links.service.js'
import { NotAModeratorError } from '../moderation/moderation.service.js'
import { postText, StoryNotFoundError } from '../posts/posts.service.js'
import { PromiseBookClosedError, PromiseBookService } from './promise-book.service.js'
import { graphemes } from '../text.js'

const PROMISE_POST_MAX_GRAPHEMES = 1000
const promisePostText = postText.refine(
  (t) => graphemes(t) <= PROMISE_POST_MAX_GRAPHEMES,
  `post is longer than ${PROMISE_POST_MAX_GRAPHEMES} characters`,
)
const entryBody = z.object({ text: promisePostText })
const repliesBody = z.object({ open: z.boolean() })

const storyParam = (id: string): string => {
  if (!z.uuid().safeParse(id).success) throw new NotFoundException()
  return id
}

/** Not a site moderator: 403. The Promise Book not open to them: 404, as for a route that is not there. */
async function desk<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (err) {
    if (err instanceof NotAModeratorError) throw new ForbiddenException()
    if (err instanceof PromiseBookClosedError) throw new NotFoundException()
    if (err instanceof StoryNotFoundError) throw new BadRequestException({ code: 'story_gone', message: 'That entry is no longer there.' })
    throw err
  }
}

/** The Promise Book (promise-book.service.ts): a public line for the website, and the section on /mod. */
@Controller('v1')
export class PromiseBookController {
  constructor(
    @Inject(PromiseBookService) private readonly book: PromiseBookService,
    @Inject(LinksService) private readonly links: LinksService,
    @Inject(FeatureFlags) private readonly flags: FeatureFlags,
  ) {}

  /**
   * For the website's pages, the same for everyone: whether they are open,
   * whether pages not yet checked may show, and each entry's story with the date
   * of its latest update. Public.
   */
  @Get('promise-book')
  about() {
    return this.book.about()
  }

  @Get('moderation/promise-book')
  @UseGuards(SessionGuard)
  async desk(@Req() req: AuthedRequest) {
    return desk(() => this.book.desk(req.member.id))
  }

  /** A new entry, posted as @promisebook. */
  @Post('moderation/promise-book/entries')
  @UseGuards(SessionGuard)
  async newEntry(@Req() req: AuthedRequest, @Body() body: unknown) {
    const { text } = parse(entryBody, body)
    const { id, linkUrl } = await desk(() => this.book.newEntry(req.member.id, text))
    await this.preview(linkUrl)
    return { id }
  }

  /** An update to one of its entries. */
  @Post('moderation/promise-book/entries/:id/updates')
  @UseGuards(SessionGuard)
  async addUpdate(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown) {
    const { text } = parse(entryBody, body)
    const { id: update, linkUrl } = await desk(() => this.book.addUpdate(req.member.id, storyParam(id), text))
    await this.preview(linkUrl)
    return { id: update }
  }

  /** Closes or opens replies on every Promise Book post. */
  @Put('moderation/promise-book/replies')
  @UseGuards(SessionGuard)
  async replies(@Req() req: AuthedRequest, @Body() body: unknown) {
    const { open } = parse(repliesBody, body)
    return desk(() => this.book.setReplies(req.member.id, open))
  }

  /** As for any post: the first link's card is read a few seconds on, while link previews are on. */
  private async preview(linkUrl: string | null) {
    if (linkUrl && (await this.flags.isEnabled('linkPreviews', null))) await this.links.request(linkUrl)
  }
}
