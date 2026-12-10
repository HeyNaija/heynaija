import 'server-only'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import sharp from 'sharp'
import { siteOrigin } from '@/lib/previews'

// What the preview pictures are drawn from: the site's font and wordmark, and
// members' pictures made ready for drawing. The API is asked as a visitor
// (lib/visitor-api.ts).

// The files are read from the server's folder: apps/web, where `next dev`, `next
// start` and the standalone server (Dockerfile) all run. Each path names its folder
// in full, so the build's file tracing copies that folder and not the whole project.

type Font = { name: string; data: ArrayBuffer; weight: 400 | 700; style: 'normal' }
let fontsLoaded: Promise<Font[]> | undefined

/**
 * Plus Jakarta Sans, the site's font, as the static files the picture drawer reads
 * (it cannot read the page's WOFF2). Every Latin letter Nigerian languages need,
 * and ₦. Kept out of `public/`: outputFileTracingIncludes in next.config.ts puts
 * them in the standalone build.
 */
export function fonts(): Promise<Font[]> {
  fontsLoaded ??= Promise.all(
    ([400, 700] as const).map(async (weight) => {
      const file = await readFile(join(process.cwd(), 'app', 'fonts', `plus-jakarta-sans-${weight}.ttf`))
      return { name: 'Plus Jakarta Sans', data: file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as ArrayBuffer, weight, style: 'normal' as const }
    }),
  ).catch((err) => {
    fontsLoaded = undefined
    throw err
  })
  return fontsLoaded
}

let wordmarkLoaded: Promise<string> | undefined

/** The bubbly wordmark, the one bold element (PLAN.md §6), as a PNG the drawer can read. */
export function wordmark(): Promise<string> {
  wordmarkLoaded ??= readFile(join(process.cwd(), 'public', 'brand', 'heynaija-wordmark.webp'))
    .then((file) => sharp(file).resize({ height: 150 }).png().toBuffer())
    .then((png) => `data:image/png;base64,${png.toString('base64')}`)
    .catch((err) => {
      wordmarkLoaded = undefined
      throw err
    })
  return wordmarkLoaded
}

/** The most of a picture read for a preview. Post pictures are at most 1600 px WebP, far below it. */
const MAX_BYTES = 15 * 1024 * 1024

/**
 * One of our own pictures: a member's photo, a post's picture or video frame, or a
 * link card's copy. Their addresses come from the API, on the site (`/media/...`) or
 * the media domain. Null when it cannot be read in time: the picture is drawn
 * without it.
 */
export async function ownPicture(src: string): Promise<Buffer | null> {
  try {
    const url = new URL(src, siteOrigin)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
    const res = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(5000) })
    if (!res.ok) {
      await res.body?.cancel()
      return null
    }
    const bytes = Buffer.from(await res.arrayBuffer())
    return bytes.length > MAX_BYTES ? null : bytes
  } catch {
    return null
  }
}

const dataUrl = (jpeg: Buffer) => `data:image/jpeg;base64,${jpeg.toString('base64')}`

/** Fills the box, cut to the part that draws the eye (a face, a subject). */
export async function cover(picture: Buffer, width: number, height: number): Promise<string> {
  const jpeg = await sharp(picture, { animated: false })
    .rotate()
    .resize(width, height, { fit: 'cover', position: sharp.strategy.attention })
    .jpeg({ quality: 88 })
    .toBuffer()
  return dataUrl(jpeg)
}

/** How much a small picture may be enlarged: more and it turns to blocks. */
const MAX_ENLARGE = 3

/** The whole picture inside the box, never cut: for one picture or a video's frame. A small one stays small. */
export async function contain(picture: Buffer, width: number, height: number): Promise<{ src: string; width: number; height: number }> {
  const meta = await sharp(picture, { animated: false }).rotate().metadata()
  const w = meta.autoOrient?.width ?? meta.width ?? width
  const h = meta.autoOrient?.height ?? meta.height ?? height
  const scale = Math.min(width / w, height / h, MAX_ENLARGE)
  const { data, info } = await sharp(picture, { animated: false })
    .rotate()
    .resize(Math.max(1, Math.round(w * scale)), Math.max(1, Math.round(h * scale)), { fit: 'inside' })
    .jpeg({ quality: 88 })
    .toBuffer({ resolveWithObject: true })
  return { src: dataUrl(data), width: info.width, height: info.height }
}

/**
 * The same picture blurred and darkened behind it, where it does not fill the box:
 * the picture's own colours, not a new one (PLAN.md §6).
 */
export async function backdrop(picture: Buffer, width: number, height: number): Promise<string> {
  const jpeg = await sharp(picture, { animated: false })
    .rotate()
    .resize(Math.round(width / 4), Math.round(height / 4), { fit: 'cover' })
    .blur(8)
    .modulate({ brightness: 0.55 })
    .resize(width, height)
    .jpeg({ quality: 70 })
    .toBuffer()
  return dataUrl(jpeg)
}
