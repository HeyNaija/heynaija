// The page's HTML, as strings. The Worker sends the whole page with the numbers of the
// moment (so it reads without JavaScript); the browser's script redraws each part from
// the same functions when new data comes, and during a replay. Every value from the data
// goes through esc(): reports and GitHub's titles are other people's text.

import type { OwnerData, PublicData } from '../views'
import { BOX_W, PART_ORDER, REQUEST_EDGES, STAGE_H, STAGE_W, USE_EDGES, edgePath, type Edge, type EdgeKind, type PartId } from './layout'
import { APPS, STEPS, seconds, since, stepIndex, wat, type AppName, type AppView, type Box, type Signups, type State } from './model'
import { PARTS } from './parts'

const REPO = 'https://github.com/HeyNaija/heynaija'

export function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

// --- Icons --------------------------------------------------------------------------

export const STATE_WORDS: Record<State, string> = {
  ok: 'Healthy',
  warn: 'Needs a look',
  bad: 'Not working',
  prog: 'Starting',
  idle: 'Off',
  stopping: 'Stopping',
  unknown: 'Not known yet',
}

const SHAPES: Record<State, string> = {
  ok: '<path class="fill" d="M8 14s-5.6-3.4-5.6-7.3C2.4 4.5 3.9 3 5.8 3c1 0 1.8.5 2.2 1.2C8.4 3.5 9.2 3 10.2 3c1.9 0 3.4 1.5 3.4 3.7C13.6 10.6 8 14 8 14z"/>',
  warn: '<path class="fill" d="M8 1.6 15 14H1z"/><path class="cut" d="M8 6v3.6M8 11.6v.2"/>',
  bad: '<circle class="fill" cx="8" cy="8" r="7"/><path class="cut" d="M5.5 5.5l5 5M10.5 5.5l-5 5"/>',
  prog: '<g class="spin"><path class="line" d="M13 8a5 5 0 1 1-1.6-3.7"/><path class="line" d="M11.8 1.6v3h-3"/></g>',
  idle: '<circle class="line" cx="8" cy="8" r="6"/><path class="line" d="M6 6v4M10 6v4"/>',
  stopping: '<circle class="fill" cx="8" cy="8" r="7"/><rect class="cut-fill" x="5.5" y="5.5" width="5" height="5" rx="1"/>',
  unknown: '<circle class="line" cx="8" cy="8" r="6"/><path class="line" d="M6.2 6.3a1.9 1.9 0 1 1 2.6 1.8c-.5.2-.8.6-.8 1.1v.4M8 11.6v.2"/>',
}

/** A state's icon. With `label`, screen readers read it; without, it is decoration. */
export function icon(state: State, label = true): string {
  const a11y = label ? `role="img" aria-label="${esc(STATE_WORDS[state])}"` : 'aria-hidden="true"'
  return `<svg class="icon s-${state}" viewBox="0 0 16 16" ${a11y}>${SHAPES[state]}</svg>`
}

const RELEASE_ICON = {
  current: '<svg class="icon s-ok" viewBox="0 0 16 16" role="img" aria-label="Runs the latest release"><circle class="fill" cx="8" cy="8" r="7"/><path class="cut" d="M4.8 8.2l2.1 2.1 4.3-4.4"/></svg>',
  behind: '<svg class="icon s-warn" viewBox="0 0 16 16" role="img" aria-label="Runs an older release"><circle class="fill" cx="8" cy="8" r="7"/><path class="cut" d="M8 11.5v-7M5 7l3-3 3 3"/></svg>',
}

// --- Small pieces ---------------------------------------------------------------------

function commitLink(sha: string | null | undefined): string {
  if (!sha) return '—'
  return `<a class="mono" href="${REPO}/commit/${esc(sha)}">${esc(sha.slice(0, 7))}</a>`
}

function pullLink(n: number | null | undefined): string {
  return n ? `<a href="${REPO}/pull/${n}">#${n}</a>` : ''
}

