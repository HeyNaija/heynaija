// The page's script (built into public/app.js by build.mjs). The page works without it,
// with the numbers of when it was loaded. With it:
// - the data is asked for again every 10 seconds while the tab is on screen, every 2
//   seconds while a server is deploying;
// - production and staging switch without a reload;
// - a box opens its details panel;
// - the tree zooms, and fits the screen;
// - Replay last deploy plays the last deploy's steps at their recorded pace.

import type { OwnerData, PublicData } from '../views'
import { STAGE_W, type PartId } from './layout'
import { APPS, appFrom, appView, atStep, deploying, type AppName, type AppView } from './model'
import { PARTS } from './parts'
import { partDetails, regions, renderTree } from './render'

const $ = (id: string): HTMLElement => document.getElementById(id) as HTMLElement

const initial = JSON.parse($('status-data').textContent ?? '{}') as { data: PublicData | OwnerData; app: string }
let data = initial.data
let app: AppName = appFrom(new URLSearchParams(location.search).get('app') ?? initial.app)
let views = viewsOf(data)
let open: PartId | null = null
let zoom = 1
let zoomedByHand = false
let problem: string | null = null

interface Replay {
  started: number
  step: string | null
  answered: number | null
  done: boolean
  timers: number[]
}
let replay: Replay | null = null

function viewsOf(d: PublicData | OwnerData): Record<AppName, AppView> {
  return { production: appView(d, 'production'), staging: appView(d, 'staging') }
}

function shown(): AppView {
  const v = views[app]
  return replay ? atStep(v, replay.step, replay.answered, replay.done) : v
}

// --- Drawing ----------------------------------------------------------------------------

/**
 * The HTML last put in each region. The browser writes innerHTML back in its own way
 * (`<path/>` as `<path></path>`), so comparing with it would redraw every region on
 * every refresh, and lose the focus and the screen reader's place.
 */
const drawn = new Map<string, string>()

function put(id: string, html: string): void {
  const el = document.getElementById(id)
  if (!el || drawn.get(id) === html) return
  drawn.set(id, html)
  el.innerHTML = html
}

function draw(): void {
  const v = shown()
  const r = regions({ data, views: { ...views, [app]: v }, app })
  r.tree = renderTree(v, open)
  if (problem) r.updated = problem
  const focused = (document.activeElement as HTMLElement | null)?.dataset?.part ?? null
  for (const [id, html] of Object.entries(r)) put(id, html)
  const side = document.getElementById('crumb-side')
  if (side) side.textContent = app
  if (focused) (document.querySelector(`.node[data-part="${focused}"]`) as HTMLElement | null)?.focus()
  if (open) fillDrawer(open)
  drawReplayButton()
  applyZoom()
}

// --- Asking for the data again ------------------------------------------------------------

let timer = 0
/** The reader can pause the updates (WCAG 2.2.2): the page then stays as it is. */
let paused = false

function schedule(): void {
  clearTimeout(timer)
  if (!paused) timer = window.setTimeout(refresh, deploying(data) ? 2_000 : 10_000)
}

async function refresh(): Promise<void> {
  if (document.visibilityState !== 'visible' || paused) return
  try {
    // `no-cache`: never answer from the browser's own copy. Before the Worker said so,
    // public answers could tell a browser to keep them for 4 hours (worker.ts).
    const res = await fetch('/data', { cache: 'no-cache', redirect: 'manual', headers: { accept: 'application/json' } })
    if (res.type === 'opaqueredirect' || res.status === 401 || res.status === 403) {
      problem = 'Your sign-in has ended: reload the page to sign in again.'
    } else if (!res.ok) {
      problem = `Could not refresh (${res.status}). The numbers below are from before.`
    } else {
      const next = (await res.json()) as PublicData | OwnerData
      // An older copy than the one on screen would take the page back in time.
      if (next.at >= data.at) {
        data = next
        views = viewsOf(data)
      }
      problem = null
    }
  } catch {
    problem = 'Could not refresh: no connection. The numbers below are from before.'
  }
  draw()
  schedule()
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') void refresh()
  else clearTimeout(timer)
})

