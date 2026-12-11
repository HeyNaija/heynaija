import 'server-only'
import type { ReactElement } from 'react'
import { ImageResponse } from 'next/og'
import sharp from 'sharp'
import { PREVIEW_SIZE } from '@/lib/previews'
import { fonts } from './assets'

/**
 * WhatsApp drops a preview picture over about 300 KB (its own limit is 600 KB), and
 * every platform takes a JPEG. A photo rarely needs more than one step down.
 */
const MAX_BYTES = 280_000

/** How long Cloudflare and the platforms may keep a picture, in seconds. */
export type KeepFor = number

/**
 * Draws a preview picture: 1200×630, as a JPEG under 280 KB. `keep` is how long
 * it may be kept: a minute for a post, profile or community, so one that is
 * deleted, hidden or marked sensitive stops showing within a minute.
 */
export async function previewJpeg(node: ReactElement, keep: KeepFor): Promise<Response> {
  const png = Buffer.from(await new ImageResponse(node, { ...PREVIEW_SIZE, fonts: await fonts() }).arrayBuffer())
  let quality = 84
  let jpeg = await sharp(png).jpeg({ quality, mozjpeg: true }).toBuffer()
  while (jpeg.length > MAX_BYTES && quality > 48) {
    quality -= 12
    jpeg = await sharp(png).jpeg({ quality, mozjpeg: true }).toBuffer()
  }
  return new Response(new Uint8Array(jpeg), {
    headers: {
      'Content-Type': 'image/jpeg',
      'Content-Length': String(jpeg.length),
      'Cache-Control': `public, max-age=${keep}`,
      'X-Content-Type-Options': 'nosniff',
    },
  })
}

/** Nothing to draw: the thing is gone, hidden from visitors, or not a thing at all. Never kept. */
export const noPicture = () =>
  new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store', 'Content-Type': 'text/plain; charset=utf-8' } })

/** `<id>.jpg` from the address, or null: every picture's address ends in .jpg. */
export function fileStem(file: string): string | null {
  const match = /^(.+)\.jpg$/.exec(file)
  return match ? decodeURIComponent(match[1]!) : null
}
