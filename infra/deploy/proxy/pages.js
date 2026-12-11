// Which kept signed-out pages the proxy may give out (docs/adr/0043). The value of
// $heynaija_page_set is part of every kept page's key (nginx.conf, proxy_cache_key),
// so changing it makes the pages kept before it impossible to find: nginx removes
// them once nobody has asked for them for 30 seconds. It changes in two ways:
//
// - deploy.sh starts a new set for the whole site just before each switch between
//   the main copy and the stand-in (POST http://127.0.0.1:8080/pages/new-set), so a
//   page kept from the release that served before is never given out again.
// - The web app forgets one path when a visitor's page for it failed while it was
//   being drawn (POST http://proxy:8081/pages/forget, apps/web/instrumentation.ts).
//   Next.js sends a page's status before drawing it, so a page that failed still
//   comes as a 200; forgetting its path keeps it from other visitors.
//
// Both are times in milliseconds, in shared memory (js_shared_dict_zone in nginx.conf):
// every nginx process reads the same ones, and a reload keeps them. A restart of the
// proxy starts afresh, as does a new container, whose kept pages start empty anyway.
//
// Written for njs's own engine.

// The path of a request as it came: no query, not decoded. The web app gives the
// path from the same request line (Next.js's request.path), so the two match.
function pathOf(uri) {
  const query = uri.indexOf('?')
  return query === -1 ? uri : uri.slice(0, query)
}

// The set for the whole site.
function current() {
  const state = ngx.shared.heynaija_pages_state
  const value = state.get('set')
  if (value !== undefined) return value
  // The first request after a start chooses the set; `add` does nothing if another
  // nginx process got there first.
  state.add('set', Date.now())
  return state.get('set')
}

// $heynaija_page_set: the site's set, then when this path was last forgotten (0 if
// it never was, or not in the last 10 minutes).
function set(r) {
  const forgotten = ngx.shared.heynaija_pages_forgotten.get(pathOf(r.variables.request_uri))
  return current() + '.' + (forgotten || 0)
}

// POST /pages/new-set on the proxy's port 8080, inside the container only: deploy.sh.
// Always a later time than the set before, even if the clock went back.
function newSet(r) {
  if (r.method !== 'POST') {
    r.return(405)
    return
  }
  const next = Math.max(Date.now(), current() + 1)
  ngx.shared.heynaija_pages_state.set('set', next)
  r.headersOut['Content-Type'] = 'text/plain'
  r.return(200, 'set ' + next + '\n')
}

// POST /pages/forget on the proxy's port 8081, on Docker's network only: the web app,
// with the path as the body. Forgetting a path only ever costs a page drawn again.
function forget(r) {
  const path = (r.requestText || '').trim()
  if (r.method !== 'POST' || path.charAt(0) !== '/' || path.length > 2048) {
    r.return(r.method === 'POST' ? 400 : 405)
    return
  }
  const forgotten = ngx.shared.heynaija_pages_forgotten
  forgotten.set(path, Math.max(Date.now(), (forgotten.get(path) || 0) + 1))
  r.return(204)
}

export default { set, newSet, forget }
