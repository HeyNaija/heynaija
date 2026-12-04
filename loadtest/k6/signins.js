// k6 load test: a wave of people signing in with an emailed code, as after a
// radio mention. Every iteration is ONE person signing in, start to finish, with
// the same requests their browser makes (apps/web/lib/auth/providers/kratos):
//
//   1. GET /login                               the page sends them on to start a flow
//   2. GET /kratos/self-service/login/browser   Kratos makes the flow, back to the page
//   3. GET /login?flow=<id>                     the form
//   4. POST the form: "Email me a code"         Kratos emails a code, back to the page
//   5. GET /login?flow=<id>                     the form asks for the code
//   6. POST the form with the code              Kratos signs them in, back home
//   7. GET /                                    their home page, signed in
//
// The rates are sign-ins a MINUTE.
//
//   k6 run -e PROFILE=smoke k6/signins.js                      # 30 sign-ins in a minute
//   k6 run -e PROFILE=ramp -e BASE_URL=http://10.0.0.5:3100 -e MAILPIT_URL=http://10.0.0.5:8025 k6/signins.js
//
// The codes are read from Mailpit, so the stack must send its email there, never
// to a real mail provider. Mailpit takes an email at once, while ZeptoMail and
// Resend take about a second each, and Kratos sends one at a time: so this run
// measures Kratos, the web app and Postgres, not how fast a real provider sends
// (docs/loadtest.md). The people are the members seed.mjs gave Kratos identities
// (--kratos), lt_0 to lt_<PEOPLE - 1>.
import { check, sleep } from 'k6'
import exec from 'k6/execution'
import http from 'k6/http'
import { Counter, Rate, Trend } from 'k6/metrics'
import { answered, BASE_URL, ok, PROFILE, runPlan } from './lib.js'

const MAILPIT_URL = (__ENV.MAILPIT_URL || 'http://127.0.0.1:8026').replace(/\/$/, '')
const PEOPLE = Number(__ENV.PEOPLE || 2000)
// How often a person waiting for their code looks for it, and for how long.
// Each look is one request to Mailpit, on the server under test.
const POLL_S = Number(__ENV.POLL_S || 3)
const CODE_WAIT_S = Number(__ENV.CODE_WAIT_S || 180)

// Sign-ins a minute: smoke is 30 in one minute; the ramp climbs through 60 to 1,200.
const plan = runPlan({ unit: '1m', ramp: '60,120,300,600,1200', smokeRate: 30, smokeDuration: '1m', smokeMaxVUs: 100, maxVUs: 3000 })

// Time from "Email me a code" to the code being in the inbox, to within POLL_S.
const codeWait = new Trend('code_wait', true)
// 1 for each person who got in, 0 for each who did not.
const signedIn = new Rate('signin_ok')
const codesLost = new Counter('codes_lost')

const p95 = Number(__ENV.P95_MS || (PROFILE === 'smoke' ? 0 : 1000))
const codeP95 = Number(__ENV.CODE_P95_S || 60) * 1000
const thresholds = {
  // Stop early only if the stack has fallen over: a quarter of people not getting in.
  signin_ok: [{ threshold: 'rate>0.99' }, { threshold: 'rate>0.75', abortOnFail: true, delayAbortEval: '60s' }],
  code_wait: [`p(95)<${codeP95}`],
  'http_req_failed{kind:signin}': ['rate<0.01'],
  'http_req_failed{kind:page}': ['rate<0.01'],
  ...(p95 ? { 'http_req_duration{kind:signin}': [`p(95)<${p95}`] } : {}),
  // Always-true thresholds make k6 print these lines in the summary.
  'http_req_duration{kind:page}': ['max>=0'],
  'http_req_duration{kind:mail}': ['max>=0'],
}
if (PROFILE === 'ramp') {
  for (const rate of plan.steps) {
    thresholds[`signin_ok{stage:${rate}}`] = ['rate>0.99']
    thresholds[`code_wait{stage:${rate}}`] = [`p(95)<${codeP95}`]
  }
}

