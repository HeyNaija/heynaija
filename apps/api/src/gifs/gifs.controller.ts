import { Controller, Get, Inject } from '@nestjs/common'
import type { Env } from '../env.js'
import { ENV } from '../tokens.js'
import { gifKeysFrom } from './registry.js'

@Controller('v1/gifs')
export class GifsController {
  constructor(@Inject(ENV) private readonly env: Pick<Env, 'GIPHY_API_KEY' | 'KLIPY_API_KEY'>) {}

  /**
   * The GIF providers' client keys this server has, for the mobile apps: they search and
   * look up GIFs from the member's own device, as browsers do, and get their keys here
   * where browsers get them with the page. The same for everyone, signed in or not, since
   * a post's GIF shows to anyone; which searches are offered is `me.features`' call.
   */
  @Get('settings')
  settings() {
    return { keys: gifKeysFrom(this.env) }
  }
}
