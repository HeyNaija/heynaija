// k6 load test: people who are not signed in, as when a post goes round WhatsApp
// and X. Every iteration is ONE request to the web app with no session cookie, so
// iterations per second = signed-out visits a second. The proxy container keeps
// each visitor's page for 30 seconds (docs/adr/0043), so a visit is a full render
// only when no visitor asked for that page in the last 30 seconds.
//
//   k6 run -e PROFILE=smoke k6/visitors.js                     # 2 visits/s for 30s
//   k6 run -e PROFILE=ramp -e BASE_URL=http://10.0.0.5:3100 k6/visitors.js
//
// Needs no sessions: it finds posts, people and communities the way a visitor's
// browser can. See docs/loadtest.md.
import http from 'k6/http'
import { answered, BASE_URL, pick, requestThresholds, runPlan, weighted } from './lib.js'

// Visits a second: smoke sends 2 for 30 s; the ramp climbs through 50 to 1,000.
const plan = runPlan({ ramp: '50,100,250,500,1000', smokeRate: 2 })

export const options = {
  scenarios: { visitors: plan.scenario },
  thresholds: requestThresholds(plan, ['page', 'api-read']),
  summaryTrendStats: ['avg', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
  // Bodies are read: a page that redirects while it streams says so only in its body.
  discardResponseBodies: false,
}
http.setResponseCallback(http.expectedStatuses(answered, 429))

// What WhatsApp sends when someone pastes a link: it fetches the page for its preview.
const LINK_PREVIEW_AGENT = 'WhatsApp/2.24.25.82 A'

function params(name, kind, headers = {}) {
  return {
    headers,
    tags: { name, kind, stage: kind === 'setup' ? 'setup' : plan.stage() },
    timeout: '10s',
    redirects: 0,
  }
}

/** Runs once: finds posts, people and communities a visitor can open, and warms every route. */
export function setup() {
  const postIds = []
  const authors = new Set()
  let cursor = null
  for (let page = 0; page < 5; page++) {
    const res = http.get(`${BASE_URL}/api/v1/feed?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, params('setup', 'setup'))
    if (res.status !== 200) throw new Error(`the visitors' feed answered ${res.status}: is ${BASE_URL} up and seeded?`)
    const body = res.json()
    for (const p of body.posts) {
      postIds.push(p.id)
      authors.add(p.authorHandle)
    }
    cursor = body.cursor
    if (!cursor) break
  }
  if (!postIds.length) throw new Error('the feed is empty; run seed.mjs first')
  const listed = http.get(`${BASE_URL}/api/v1/communities`, params('setup', 'setup'))
  if (listed.status !== 200) throw new Error(`communities answered ${listed.status}`)
  const body = listed.json()
  const communities = (Array.isArray(body) ? body : body.communities || []).map((c) => c.slug)

  for (const path of ['/', `/p/${postIds[0]}`, `/u/${[...authors][0]}`, ...(communities.length ? [`/c/${communities[0]}`] : [])]) {
    http.get(`${BASE_URL}${path}`, params('setup', 'setup'))
  }
  return { postIds, authors: [...authors], communities }
}

// What visitors do in a rush, by weight: most open the post someone shared.
// Signing in is a journey of its own, with a redirect on the way (k6/signins.js).
const ACTIONS = [
  [50, 'shared post', (d) => http.get(`${BASE_URL}/p/${pick(d.postIds)}`, params('GET /p/:id', 'page'))],
  [7, 'link preview', (d) => http.get(`${BASE_URL}/p/${pick(d.postIds)}`, params('GET /p/:id (link preview)', 'page', { 'user-agent': LINK_PREVIEW_AGENT }))],
  [20, 'home', () => http.get(`${BASE_URL}/`, params('GET /', 'page'))],
  [10, 'profile', (d) => http.get(`${BASE_URL}/u/${pick(d.authors)}`, params('GET /u/:handle', 'page'))],
  [5, 'community', (d) => (d.communities.length ? http.get(`${BASE_URL}/c/${pick(d.communities)}`, params('GET /c/:slug', 'page')) : http.get(`${BASE_URL}/`, params('GET /', 'page')))],
  [8, 'scroll discover', () => http.get(`${BASE_URL}/api/v1/feed/discover?limit=30`, params('GET /api/v1/feed/discover', 'api-read'))],
]
const act = weighted(ACTIONS)

export default function (data) {
  act(data)
}