function runLink(run: { number: number; url: string | null }): string {
  return run.url ? `<a href="${esc(run.url)}">run ${run.number}</a>` : `run ${run.number}`
}

function chip(c: Box['chips'][number]): string {
  return `<span class="chip${c.on ? ' on' : ''}${c.warn ? ' warn' : ''}">${esc(c.text)}</span>`
}

// --- The sidebar ----------------------------------------------------------------------

export function renderApps(data: PublicData | OwnerData, views: Record<AppName, AppView>, app: AppName): string {
  return APPS.map((a) => {
    const v = views[a.name]
    return `<a class="app-btn" href="?app=${a.name}" data-app="${a.name}"${a.name === app ? ' aria-current="page"' : ''}>
      <span>${esc(a.name)}<small>${esc(a.host)}</small></span>${icon(v.health)}</a>`
  }).join('')
}

export function renderCounts(v: AppView): string {
  const states: State[] = ['ok', 'warn', 'bad', 'prog', 'idle', 'unknown']
  const all = PART_ORDER.map((id) => v.boxes[id].state)
  return states
    .map((s) => [s, all.filter((x) => x === s || (s === 'idle' && x === 'stopping')).length] as const)
    .filter(([s, n]) => n > 0 || s === 'ok')
    .map(([s, n]) => `<li>${icon(s, false)}<span>${esc(STATE_WORDS[s])}</span><b>${n}</b></li>`)
    .join('')
}

// --- The status header ----------------------------------------------------------------

function heardLine(v: AppView): string {
  const h = v.heard
  if (!h || h.state === 'never') return 'Not heard from the server yet'
  const ago = since(h.at, v.at)
  if (h.state === 'silent') return `<b>Silent:</b> nothing from the server since ${esc(ago)}`
  if (h.state === 'late') return `<b>Late:</b> heard from the server ${esc(ago)}`
  return `Heard from the server ${esc(ago)}`
}

function outsideLine(v: AppView): string {
  if (v.siteAnswered === null) return ''
  return v.siteAnswered ? ` · ${esc(v.host)} answers from outside` : ` · <b>${esc(v.host)} does not answer from outside</b>`
}

function troubleLines(v: AppView): string {
  const lines: string[] = []
  if (v.trouble.bad.length) lines.push(`<p><b>Not working:</b> ${esc(v.trouble.bad.join(', '))}</p>`)
  if (v.trouble.warn.length) lines.push(`<p><b>Needs a look:</b> ${esc(v.trouble.warn.join(', '))}</p>`)
  return lines.join('')
}

const count = (n: number) => n.toLocaleString('en-GB')

function signupLines(s: Signups | null, now: number): string {
  if (!s) return '<div class="big"><span>Not known yet</span></div><p>The last report had no count.</p>'
  return `<div class="big"><span>${count(s.today)} today</span></div>
    <p><b>${count(s.last7Days)}</b> in the last 7 days</p>
    <p><b>${count(s.total)}</b> member${s.total === 1 ? '' : 's'} in all</p>
    <p>${s.lastAt === null ? 'Nobody has joined yet' : `Last sign-up ${esc(since(s.lastAt, now))}`}</p>`
}

const HEALTH_WORDS: Record<State, string> = { ...STATE_WORDS, bad: 'Something is down', warn: 'Needs a look', ok: 'Healthy' }

