// k6 load test: signed-in members using HeyNaija through the web app, the way
// browsers do. Every iteration is ONE request to the web app (a server-rendered
// page, or a call through its /api proxy), so iterations per second = requests
// per second at the front door. A page render fans out to 3-5 API calls (and as
// many Kratos whoami calls) behind it.
//
//   k6 run -e PROFILE=smoke k6/journeys.js                     # 2 req/s for 30s
//   k6 run -e PROFILE=ramp -e BASE_URL=http://10.0.0.5:3100 k6/journeys.js
//
// Sessions come from sessions.mjs (loadtest/.sessions.json). See docs/loadtest.md.
import { SharedArray } from 'k6/data'
import http from 'k6/http'
import { answered, BASE_URL, pick, requestThresholds, runPlan, weighted } from './lib.js'

const sessions = new SharedArray('sessions', () => JSON.parse(open(__ENV.SESSIONS || '../.sessions.json')))

// Requests a second: smoke sends 2 for 30 s; the ramp climbs through 50 to 1,000 (lib.js).
const plan = runPlan({ ramp: '50,100,250,500,1000', smokeRate: 2 })

export const options = {
  scenarios: { members: plan.scenario },
  thresholds: requestThresholds(plan, ['page', 'api-read', 'api-write']),
  summaryTrendStats: ['avg', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
  // Bodies are read: a page that redirects while it streams says so only in its body.
  discardResponseBodies: false,
}
// A redirect is not what was asked for, so it fails (lib.js); our own 429s do not.
http.setResponseCallback(http.expectedStatuses(answered, 429))

function params(session, name, kind, extra = {}) {
  return {
    headers: { cookie: `hn_session=${session.cookie}`, ...(extra.headers || {}) },
    // setup() runs outside any scenario, so it has no stage.
    tags: { name, kind, stage: kind === 'setup' ? 'setup' : plan.stage() },
    timeout: '10s',
    redirects: 0,
  }
}

// Browsers send Origin on every write; the API's CSRF check compares it.
// ORIGIN must match the API's WEB_PUBLIC_URL; set it when k6 reaches the web app
// by another address (a port or IP) than the one the stack is configured for.
const origin = { origin: (__ENV.ORIGIN || BASE_URL).replace(/\/$/, '') }
const jsonWrite = { ...origin, 'content-type': 'application/json' }

/** Runs once: collects posts, cursors and profiles to visit, and warms up every route. */
export function setup() {
  if (!sessions.length) throw new Error('no sessions; run `pnpm --filter @heynaija/loadtest sessions` first')
  const s = sessions[0]
  const postIds = []
  const authors = new Set()
  const cursors = []
  let cursor = null
  for (let page = 0; page < 5; page++) {
    const res = http.get(`${BASE_URL}/api/v1/feed?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, params(s, 'setup', 'setup'))
    if (res.status !== 200) throw new Error(`feed answered ${res.status}: is ${BASE_URL} up and seeded?`)
    const body = res.json()
    for (const p of body.posts) {
      postIds.push(p.id)
      authors.add(p.authorHandle)
    }
    cursor = body.cursor
    if (!cursor) break
    cursors.push(cursor)
  }
  if (!postIds.length) throw new Error('the feed is empty; run seed.mjs first')

  // First hits compile pages under `next dev` and fill caches; keep them out of the numbers.
  for (const path of ['/', '/?feed=following', '/?feed=latest', `/p/${postIds[0]}`, `/u/${s.handle}`, '/notifications']) {
    http.get(`${BASE_URL}${path}`, params(s, 'setup', 'setup'))
  }
  return { postIds, authors: [...authors], cursors }
}

// The mix of things members do, by weight. Reads dominate, as on any social site.
const ACTIONS = [
  [22, 'home', (s) => http.get(`${BASE_URL}/`, params(s, 'GET /', 'page'))],
  [5, 'home following', (s) => http.get(`${BASE_URL}/?feed=following`, params(s, 'GET /?feed=following', 'page'))],
  [3, 'home latest', (s) => http.get(`${BASE_URL}/?feed=latest`, params(s, 'GET /?feed=latest', 'page'))],
  [15, 'open post', (s, d) => http.get(`${BASE_URL}/p/${pick(d.postIds)}`, params(s, 'GET /p/:id', 'page'))],
  [5, 'profile', (s, d) => http.get(`${BASE_URL}/u/${pick(d.authors)}`, params(s, 'GET /u/:handle', 'page'))],
  [7, 'notifications page', (s) => http.get(`${BASE_URL}/notifications`, params(s, 'GET /notifications', 'page'))],
  [
    9,
    'scroll feed',
    (s, d) => {
      const cursor = d.cursors.length && Math.random() < 0.7 ? `&cursor=${encodeURIComponent(pick(d.cursors))}` : ''
      return http.get(`${BASE_URL}/api/v1/feed?limit=30${cursor}`, params(s, 'GET /api/v1/feed', 'api-read'))
    },
  ],
  [8, 'scroll following', (s) => http.get(`${BASE_URL}/api/v1/feed/following?limit=30`, params(s, 'GET /api/v1/feed/following', 'api-read'))],
  [3, 'scroll discover', (s) => http.get(`${BASE_URL}/api/v1/feed/discover?limit=30`, params(s, 'GET /api/v1/feed/discover', 'api-read'))],
  [8, 'me', (s) => http.get(`${BASE_URL}/api/v1/me`, params(s, 'GET /api/v1/me', 'api-read'))],
  [2, 'notifications', (s) => http.get(`${BASE_URL}/api/v1/notifications?limit=30`, params(s, 'GET /api/v1/notifications', 'api-read'))],
  [2, 'trending', (s) => http.get(`${BASE_URL}/api/v1/trending`, params(s, 'GET /api/v1/trending', 'api-read'))],
  [
    8,
    'like',
    (s, d) => {
      const id = pick(d.postIds)
      // Mostly likes; sometimes taking one back.
      const method = Math.random() < 0.8 ? 'PUT' : 'DELETE'
      return http.request(method, `${BASE_URL}/api/v1/posts/${id}/like`, null, params(s, `${method} /api/v1/posts/:id/like`, 'api-write', { headers: origin }))
    },
  ],
  [
    3,
    'create post',
    (s, d) => {
      const reply = Math.random() < 0.3
      const body = JSON.stringify({
        text: `Load test post ${Date.now()} from ${s.handle}`,
        ...(reply ? { replyTo: pick(d.postIds) } : {}),
      })
      return http.post(`${BASE_URL}/api/v1/posts`, body, params(s, 'POST /api/v1/posts', 'api-write', { headers: jsonWrite }))
    },
  ],
]
const act = weighted(ACTIONS)

export default function (data) {
  act(pick(sessions), data)
}
