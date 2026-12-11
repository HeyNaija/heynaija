import { Controller, Get, Inject, NotFoundException, Param } from '@nestjs/common'
import { SitemapService } from './sitemap.service.js'

/** A page number as the web app sends it: 1, 2, ...; anything else is a page that does not exist. */
const pageOf = (raw: string): number => {
  if (!/^[1-9][0-9]{0,5}$/.test(raw)) throw new NotFoundException()
  return Number(raw)
}

/**
 * The posts and profiles in the sitemap (docs/adr/0045). Always what a signed-out
 * visitor may open, whoever asks: no route here reads a session.
 */
@Controller('v1/sitemap')
export class SitemapController {
  constructor(@Inject(SitemapService) private readonly sitemap: SitemapService) {}

  /** How many pages of posts and of profiles there are. */
  @Get()
  index() {
    return this.sitemap.index()
  }

  @Get('posts/:page')
  async posts(@Param('page') page: string) {
    const posts = await this.sitemap.posts(pageOf(page))
    if (!posts) throw new NotFoundException()
    return { posts }
  }

  @Get('profiles/:page')
  async profiles(@Param('page') page: string) {
    const profiles = await this.sitemap.profiles(pageOf(page))
    if (!profiles) throw new NotFoundException()
    return { profiles }
  }
}