export function renderStatus(v: AppView): string {
  const panels: string[] = []
  panels.push(`<div><h2>Health</h2><div class="big">${icon(v.health)}<span>${esc(HEALTH_WORDS[v.health])}</span></div>
    <p>${heardLine(v)}${outsideLine(v)}</p>${troubleLines(v)}</div>`)

  const r = v.release
  let release: string
  if (!r) {
    release = `<div class="big">${icon('unknown')}<span>Not known yet</span></div><p>The server has not said which release it runs.</p>`
  } else {
    const upToDate = r.upToDate === true
    const head = upToDate
      ? `${RELEASE_ICON.current}<span>Up to date</span>`
      : r.upToDate === false
        ? `${RELEASE_ICON.behind}<span>Behind</span>`
        : `${icon('unknown')}<span>Release</span>`
    const line = upToDate
      ? `Runs the head of <b>${esc(v.branch)}</b>, ${commitLink(r.commit)}`
      : `Runs ${commitLink(r.commit)}${r.branchHead ? `; <b>${esc(v.branch)}</b> is at ${commitLink(r.branchHead)}` : ''}`
    const by = r.run
      ? `Deployed by ${runLink(r.run)}${r.run.pull ? `, ${pullLink(r.run.pull)}` : ''}${r.run.title ? `: ${esc(r.run.title)}` : ''}`
      : r.by === 'hand'
        ? 'Deployed by hand on the server, not by a recent run'
        : ''
    release = `<div class="big">${head}</div><p>${line}</p>${by ? `<p>${by}</p>` : ''}`
  }
  const b = v.building
  if (b) {
    release += `<p class="building">${icon('prog', false)}<span>Building ${b.url ? `<a href="${esc(b.url)}">run ${b.run}</a>` : `run ${b.run}`}${b.pull ? ` (${pullLink(b.pull)})` : ''}${b.job ? `: ${esc(b.job)}` : ''}${b.waiting ? `, ${b.waiting} more waiting` : ''}</span></p>`
  }
  panels.push(`<div><h2>Current release</h2>${release}</div>`)

  const d = v.deploy
  if (!d) {
    panels.push(`<div><h2>Last deploy</h2><div class="big">${icon('unknown')}<span>None yet</span></div><p>The page keeps the deploys since it started.</p></div>`)
  } else if (d.running) {
    panels.push(`<div><h2>Deploy</h2><div class="big">${icon('prog')}<span>Deploying now</span></div>
      <p>Step ${Math.max(1, d.stepIndex + 1)} of ${STEPS.length} · started ${esc(since(d.startedAt, v.at))}</p></div>`)
  } else {
    const ok = d.ok !== false
    panels.push(`<div><h2>Last deploy</h2><div class="big">${icon(ok ? 'ok' : 'bad')}<span>${ok ? 'Deploy OK' : 'Deploy stopped'}</span></div>
      <p>${esc(wat(d.startedAt))} WAT · took <b>${esc(seconds(d.tookMs))}</b></p>
      <p>Requests: ${d.answered ?? '—'} answered, <b>${d.failed ?? '—'} failed</b></p>
      ${d.standinMs !== null ? `<p>The stand-in answered for ${esc(seconds(d.standinMs))}</p>` : ''}</div>`)
  }
  if (v.owner) {
    panels.push(`<div><h2>Sign-ups · owner only</h2>${signupLines(v.owner.signups, v.at)}</div>`)
    panels.push(`<div><h2>Server · owner only</h2><p>${esc(v.owner.server ?? 'No report yet')}</p></div>`)
  }
  return panels.join('')
}

// --- The deploy, step by step ---------------------------------------------------------

