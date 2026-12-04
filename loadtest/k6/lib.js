// What the k6 runs share: where to point, the smoke and ramp profiles, the
// verdict for each held step of a ramp, and what counts as a request that worked.
// See docs/loadtest.md.
import { check } from 'k6'
import exec from 'k6/execution'
import { Counter } from 'k6/metrics'

export const BASE_URL = (__ENV.BASE_URL || 'http://127.0.0.1:3000').replace(/\/$/, '')
export const PROFILE = __ENV.PROFILE || 'smoke'

/**
 * The scenario for PROFILE, and a stage() that says which held step of the ramp
 * a request falls in. A ramp climbs to each rate in RAMP over CLIMB_S seconds,
 * then holds it for HOLD_S, so every level gets a steady stretch to measure.
 * RAMP, CLIMB_S and HOLD_S can be overridden (e.g. RAMP=5,10,20 HOLD_S=20) to
 * try a ramp on a laptop in a minute or two.
 *
 * `unit` is what the rates count: '1s' for requests a second, '1m' for sign-ins a minute.
 */
export function runPlan({ unit = '1s', ramp, smokeRate, smokeDuration = '30s', smokeMaxVUs = 50, maxVUs = 3000 }) {
  const steps = (__ENV.RAMP || ramp).split(',').map(Number)
  const climbS = Number(__ENV.CLIMB_S || 60)
  const holdS = Number(__ENV.HOLD_S || 180)
  const scenarios = {
    // Does every journey work? Low enough that even `next dev` keeps up.
    smoke: {
      executor: 'constant-arrival-rate',
      rate: Number(__ENV.RATE || smokeRate),
      timeUnit: unit,
      duration: __ENV.DURATION || smokeDuration,
      preAllocatedVUs: Math.min(10, smokeMaxVUs),
      maxVUs: Number(__ENV.MAX_VUS || smokeMaxVUs),
    },
    ramp: {
      executor: 'ramping-arrival-rate',
      startRate: Math.min(10, steps[0]),
      timeUnit: unit,
      preAllocatedVUs: Number(__ENV.PRE_VUS || 200),
      // Past the knee, replies slow down and k6 needs more VUs to keep the rate up.
      maxVUs: Number(__ENV.MAX_VUS || maxVUs),
      stages: steps.flatMap((rate) => [
        { target: rate, duration: `${climbS}s` },
        { target: rate, duration: `${holdS}s` },
      ]),
    },
  }
  if (!scenarios[PROFILE]) throw new Error(`unknown PROFILE ${PROFILE}; use smoke or ramp`)

  /** Which held step of the ramp we are in, by time since the scenario started. */
  function stage() {
    if (PROFILE !== 'ramp') return PROFILE
    const s = (Date.now() - exec.scenario.startTime) / 1000
    const i = Math.floor(s / (climbS + holdS))
    if (i >= steps.length) return 'end'
    // The climb belongs to no step: it is between rates.
    return s % (climbS + holdS) < climbS ? 'climb' : String(steps[i])
  }

  return { scenario: scenarios[PROFILE], steps, stage }
}

/**
 * Thresholds for a run of plain requests (journeys.js, visitors.js): p95 under
 * P95_MS and errors under 1%, overall and for each held step, plus a latency
 * line per kind of request in the summary.
 *
 * The latency target only means something against a production build: `next dev`
 * renders pages one at a time, unoptimised, taking a second or more each. Smoke
 * runs therefore check correctness only, unless P95_MS is given.
 */
export function requestThresholds(plan, kinds) {
  const p95 = Number(__ENV.P95_MS || (PROFILE === 'smoke' ? 0 : 300))
  const thresholds = {
    ...(p95 ? { http_req_duration: [`p(95)<${p95}`] } : {}),
    // Stop early only if the stack has fallen over; slow is what we came to measure.
    http_req_failed: [{ threshold: 'rate<0.01' }, { threshold: 'rate<0.25', abortOnFail: true, delayAbortEval: '30s' }],
    checks: ['rate>0.99'],
  }
  if (PROFILE === 'ramp') {
    for (const rate of plan.steps) {
      if (p95) thresholds[`http_req_duration{stage:${rate}}`] = [`p(95)<${p95}`]
      thresholds[`http_req_failed{stage:${rate}}`] = ['rate<0.01']
    }
  }
  // Always-true thresholds make k6 print these lines in the summary.
  for (const kind of kinds) thresholds[`http_req_duration{kind:${kind}}`] = ['max>=0']
  return thresholds
}

// Our own rate limits answering 429 are the app working as designed, not a
// capacity error, so they are counted on their own.
export const rateLimited = new Counter('rate_limited')
// A page that sends the visitor somewhere else did not show what was asked for:
// a session that ran out, a member sent to /welcome, a post that went away.
export const redirected = new Counter('redirected')

// When a page decides to redirect after it has started streaming, the status is
// already 200, so Next.js puts this tag in the page instead
// (next/dist/server/app-render/make-get-server-inserted-html.js).
const STREAMED_REDIRECT = 'id="__next-page-redirect"'

/** Did the request work? Only a 2xx that is not a redirect in disguise, or our own 429. */
export function ok(res, label) {
  if (res.status === 429) rateLimited.add(1)
  const moved = (res.status >= 300 && res.status < 400) || (typeof res.body === 'string' && res.body.includes(STREAMED_REDIRECT))
  if (moved) redirected.add(1, { action: label })
  return check(res, { [`${label} ok`]: (r) => r.status === 429 || (r.status >= 200 && r.status < 300 && !moved) })
}

/** 2xx and our own 429 count as answered; a 3xx is a failure (it is not what was asked for). */
export const answered = { min: 200, max: 299 }

export const pick = (list) => list[Math.floor(Math.random() * list.length)]

/** Picks one action by weight and runs it. `actions` is [[weight, label, run], ...]. */
export function weighted(actions) {
  const total = actions.reduce((n, [w]) => n + w, 0)
  return (...args) => {
    let roll = Math.random() * total
    for (const [weight, label, run] of actions) {
      roll -= weight
      if (roll < 0) return ok(run(...args), label)
    }
  }
}
