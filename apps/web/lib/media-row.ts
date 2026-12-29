/**
 * How a post's two to four pictures are laid out, as X lays them out (measured on
 * x.com, 28 Dec 2026). Worked out from their shapes alone, on the server, so the
 * space is right before a picture loads. The apps do the same (PostCard.kt).
 *
 * Two that fit side by side fill the width, each keeping its shape. Anything else is a
 * row the reader slides: every picture as tall as the others, none wider than
 * `WIDEST` of the post, so the next one always shows at the edge.
 */
export type MediaRow = {
  /** Side by side and all in view, or a row that slides. */
  kind: 'pair' | 'slide'
  /** The row's width over its height. */
  ratio: number
  /** Each picture's own width over its height, within limits. */
  shapes: number[]
  /** The share of the post's width each picture takes. */
  shares: number[]
}

/** Between pictures, in px (globals.css has the same). */
export const MEDIA_GAP = 4
/** The most of the post's width one picture in a sliding row takes. */
const WIDEST = 0.8
/** The tallest a sliding row is, as a share of the post's width. */
const TALLEST = 0.75
/** A first picture up to this wide shows whole; a wider one is cut at the sides rather than making the row a strip. */
const WHOLE_UP_TO = 20 / 17
/** Two pictures fit side by side when together they are at most this many times wider than tall. */
const PAIR_UP_TO = 2

/** One picture's shape: only beyond 9:16 or 2:1 is it cropped, as for a picture on its own. */
export const pictureShape = (image: { width: number; height: number }) => Math.min(Math.max(image.width / image.height, 9 / 16), 2)

export function mediaRow(images: readonly { width: number; height: number }[]): MediaRow {
  const shapes = images.map(pictureShape)
  const together = shapes.reduce((sum, shape) => sum + shape, 0)
  if (shapes.length === 2 && together <= PAIR_UP_TO) {
    return { kind: 'pair', ratio: together, shapes, shares: shapes.map((shape) => shape / together) }
  }
  const height = Math.min(TALLEST, WIDEST / Math.min(shapes[0]!, WHOLE_UP_TO))
  return { kind: 'slide', ratio: 1 / height, shapes, shares: shapes.map((shape) => Math.min(shape * height, WIDEST)) }
}