export function renderDeploy(v: AppView): string {
  const d = v.deploy
  const replay = v.replay
  let at = -1
  let failedAt = -1
  if (replay) at = replay.done ? STEPS.length : stepIndex(replay.step)
  else if (d?.running) at = d.stepIndex
  else if (d) {
    at = STEPS.length
    if (d.ok === false) {
      const lastGood = [...d.steps].reverse().find((s) => s.step !== 'failed')
      failedAt = stepIndex(lastGood?.step)
      at = failedAt
    }
  }
  const items = STEPS.map((s, i) => {
    const cls = i === failedAt ? 'failed' : i < at ? 'done' : i === at ? 'now' : ''
    const word = i === failedAt ? 'stopped here' : i < at ? 'done' : i === at ? 'now' : 'to come'
    return `<li class="${cls}"><span class="sr">Step ${i + 1}, ${word}: </span>${esc(s.text)}</li>`
  }).join('')

  let sub = 'No deploy kept yet'
  if (replay) sub = replay.done ? `Replayed: the deploy of ${wat(d?.startedAt)} WAT` : `Replaying the deploy of ${wat(d?.startedAt)} WAT, at its own pace`
  else if (d?.running) sub = `Deploying now, step ${Math.max(1, d.stepIndex + 1)} of ${STEPS.length}`
  else if (d) sub = `Last deploy: ${wat(d.startedAt)} WAT`

  const answered = replay ? replay.answered : (d?.answered ?? null)
  const failed = replay && !replay.done ? 0 : (d?.failed ?? null)
  const serving = v.phase.serving === 'standin' ? 'the stand-in' : 'main'
  return `<div class="deploy-head"><h2 id="deploy-h">How a deploy works: no gap, two copies</h2>
      <span class="muted" id="deploy-sub" aria-live="polite">${esc(sub)}</span></div>
    <ol class="steps">${items}</ol>
    <div class="deploy-foot"><span>Requests during the deploy: <b id="answered">${answered ?? '—'}</b> answered</span><span>${failed === 0 ? icon('ok', false) : ''} <b>${failed ?? '—'}</b> failed</span><span>Copy answering now: <b>${serving}</b></span></div>`
}

// --- The tree -------------------------------------------------------------------------

function edgeKind(v: AppView, edge: Edge): EdgeKind {
  const serving = v.phase.serving
  const standinOn = v.boxes.standin.state !== 'idle'
  if (edge.from === 'cf' || edge.from === 'nginx') return 'traffic'
  if (edge.from === 'proxy') {
    if (edge.to === serving) return 'traffic'
    return edge.to === 'standin' && !standinOn ? 'idle' : 'uses'
  }
  if (edge.from === 'standin' && !standinOn) return 'idle'
  if (v.boxes[edge.to].state === 'idle') return 'idle'
  return 'uses'
}

function boxHTML(v: AppView, id: PartId, open: PartId | null): string {
  const part = PARTS[id]
  const b = v.boxes[id]
  const idle = b.state === 'idle'
  const live = v.phase.serving === id
  const chips = [...b.chips, ...(b.owner ? [{ text: b.owner }] : [])]
  const procs =
    id === 'main' || id === 'standin'
      ? `<span class="procs"><span class="proc">${icon(b.state, false)}web app<span class="r">${idle ? 'off' : 'on'}</span></span><span class="proc">${icon(b.state, false)}API<span class="r">${idle ? 'off' : 'on'}</span></span></span>`
      : ''
  return `<a class="node${idle ? ' idle' : ''}${live ? ' live' : ''}" href="#part-${id}" data-part="${id}"${open === id ? ' aria-expanded="true"' : ''}>
    <span class="n-in"><span class="ic${part.storage ? ' storage' : ''}" aria-hidden="true">${esc(part.code)}</span>
    <span class="n-text"><span class="n-top"><span class="n-name">${esc(part.name)}</span><span class="n-badges">${icon(b.state)}</span></span>${b.line ? `<span class="n-sub">${esc(b.line)}</span>` : ''}</span></span>
    ${procs}${chips.length ? `<span class="chips">${chips.map(chip).join('')}</span>` : ''}</a>`
}

export function renderTree(v: AppView, open: PartId | null = null): string {
  const edges = [...USE_EDGES, ...REQUEST_EDGES].map((e) => `<path class="edge ${edgeKind(v, e)}" d="${edgePath(e)}"/>`).join('')
  return `<svg class="edges" width="${STAGE_W}" height="${STAGE_H}" viewBox="0 0 ${STAGE_W} ${STAGE_H}" aria-hidden="true">${edges}</svg>${PART_ORDER.map((id) => boxHTML(v, id, open)).join('')}`
}

// --- Each part in words (the tree's text twin, and the details panel) --------------------