export const options = {
  scenarios: { signins: plan.scenario },
  thresholds,
  summaryTrendStats: ['avg', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
}
http.setResponseCallback(http.expectedStatuses(answered, 429))
// Kratos's browser endpoints answer by sending the browser back to a page.
const sendsBack = http.expectedStatuses(303)

/** A person's cookies for one sign-in: Kratos's CSRF cookie, then the session. */
function cookieJar() {
  const cookies = {}
  return {
    take(res) {
      for (const [name, list] of Object.entries(res.cookies)) if (list.length) cookies[name] = list[list.length - 1].value
    },
    header: () => Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; '),
    get: (name) => cookies[name],
  }
}

function params(cookies, name, kind, stage, extra = {}) {
  return {
    headers: { cookie: cookies.header(), ...(extra.headers || {}) },
    // An empty jar of its own, so k6 does not also send the cookies it kept.
    jar: new http.CookieJar(),
    tags: { name, kind, stage },
    timeout: '30s',
    redirects: 0,
    ...(extra.responseCallback ? { responseCallback: extra.responseCallback } : {}),
  }
}

// Kratos sends the browser to the addresses it was set up with; only the path counts,
// so a stack reached by another address (a local port) works the same.
const pathOf = (location) => (location || '').replace(/^https?:\/\/[^/]+/, '')

const mail = (name) => ({ tags: { name, kind: 'mail' }, timeout: '10s' })
const search = (email) => `${MAILPIT_URL}/api/v1/search?query=${encodeURIComponent(`to:"${email}"`)}`
const forget = (ids) =>
  http.request('DELETE', `${MAILPIT_URL}/api/v1/messages`, JSON.stringify({ IDs: ids }), { ...mail('Mailpit delete'), headers: { 'content-type': 'application/json' } })

/** Removes this address's earlier emails, so the next one found is the new code. */
function clearInbox(email) {
  const res = http.get(search(email), mail('Mailpit search'))
  if (res.status !== 200) throw new Error(`Mailpit answered ${res.status} at ${MAILPIT_URL}: is MAILPIT_URL right?`)
  const ids = res.json().messages.map((m) => m.ID)
  if (ids.length) forget(ids)
}

/** Looks for the code every POLL_S seconds, as someone checking their inbox would. */
function waitForCode(email, askedAt) {
  while (Date.now() - askedAt < CODE_WAIT_S * 1000) {
    sleep(POLL_S)
    const res = http.get(search(email), mail('Mailpit search'))
    if (res.status !== 200) continue
    const { messages } = res.json()
    const code = messages.length && /\b(\d{6})\b/.exec(messages[0].Snippet)
    if (code) {
      forget(messages.map((m) => m.ID))
      return code[1]
    }
  }
  return null
}

export function setup() {
  // Mailpit must be reachable, or every sign-in would wait CODE_WAIT_S and fail.
  const res = http.get(`${MAILPIT_URL}/api/v1/info`, mail('Mailpit info'))
  if (res.status !== 200) throw new Error(`Mailpit answered ${res.status} at ${MAILPIT_URL}: set MAILPIT_URL`)
  const page = http.get(`${BASE_URL}/login`, { redirects: 0 })
  if (page.status !== 200) throw new Error(`the sign-in page answered ${page.status}: is ${BASE_URL} up?`)
}

export default function () {
  const stage = plan.stage()
  const tag = { stage }
  const email = `lt_${exec.scenario.iterationInTest % PEOPLE}@loadtest.test`
  const cookies = cookieJar()
  const failed = (why) => {
    signedIn.add(0, tag)
    check(null, { [why]: () => false })
  }
  const page = (path, name) => {
    const res = http.get(`${BASE_URL}${path}`, params(cookies, name, 'page', stage, { headers: { accept: 'text/html' } }))
    cookies.take(res)
    return res
  }
  /** The form on the page, posted as the browser posts it. */
  const post = (form, name, fields) => {
    const csrf = form.html().find('input[name=csrf_token]').attr('value')
    const res = http.post(
      `${BASE_URL}/kratos/self-service/login?flow=${flowId}`,
      { csrf_token: csrf, identifier: email, method: 'code', ...fields },
      params(cookies, name, 'signin', stage, { headers: { accept: 'text/html' }, responseCallback: sendsBack }),
    )
    cookies.take(res)
    return res
  }

  // 1. Someone who is not signed in is sent on to start a sign-in flow. The page
  //    has started streaming by then, so it says so in the page, not in a 3xx.
  let res = page('/login', 'GET /login')
  if (!check(res, { 'sign-in page starts a flow': (r) => r.status === 200 && r.body.includes('/kratos/self-service/login/browser') })) {
    return failed('sign-in page')
  }

  // 2. Kratos makes the flow and sends the browser back to the page with it.
  res = http.get(`${BASE_URL}/kratos/self-service/login/browser`, params(cookies, 'GET start sign-in flow', 'signin', stage, { headers: { accept: 'text/html' }, responseCallback: sendsBack }))
  cookies.take(res)
  const flowId = /[?&]flow=([0-9a-f-]+)/.exec(res.headers.Location || '')?.[1]
  if (res.status !== 303 || !flowId) return failed('sign-in flow started')

  // 3. The form.
  res = page(`/login?flow=${flowId}`, 'GET /login?flow')
  if (!ok(res, 'sign-in form') || !res.html().find('input[name=csrf_token]').size()) return failed('sign-in form')

  // 4. "Email me a code". Kratos sends the browser back to the same flow.
  clearInbox(email)
  const askedAt = Date.now()
  res = post(res, 'POST email me a code', {})
  if (res.status !== 303 || !pathOf(res.headers.Location).includes(`flow=${flowId}`)) return failed('code sent')

  // 5. The form now asks for the code.
  const form = page(pathOf(res.headers.Location), 'GET /login?flow (code)')
  if (!ok(form, 'code form') || !form.html().find('input[name=code]').size()) return failed('code form')

  const code = waitForCode(email, askedAt)
  if (!code) {
    codesLost.add(1, tag)
    return failed('code arrived')
  }
  codeWait.add(Date.now() - askedAt, tag)

  // 6. The code. Kratos signs them in and sends them home.
  res = post(form, 'POST the code', { code })
  if (res.status !== 303 || !cookies.get('hn_session')) return failed('signed in')

  // 7. Their home page, signed in.
  if (!ok(page(pathOf(res.headers.Location) || '/', 'GET / (just signed in)'), 'home after sign-in')) return failed('home after sign-in')
  signedIn.add(1, tag)
}