const pause = $('pause') as HTMLButtonElement
pause.hidden = false
pause.addEventListener('click', () => {
  paused = !paused
  pause.setAttribute('aria-pressed', String(paused))
  pause.textContent = paused ? 'Resume updates' : 'Pause updates'
  if (paused) clearTimeout(timer)
  else void refresh()
})

/**
 * The theme button. theme.js applies a kept choice before the page is drawn; this
 * switches to the other theme and keeps it in this browser, under the web app's own
 * key. Switching back to what the device uses forgets the choice, so the page
 * follows the device again.
 */
const THEME_KEY = 'hn-theme'
const deviceDark = matchMedia('(prefers-color-scheme: dark)')
const themeButton = $('theme') as HTMLButtonElement
const shownTheme = (): 'light' | 'dark' => {
  const chosen = document.documentElement.dataset.theme
  return chosen === 'light' || chosen === 'dark' ? chosen : deviceDark.matches ? 'dark' : 'light'
}
function useTheme(chosen: 'light' | 'dark' | null) {
  if (chosen) document.documentElement.dataset.theme = chosen
  else delete document.documentElement.dataset.theme
  nameThemeButton()
}
function nameThemeButton() {
  const name = `Use the ${shownTheme() === 'dark' ? 'light' : 'dark'} theme`
  themeButton.setAttribute('aria-label', name)
  themeButton.title = name
}
themeButton.addEventListener('click', () => {
  const next = shownTheme() === 'dark' ? 'light' : 'dark'
  const chosen = next === (deviceDark.matches ? 'dark' : 'light') ? null : next
  try {
    if (chosen) localStorage.setItem(THEME_KEY, chosen)
    else localStorage.removeItem(THEME_KEY)
  } catch {
    // No storage (some private windows): the theme still changes on this page.
  }
  useTheme(chosen)
})
// Another tab of the page switched it, or the device changed its own setting.
window.addEventListener('storage', (event) => {
  if (event.key === THEME_KEY || event.key === null) useTheme(event.newValue === 'light' || event.newValue === 'dark' ? event.newValue : null)
})
deviceDark.addEventListener('change', nameThemeButton)
nameThemeButton()
themeButton.hidden = false

// "Updated 12 s ago" keeps counting between refreshes.
window.setInterval(() => {
  if (!problem) put('updated', regions({ data, views, app }).updated ?? '')
}, 5_000)

// --- Production or staging ------------------------------------------------------------------

function choose(next: AppName, push: boolean): void {
  if (next === app) return
  stopReplay()
  closeDrawer(false)
  app = next
  if (push) history.pushState({ app }, '', `?app=${app}`)
  zoomedByHand = false
  draw()
  fit()
}

$('apps').addEventListener('click', (event) => {
  const link = (event.target as HTMLElement).closest<HTMLAnchorElement>('a[data-app]')
  if (!link || event.metaKey || event.ctrlKey || event.shiftKey) return
  event.preventDefault()
  choose(appFrom(link.dataset.app), true)
})
window.addEventListener('popstate', () => choose(appFrom(new URLSearchParams(location.search).get('app')), false))

// --- The details panel ------------------------------------------------------------------------

function fillDrawer(id: PartId): void {
  const part = PARTS[id]
  $('d-ic').textContent = part.code
  $('d-ic').className = `ic${part.storage ? ' storage' : ''}`
  $('d-name').textContent = part.name
  $('d-kind').textContent = `${part.kind} · ${app}`
  put('d-body', partDetails(shown(), id))
}

function openDrawer(id: PartId): void {
  open = id
  const drawer = $('drawer')
  drawer.hidden = false
  fillDrawer(id)
  requestAnimationFrame(() => drawer.classList.add('open'))
  draw()
  $('d-close').focus()
}

function closeDrawer(focusBack = true): void {
  if (!open) return
  const was = open
  open = null
  const drawer = $('drawer')
  drawer.classList.remove('open')
  drawer.hidden = true
  draw()
  if (focusBack) (document.querySelector(`.node[data-part="${was}"]`) as HTMLElement | null)?.focus()
}