export function partDetails(v: AppView, id: PartId): string {
  const part = PARTS[id]
  const b = v.boxes[id]
  const rows: [string, string][] = [['Health', STATE_WORDS[b.state]], ...b.now, ...part.facts, ...(b.owner ? ([['Owner only', b.owner]] as [string, string][]) : [])]
  return `<p>${esc(part.about)}</p><dl>${rows.map(([k, val]) => `<dt>${esc(k)}</dt><dd>${esc(val)}</dd>`).join('')}</dl>`
}

export function renderParts(v: AppView): string {
  return PART_ORDER.map(
    (id) => `<article class="part" id="part-${id}" tabindex="-1"><h3>${icon(v.boxes[id].state)}<span>${esc(PARTS[id].name)}</span><small>${esc(PARTS[id].kind)}</small></h3>${partDetails(v, id)}</article>`,
  ).join('')
}

// --- Below the tree ---------------------------------------------------------------------

export function renderComing(v: AppView): string {
  const c = v.coming
  if (!c) return '<p class="muted">GitHub has not answered yet.</p>'
  const rows = c.pulls.length
    ? `<table><thead><tr><th scope="col">Change</th><th scope="col">On staging since</th></tr></thead><tbody>${c.pulls
        .map((p) => `<tr><td>${pullLink(p.number)} ${esc(p.title ?? '')}</td><td>${p.mergedAt ? esc(wat(Date.parse(p.mergedAt))) : '—'}</td></tr>`)
        .join('')}</tbody></table>`
    : '<p>Nothing is waiting: heynaija.ng runs everything staging has.</p>'
  const notes: string[] = []
  if (c.aheadBy) notes.push(`Staging is ${c.aheadBy} commit${c.aheadBy === 1 ? '' : 's'} ahead of main. Changes reach heynaija.ng when staging is merged into main.`)
  if (c.openPull) notes.push(`Waiting to go live: ${c.openPull.url ? `<a href="${esc(c.openPull.url)}">pull request #${c.openPull.number}</a>` : `pull request #${c.openPull.number}`}${c.openPull.title ? `, ${esc(c.openPull.title)}` : ''}.`)
  if (c.mainOnly.length) notes.push(`main has ${c.mainOnly.length} change${c.mainOnly.length === 1 ? '' : 's'} that staging lacks: ${c.mainOnly.map((m) => esc(m.title ?? m.sha.slice(0, 7))).join('; ')}.`)
  return rows + notes.map((n) => `<p class="note">${n}</p>`).join('')
}

export function renderHistory(v: AppView): string {
  if (!v.deploys.length) return '<p class="muted">No deploy kept yet. The page keeps each server\'s last 20.</p>'
  return `<div class="wide"><table><thead><tr><th scope="col">When (WAT)</th><th scope="col">Release</th><th scope="col" class="n">Took</th><th scope="col" class="n">Stand-in</th><th scope="col" class="n">Failed</th></tr></thead><tbody>${v.deploys
    .slice(0, 5)
    .map(
      (d) =>
        `<tr><td>${esc(wat(d.startedAt))}${d.running ? ' <span class="tag">now</span>' : d.ok === false ? ' <span class="tag bad">stopped</span>' : ''}</td><td>${commitLink(d.release)}${d.pull ? ` · ${pullLink(d.pull)}` : ''}</td><td class="n">${esc(seconds(d.tookMs))}</td><td class="n">${esc(seconds(d.standinMs))}</td><td class="n">${d.failed ?? '—'} of ${d.answered ?? '—'}</td></tr>`,
    )
    .join('')}</tbody></table></div>`
}

export function renderOwner(v: AppView): string {
  const o = v.owner
  if (!o) return ''
  const warnings = [o.github, o.refused, ...o.problems.map((p) => `Open problem: ${p}`)].filter((x): x is string => !!x)
  return `${warnings.map((w) => `<p class="alert">${icon('warn', false)}<span>${esc(w)}</span></p>`).join('')}
    <ul class="checks">${o.checks.map((c) => `<li>${icon(c.level)}<span>${esc(c.text)}</span></li>`).join('') || '<li>No checks in the last report.</li>'}</ul>`
}

// --- The whole page -------------------------------------------------------------------

export interface PageInput {
  data: PublicData | OwnerData
  views: Record<AppName, AppView>
  app: AppName
}

/** Every part of the page that changes, by the id of its element. */
export function regions(input: PageInput): Record<string, string> {
  const v = input.views[input.app]
  return {
    apps: renderApps(input.data, input.views, input.app),
    counts: renderCounts(v),
    crumb: esc(input.app),
    updated: `Updated ${esc(since(v.at, Date.now()))}${v.githubCheckedAt ? `, GitHub ${esc(since(v.githubCheckedAt, Date.now()))}` : ''}`,
    status: renderStatus(v),
    deploy: renderDeploy(v),
    tree: renderTree(v),
    coming: renderComing(v),
    history: renderHistory(v),
    owner: renderOwner(v),
    parts: renderParts(v),
  }
}

/** JSON inside a script element: no "<", so nothing in it can end the element. */
function scriptJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c')
}

