// k6 load test: one Trivia round with PLAYERS people playing at once, as on a
// Trivia night. Each player is a signed-in member with their own page open: one
// request kept waiting for the round to change (as the page does), answering
// each question a few seconds after it appears. The host is one more member who
// opens the first question and watches the host page; the rest open by themselves.
//
//   k6 run -e PROFILE=smoke k6/trivia.js                       # 20 players, 3 questions
//   k6 run -e PROFILE=round -e PLAYERS=1000 -e BASE_URL=http://10.0.0.5:3100 k6/trivia.js
//
// Players come from sessions.mjs (.sessions.json); the host from trivia-host.mjs
// (.trivia-host.json). Each run makes one new round, and a host may make 10 a day
// (apps/api/src/rate-limit.ts). See docs/loadtest.md.
import { check, sleep } from 'k6'
import { SharedArray } from 'k6/data'
import exec from 'k6/execution'
import http from 'k6/http'
import { Counter, Rate, Trend } from 'k6/metrics'
import { BASE_URL, PROFILE } from './lib.js'

const profiles = {
  smoke: { players: 20, questions: 3, seconds: 10 },
  round: { players: 500, questions: 10, seconds: 20 },
}
if (!profiles[PROFILE]) throw new Error(`unknown PROFILE ${PROFILE}; use smoke or round`)
const PLAYERS = Number(__ENV.PLAYERS || profiles[PROFILE].players)
const QUESTIONS = Number(__ENV.QUESTIONS || profiles[PROFILE].questions)
const SECONDS = Number(__ENV.SECONDS || profiles[PROFILE].seconds)
// Players arrive over this many seconds before the first question opens.
const JOIN_S = Number(__ENV.JOIN_S || 20)
// A question appears 3 s after it opens; with autoAdvance the next opens 8 s after
// the last was judged (apps/api/src/games/trivia/trivia.service.ts).
const ROUND_S = QUESTIONS * (SECONDS + 3 + 8 + 5)

const host = JSON.parse(open(__ENV.TRIVIA_HOST || '../.trivia-host.json'))
const players = new SharedArray('players', () =>
  JSON.parse(open(__ENV.SESSIONS || '../.sessions.json')).filter((s) => s.handle !== host.handle),
)

// How late the server shows a question, after the moment it appears (serverTime - opensAt).
const questionLate = new Trend('trivia_question_late', true)
// How late the server shows a question's answer, after it closed.
const revealLate = new Trend('trivia_reveal_late', true)
// 1 for an answer taken, 0 for one refused (409) because the question had closed by then.
const answerTaken = new Rate('trivia_answer_ok')
const questionsMissed = new Counter('trivia_questions_missed')
const resultsTime = new Trend('trivia_results_publish', true)

