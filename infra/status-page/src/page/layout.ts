// Where each box of the tree sits, and the lines between them. Columns read left to right,
// the way a request travels (docs/adr/0042). The page's CSS places the boxes from
// treeCss(), written into public/app.css by build.mjs, so the HTML has no inline styles
// and the page can keep a strict Content-Security-Policy.

export type PartId = 'cf' | 'nginx' | 'proxy' | 'main' | 'standin' | 'kratos' | 'pg' | 'redis' | 'livekit' | 'cbk' | 'nbk' | 'vw'

export const BOX_W = 184
const BOX_H = 70
const COL = [16, 244, 472, 700, 948, 1176] as const

interface Place {
  col: number
  y: number
  h?: number
}

export const PLACES: Record<PartId, Place> = {
  cf: { col: 0, y: 190 },
  nginx: { col: 1, y: 190 },
  proxy: { col: 2, y: 190 },
  main: { col: 3, y: 60, h: 132 },
  standin: { col: 3, y: 262, h: 132 },
  kratos: { col: 4, y: 24 },
  pg: { col: 4, y: 150 },
  redis: { col: 4, y: 276 },
  livekit: { col: 4, y: 402 },
  cbk: { col: 5, y: 92 },
  nbk: { col: 5, y: 208 },
  vw: { col: 5, y: 346 },
}

/** The order of the boxes in the page, for the keyboard and screen readers. */
export const PART_ORDER: PartId[] = ['cf', 'nginx', 'proxy', 'main', 'standin', 'kratos', 'pg', 'redis', 'livekit', 'cbk', 'nbk', 'vw']

export const STAGE_W = COL[5] + BOX_W + 24
export const STAGE_H = 520

export type EdgeKind = 'traffic' | 'uses' | 'idle'

export interface Edge {
  from: PartId
  to: PartId
  /** How far right of the start the line turns down, so lines from one box do not overlap. */
  turn: number
}

/** Requests: Cloudflare → nginx → proxy → the copy that answers. */
export const REQUEST_EDGES: Edge[] = [
  { from: 'cf', to: 'nginx', turn: 18 },
  { from: 'nginx', to: 'proxy', turn: 18 },
  { from: 'proxy', to: 'main', turn: 18 },
  { from: 'proxy', to: 'standin', turn: 18 },
]

/** What each copy uses, and what the database and Redis feed. */
export const USE_EDGES: Edge[] = [
  ...(['kratos', 'pg', 'redis', 'livekit'] as const).map((to) => ({ from: 'standin' as const, to, turn: 30 })),
  ...(['kratos', 'pg', 'redis', 'livekit'] as const).map((to) => ({ from: 'main' as const, to, turn: 16 })),
  { from: 'pg', to: 'cbk', turn: 18 },
  { from: 'pg', to: 'nbk', turn: 18 },
  { from: 'redis', to: 'vw', turn: 18 },
]

function anchor(id: PartId, side: 'l' | 'r'): { x: number; y: number } {
  const p = PLACES[id]
  return { x: COL[p.col]! + (side === 'r' ? BOX_W : 0), y: p.y + (p.h ?? BOX_H) / 2 }
}

/** The SVG path of a line, as right angles. */
export function edgePath(edge: Edge): string {
  const s = anchor(edge.from, 'r')
  const t = anchor(edge.to, 'l')
  const mx = s.x + edge.turn
  return `M${s.x} ${s.y} H${mx} V${t.y} H${t.x}`
}

/** The CSS that places each box: written into public/app.css at build time. */
export function treeCss(): string {
  const rules = PART_ORDER.map((id) => {
    const p = PLACES[id]
    return `.node[data-part="${id}"]{left:${COL[p.col]}px;top:${p.y}px;min-height:${p.h ?? BOX_H}px}`
  })
  // The stage holds the tree at full size; the script makes it smaller or larger to zoom.
  return [`.tree,.stage{width:${STAGE_W}px;height:${STAGE_H}px}`, `.node{width:${BOX_W}px}`, ...rules].join('\n') + '\n'
}