/**
 * The web app's wordmark (apps/web/app/ui/logo.tsx), copied into public/brand by
 * build.mjs: dark-green lettering, and pale lettering for the dark theme. The theme
 * (style.css) shows one and hides the other, so it works with no script. Both load
 * lazily, so a browser fetches only the one it shows. Their size is set here so
 * nothing moves when one loads.
 */
const WORDMARK =
  '<img class="wordmark only-light" src="/brand/heynaija-wordmark.webp" alt="HeyNaija" width="132" height="44" loading="lazy">' +
  '<img class="wordmark only-dark" src="/brand/heynaija-wordmark-dark.webp" alt="HeyNaija" width="132" height="44" loading="lazy">'

/** Lucide's Moon and Sun, as the web app's theme switch uses (apps/web/app/ui/theme-switch.tsx). */
const LUCIDE = 'viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"'
const MOON = `<svg class="only-light" ${LUCIDE}><path d="M20.985 12.486a9 9 0 1 1-9.473-9.472c.405-.022.617.46.402.803a6 6 0 0 0 8.268 8.268c.344-.215.825-.004.803.401"/></svg>`
const SUN = `<svg class="only-dark" ${LUCIDE}><circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/></svg>`
/**
 * One button that switches to the other theme: a moon in the light theme, a sun in
 * the dark. client.ts shows it and names it; without the script it stays hidden.
 */
const THEME_BUTTON = `<button class="theme-btn" type="button" id="theme" aria-label="Switch theme" title="Switch theme" hidden>${MOON}${SUN}</button>`