const lateP95 = Number(__ENV.LATE_P95_MS || 1000)
export const options = {
  scenarios: {
    players: {
      executor: 'per-vu-iterations',
      exec: 'player',
      vus: PLAYERS,
      iterations: 1,
      maxDuration: `${JOIN_S + ROUND_S + 120}s`,
    },
    host: {
      executor: 'per-vu-iterations',
      exec: 'hosting',
      vus: 1,
      iterations: 1,
      startTime: `${JOIN_S}s`,
      maxDuration: `${ROUND_S + 120}s`,
    },
  },
  thresholds: {
    trivia_question_late: [`p(95)<${lateP95}`],
    trivia_answer_ok: ['rate>0.99'],
    checks: ['rate>0.99'],
    'http_req_failed{kind:trivia}': ['rate<0.01'],
    // Always-true thresholds make k6 print these lines in the summary.
    trivia_reveal_late: ['max>=0'],
    'http_req_duration{name:POST answer}': ['max>=0'],
    'http_req_duration{name:GET round (at once)}': ['max>=0'],
  },
  summaryTrendStats: ['avg', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
}

// Browsers send Origin on every write; the API's CSRF check compares it with WEB_PUBLIC_URL.
const ORIGIN = (__ENV.ORIGIN || BASE_URL).replace(/\/$/, '')
const API = `${BASE_URL}/api/v1/games/trivia`

// Only a request with a body says it is JSON: the API refuses an empty body that claims to be.
const JSON_BODY = { 'content-type': 'application/json' }

function params(cookie, name, extra = {}) {
  return {
    headers: { cookie: `hn_session=${cookie}`, origin: ORIGIN, ...(extra.headers || {}) },
    tags: { name, kind: extra.kind || 'trivia' },
    timeout: extra.timeout || '10s',
    redirects: 0,
    ...(extra.responseCallback ? { responseCallback: extra.responseCallback } : {}),
  }
}

/** Questions with four choices; the right one is known, so players can get some right. */
function questions() {
  return Array.from({ length: QUESTIONS }, (_, i) => ({
    kind: 'choice',
    prompt: `Load test question ${i + 1}: which of these is choice ${(i % 4) + 1}?`,
    choices: ['Choice 1', 'Choice 2', 'Choice 3', 'Choice 4'],
    correctChoice: i % 4,
    explanation: null,
    image: null,
  }))
}

/** Makes and publishes the round, so players can open it; the host opens it later. */
export function setup() {
  if (players.length < PLAYERS) throw new Error(`${PLAYERS} players need ${PLAYERS} sessions; .sessions.json has ${players.length} (run sessions.mjs --count)`)
  const made = http.post(
    `${API}/rounds`,
    JSON.stringify({
      title: `Load test, ${PLAYERS} players`,
      community: null,
      startsAt: new Date().toISOString(),
      secondsPerQuestion: SECONDS,
      autoAdvance: true,
      questions: questions(),
    }),
    params(host.cookie, 'POST round', { kind: 'host', headers: JSON_BODY }),
  )
  if (made.status !== 201) throw new Error(`making the round answered ${made.status} ${made.body}: is ${host.handle} a moderator with an age, and Trivia on?`)
  const id = made.json('id')
  const published = http.post(`${API}/rounds/${id}/publish`, null, params(host.cookie, 'POST publish', { kind: 'host' }))
  if (published.status !== 204) throw new Error(`publishing the round answered ${published.status} ${published.body}`)
  return { id, correct: questions().map((q) => q.correctChoice) }
}

/** The host: opens the first question, then watches the host page every 3 s, as the host console does. */
export function hosting(data) {
  const opened = http.post(`${API}/rounds/${data.id}/open`, null, params(host.cookie, 'POST open', { kind: 'host' }))
  check(opened, { 'first question opened': (r) => r.status === 204 })
  const deadline = Date.now() + (ROUND_S + 60) * 1000
  while (Date.now() < deadline) {
    sleep(3)
    const res = http.get(`${API}/rounds/${data.id}/host`, params(host.cookie, 'GET host view', { kind: 'host' }))
    if (res.status === 200 && res.json('status') !== 'live') break
  }
}

/** One player, from opening the round's page until its last question is judged. */
export function player(data) {
  const me = players[(exec.vu.idInTest - 1) % players.length]
  sleep(Math.random() * Math.max(1, JOIN_S - 5))
  let version = -1
  let has = ''
  const shown = new Set()
  const revealed = new Set()
  const tried = new Set()
  const closesAt = {}
  let failures = 0
  const deadline = Date.now() + (JOIN_S + ROUND_S + 60) * 1000

  while (Date.now() < deadline) {
    // after=-1 answers at once; after that the request waits up to 25 s for a change.
    const res = http.get(
      `${API}/rounds/${data.id}?after=${version}&has=${has}`,
      params(me.cookie, version < 0 ? 'GET round (at once)' : 'GET round (waiting)', { timeout: '40s' }),
    )
    if (!check(res, { 'round view ok': (r) => r.status === 200 })) {
      if (++failures >= 10) return
      sleep(1)
      continue
    }
    failures = 0
    const view = res.json()
    version = view.version
    const now = Date.parse(view.serverTime)
    const q = view.current
    if (q) closesAt[q.id] = Date.parse(q.closesAt)
    if (view.last && !revealed.has(view.last.id) && closesAt[view.last.id]) {
      revealed.add(view.last.id)
      revealLate.add(now - closesAt[view.last.id])
    }
    if (view.status !== 'live' && view.status !== 'scheduled') break

    if (q && q.prompt != null) {
      has = q.id
      if (!shown.has(q.id)) {
        shown.add(q.id)
        questionLate.add(now - Date.parse(q.opensAt))
      }
      if (!q.yourAnswer && !tried.has(q.id) && view.you.canAnswer) {
        tried.add(q.id)
        // A few seconds to read and tap; but not past the close, as a person would not.
        const think = 1 + Math.random() * Math.min(5, SECONDS / 2)
        const left = (closesAt[q.id] - now) / 1000
        if (think < left - 1) {
          sleep(think)
          // Right about 60% of the time.
          const right = data.correct[q.position - 1]
          const choice = Math.random() < 0.6 ? right : pick(q.choices.map((c) => c.id).filter((c) => c !== right))
          const answer = http.post(
            `${API}/rounds/${data.id}/questions/${q.id}/answer`,
            JSON.stringify({ choice }),
            params(me.cookie, 'POST answer', { headers: JSON_BODY, responseCallback: http.expectedStatuses({ min: 200, max: 299 }, 409) }),
          )
          const taken = answer.status >= 200 && answer.status < 300
          answerTaken.add(taken ? 1 : 0)
          check(answer, { 'answer not refused for another reason': (r) => taken || r.status === 409 })
        } else {
          questionsMissed.add(1)
        }
      }
    } else {
      has = ''
    }
  }
}

/** Publishes the results: 3 writes per player, timed. */
export function teardown(data) {
  if (!data?.id) return
  // Wait for the last question to be judged; the round is then in review.
  for (let i = 0; i < 30; i++) {
    const res = http.get(`${API}/rounds/${data.id}/host`, params(host.cookie, 'GET host view', { kind: 'host' }))
    if (res.status === 200 && res.json('status') === 'reviewing') break
    sleep(2)
  }
  const res = http.post(`${API}/rounds/${data.id}/results`, null, params(host.cookie, 'POST results', { kind: 'host', timeout: '60s' }))
  if (check(res, { 'results published': (r) => r.status === 204 })) resultsTime.add(res.timings.duration)
}

const pick = (list) => list[Math.floor(Math.random() * list.length)]
