// The proxy counts its own requests, for the status page (docs/adr/0042): how many to
// the web app and to the API, how many failed (5xx), and how long they took, as counts
// in time buckets. The `status` container asks for the totals every 10 seconds
// (GET http://proxy:8081/counts) and works out the rest. Nothing is written per
// request, so nothing grows when the status container is off, and no path, address
// or cookie is kept.
//
// Written for njs's own engine, which has no `for ... of`.
//
// The counts live in shared memory (js_shared_dict_zone in nginx.conf): every nginx
// process adds to the same ones, and a reload keeps them. A restart of the proxy
// starts them again from zero, with a new `since`.

// Upper bounds of the time buckets, in milliseconds; a last bucket takes the rest.
const BUCKETS_MS = [10, 25, 50, 100, 200, 300, 500, 750, 1000, 1500, 2000, 3000, 5000, 10000]

// Chess and Trivia pages wait for the next move or question (a long-poll, up to 25
// seconds, when the request has `after`). They count as requests, but not in the times.
const LONG_POLL = /\/v1\/games\/(trivia\/rounds|chess\/games)\/[^/]+$/

function bucket(ms) {
  for (let i = 0; i < BUCKETS_MS.length; i++) {
    if (ms <= BUCKETS_MS[i]) return i
  }
  return BUCKETS_MS.length
}

// Called once per request, as nginx logs it (access_log ... if=$heynaija_counted).
// Returns '' so nothing is written.
function count(r) {
  const counts = ngx.shared.heynaija_counts
  counts.add('since', Date.now())
  const kind = r.variables.server_port === '4000' ? 'api' : 'web'
  counts.incr(kind + ':requests', 1, 0)
  if (r.status >= 500) counts.incr(kind + ':5xx', 1, 0)
  if (!(LONG_POLL.test(r.uri) && r.args.after !== undefined)) {
    const ms = parseFloat(r.variables.request_time) * 1000
    if (ms >= 0) counts.incr(kind + ':b' + bucket(ms), 1, 0)
  }
  return ''
}

// GET /counts on the proxy's port 8081.
function report(r) {
  const counts = ngx.shared.heynaija_counts
  const out = { since: counts.get('since') || null, bucketsMs: BUCKETS_MS }
  const kinds = ['web', 'api']
  for (let k = 0; k < kinds.length; k++) {
    const kind = kinds[k]
    const buckets = []
    for (let i = 0; i <= BUCKETS_MS.length; i++) buckets.push(counts.get(kind + ':b' + i) || 0)
    out[kind] = { requests: counts.get(kind + ':requests') || 0, status5xx: counts.get(kind + ':5xx') || 0, buckets }
  }
  r.headersOut['Content-Type'] = 'application/json'
  r.return(200, JSON.stringify(out) + '\n')
}

export default { count, report }