export function renderDocument(input: PageInput): string {
  const owner = input.data.view === 'owner'
  const r = regions(input)
  const v = input.views[input.app]
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>How HeyNaija runs${owner ? ' (owner)' : ''}</title>
<meta name="description" content="What runs HeyNaija, whether each part is healthy, and each deploy, live.">
${owner ? '<meta name="robots" content="noindex, nofollow">\n' : ''}<link rel="preload" href="/fonts/plus-jakarta-sans-latin.woff2" as="font" type="font/woff2" crossorigin>
<script src="/theme.js"></script>
<link rel="stylesheet" href="/app.css">
<link rel="icon" href="/brand/heynaija-mark.svg" type="image/svg+xml">
<script src="/app.js" defer></script>
</head>
<body class="${owner ? 'owner' : 'public'}">
<a class="skip" href="#main">Skip to the page</a>
<div class="shell">
  <aside class="side" aria-label="Applications">
    <div class="brand">${WORDMARK}<span>How HeyNaija runs</span></div>
    <nav aria-label="Applications"><h2 class="side-h">Applications</h2><div class="apps" id="apps">${r.apps}</div></nav>
    <div class="filters"><h2 class="side-h">Parts of <span id="crumb-side">${r.crumb}</span></h2><ul class="counts" id="counts">${r.counts}</ul></div>
    <p class="side-note">${owner ? 'The owner view, behind Cloudflare Access: it adds the servers\' numbers.' : 'Health, releases and deploys, for everyone. The servers\' own numbers stay private.'}</p>
  </aside>
  <main id="main">
    <div class="topbar">
      <h1 class="crumbs">How HeyNaija runs / <b id="crumb">${r.crumb}</b></h1>
      <span class="updates"><span class="muted" id="updated">${r.updated}</span><button class="link-btn" type="button" id="pause" aria-pressed="false" hidden>Pause updates</button>${THEME_BUTTON}</span>
    </div>
    <div class="actions">
      <button class="pill primary" type="button" id="replay" hidden${v.deploy && !v.deploy.running ? '' : ' disabled'}><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 2.5v11l9-5.5z"/></svg><span>Replay last deploy</span></button>
      <a class="pill" href="#history-h">Deploy history</a>
      <a class="pill" href="#coming-h">Coming next</a>
      <a class="pill" href="#parts-h">What each part does</a>
      <a class="pill" href="${REPO}/actions">Builds in GitHub</a>
    </div>
    <section class="status" id="status" aria-label="Status of ${esc(input.app)}">${r.status}</section>
    <section class="deploy" id="deploy" aria-labelledby="deploy-h">${r.deploy}</section>
    <section class="canvas-card" aria-labelledby="tree-h">
      <div class="canvas-tools">
        <h2 id="tree-h" class="sr">The parts, as a tree</h2>
        <div class="zoom" role="group" aria-label="Zoom" id="zoom" hidden>
          <button type="button" id="z-out" aria-label="Zoom out">−</button>
          <button type="button" id="z-in" aria-label="Zoom in">+</button>
          <button type="button" id="z-fit">Fit</button>
          <output id="z-val">100%</output>
        </div>
        <div class="legend"><span><i class="l-traffic"></i>requests</span><span><i class="l-uses"></i>uses</span><span>Choose a box to see what it does</span></div>
      </div>
      <div class="scroller" id="scroller"><div class="stage" id="stage"><div class="tree" id="tree">${r.tree}</div></div></div>
    </section>
    <div class="below">
      <section class="card" aria-labelledby="coming-h"><h2 id="coming-h">Coming next <small>on staging, not yet on heynaija.ng</small></h2><div id="coming">${r.coming}</div></section>
      <section class="card" aria-labelledby="history-h"><h2 id="history-h">Recent deploys <small>${esc(input.app)}</small></h2><div id="history">${r.history}</div></section>
    </div>
    ${owner ? `<section class="card wide-card" aria-labelledby="owner-h"><h2 id="owner-h">Numbers to watch <small>owner only · from health-check.sh</small></h2><div id="owner">${r.owner}</div></section>` : ''}
    <section class="card wide-card" aria-labelledby="parts-h"><h2 id="parts-h">What each part does</h2><div class="parts" id="parts">${r.parts}</div></section>
    <footer>
      <p><strong>This page only shows.</strong> Deploys and rollbacks are done in GitHub. HeyNaija's code is open: <a href="${REPO}">github.com/HeyNaija/heynaija</a>.</p>
      <p>Each server reports every 10 seconds. This page runs on Cloudflare, not on HeyNaija's servers, so it still works when they are down.</p>
      <p><a href="https://heynaija.ng">Back to HeyNaija</a></p>
    </footer>
  </main>
</div>
<aside class="drawer" id="drawer" aria-labelledby="d-name" hidden>
  <header><span class="ic" id="d-ic" aria-hidden="true"></span><div><h2 id="d-name"></h2><span class="kind" id="d-kind"></span></div><button class="close" type="button" id="d-close">Close</button></header>
  <div class="body" id="d-body"></div>
</aside>
<script type="application/json" id="status-data">${scriptJson({ data: input.data, app: input.app })}</script>
</body>
</html>
`
}

export { BOX_W }