$('tree').addEventListener('click', (event) => {
  const node = (event.target as HTMLElement).closest<HTMLAnchorElement>('a.node')
  if (!node || event.metaKey || event.ctrlKey || event.shiftKey) return
  event.preventDefault()
  const id = node.dataset.part as PartId
  if (open === id) closeDrawer()
  else openDrawer(id)
})
$('d-close').addEventListener('click', () => closeDrawer())
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && open) closeDrawer()
})

// --- Zoom -----------------------------------------------------------------------------------------

function applyZoom(): void {
  const tree = $('tree')
  tree.style.transform = `scale(${zoom})`
  const stage = $('stage')
  stage.style.width = `${Math.round(STAGE_W * zoom)}px`
  stage.style.height = `${Math.round(tree.offsetHeight * zoom)}px`
  const shownZoom = `${Math.round(zoom * 100)}%`
  if ($('z-val').textContent !== shownZoom) $('z-val').textContent = shownZoom
}

function fit(): void {
  if (zoomedByHand) return
  const width = $('scroller').clientWidth - 8
  // Below 60% the boxes' words are too small to read: scroll sideways instead.
  zoom = Math.max(0.6, Math.min(1, width / STAGE_W))
  applyZoom()
}

$('zoom').hidden = false
$('z-in').addEventListener('click', () => {
  zoomedByHand = true
  zoom = Math.min(1.4, +(zoom + 0.1).toFixed(2))
  applyZoom()
})
$('z-out').addEventListener('click', () => {
  zoomedByHand = true
  zoom = Math.max(0.4, +(zoom - 0.1).toFixed(2))
  applyZoom()
})
$('z-fit').addEventListener('click', () => {
  zoomedByHand = false
  fit()
})
window.addEventListener('resize', fit)

// --- Replay of the last deploy -----------------------------------------------------------------

const replayButton = $('replay') as HTMLButtonElement
replayButton.hidden = false

function drawReplayButton(): void {
  const d = views[app].deploy
  replayButton.disabled = !d || d.running || d.steps.length === 0
  const label = replayButton.querySelector('span')
  const text = replay && !replay.done ? 'Stop the replay' : replay?.done ? 'Replay again' : 'Replay last deploy'
  if (label && label.textContent !== text) label.textContent = text
}

function stopReplay(): void {
  if (!replay) return
  replay.timers.forEach((t) => clearTimeout(t))
  replay = null
}

function startReplay(): void {
  stopReplay()
  const d = views[app].deploy
  if (!d || d.running || !d.steps.length) return
  const total = d.answered ?? 0
  const length = Math.max(1, (d.steps[d.steps.length - 1]?.at ?? d.startedAt) - d.startedAt)
  const r: Replay = { started: performance.now(), step: d.steps[0]?.step ?? null, answered: 0, done: false, timers: [] }
  replay = r
  for (const step of d.steps) {
    r.timers.push(
      window.setTimeout(() => {
        if (replay !== r) return
        r.step = step.step
        draw()
      }, step.at - d.startedAt),
    )
  }
  // The requests answered grow with the time, to the deploy's own count.
  const tick = (): void => {
    if (replay !== r || r.done) return
    const gone = performance.now() - r.started
    r.answered = Math.min(total, Math.round((total * gone) / length))
    if (gone >= length) {
      r.done = true
      r.answered = total
      draw()
      return
    }
    const answered = document.getElementById('answered')
    if (answered) answered.textContent = String(r.answered)
    r.timers.push(window.setTimeout(tick, 250))
  }
  tick()
  draw()
}

replayButton.addEventListener('click', () => {
  if (replay && !replay.done) {
    stopReplay()
    draw()
  } else startReplay()
})

// --- Start ----------------------------------------------------------------------------------------

if (!APPS.some((a) => a.name === app)) app = 'production'
// The Worker drew the page from the same data: mark it drawn, so loading the script
// redraws only what differs (the time since the update).
if (appFrom(initial.app) === app) for (const [id, html] of Object.entries(regions({ data, views, app }))) drawn.set(id, html)
draw()
fit()
schedule()
