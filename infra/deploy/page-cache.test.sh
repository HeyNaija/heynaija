#!/usr/bin/env bash
# The proxy's page cache (docs/adr/0043): signed-out pages kept for 30 seconds, and
# nothing else. The real proxy/nginx.conf and pages.js, in the proxy's own image, in
# front of a stand-in for the web app that answers as Next.js does:
# - a page says who asked: a member (the hn_session cookie) or a visitor, and which
#   time it was drawn (`n=`), so a kept page shows the same number again;
# - Next.js's own page loads (the RSC header, `_rsc`) get a different answer from the
#   page itself, and every answer sends Next.js's four Vary headers;
# - the public pages are marked X-HeyNaija-Cacheable: signed-out when there is no
#   session cookie, as next.config.ts marks them;
# - a page that fails tells the proxy to forget its path, as instrumentation.ts does.
# Checks, both ways: a member never gets a visitor's page, a visitor never gets a
# member's, for pages and for Next.js's page loads; then what else is never kept, the
# 30 seconds, deploys' new sets, the copy that serves, the brake, streaming and
# failed pages.
# Needs Docker, bash, curl; about a minute (it waits out the 30 seconds once).
# CI runs it (.github/workflows/ci.yml).
set -euo pipefail
exec < /dev/null
repo_root=$(cd "$(dirname "$0")/../.." && pwd)
work=$(mktemp -d)
project=page-cache-test
network=$project
port=${PAGE_CACHE_TEST_PORT:-39280}

cleanup() {
  docker rm -f "$project-proxy" "$project-web" "$project-standin" > /dev/null 2>&1 || true
  docker network rm "$network" > /dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT
cleanup_quiet() { docker rm -f "$project-proxy" "$project-web" "$project-standin" > /dev/null 2>&1 || true; docker network rm "$network" > /dev/null 2>&1 || true; }
cleanup_quiet

failed=0
fail() { echo "FAIL: $*" >&2; failed=1; }
pass() { echo "PASS: $*"; }
step() { echo; echo "=== $*"; }

# --- The stand-in for the web app ----------------------------------------------------------
mkdir -p "$work/app"
cat > "$work/app/app.mjs" <<'JS'
// Answers as the web app (Next.js) does, for the proxy's page cache. RELEASE names it.
import http from 'node:http'
const release = process.env.RELEASE
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
// The pages next.config.ts marks (lib/page-cache.ts): a few of them, and test pages.
const marked = /^\/(?:|p\/[^/]+|u\/[^/]+|hashtag\/[^/]+|set-cookie|fail|slow|big|status\/\d+|kratos\/[^/]+|_next\/[^/]+|api\/[^/]+)$/
const bots = /WhatsApp|facebookexternalhit|Twitterbot|Slackbot|Discordbot/i
let drawn = 0
http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x')
  const path = url.pathname
  if (path === '/healthz') return res.end('ok')
  const session = /(?:^|;\s*)hn_session=([^;]*)/.exec(req.headers.cookie ?? '')?.[1]
  const viewer = session ? `member:${session}` : 'visitor'
  const n = ++drawn
  // Every answer Next.js gives a page.
  res.setHeader('Vary', 'rsc, next-router-state-tree, next-router-prefetch, next-router-segment-prefetch')
  res.setHeader('Cache-Control', 'private, no-cache, no-store, max-age=0, must-revalidate')
  res.setHeader('X-Accel-Buffering', 'no')
  if (!session && marked.test(path)) res.setHeader('X-HeyNaija-Cacheable', 'signed-out')
  const rsc = req.headers.rsc === '1'
  res.setHeader('Content-Type', rsc ? 'text/x-component' : 'text/html; charset=utf-8')
  const status = /^\/status\/(\d+)$/.exec(path)
  if (status) res.statusCode = Number(status[1])
  if (path === '/set-cookie') res.setHeader('Set-Cookie', 'hn_flash=x; Path=/')
  const what = rsc
    ? `rsc ${viewer} n=${n} release=${release} prefetch=${req.headers['next-router-prefetch'] ?? '-'} segment=${req.headers['next-router-segment-prefetch'] ?? '-'} tree=${req.headers['next-router-state-tree'] ?? '-'}`
    : `html ${viewer} n=${n} release=${release} data=${(req.headers['save-data'] ?? '').trim().toLowerCase() === 'on' ? 'saver' : 'full'} head=${bots.test(req.headers['user-agent'] ?? '') ? 'blocking' : 'streamed'} method=${req.method}`
  if (path === '/slow') {
    // A streamed page: the first part at once, the rest 1.5 s later.
    res.write(`${what} part=1\n`)
    await sleep(1500)
    return res.end('part=2\n')
  }
  if (path === '/big') return res.end(`${what}\n${'x'.repeat(300_000)}\n`)
  if (path === '/fail') {
    // Drawn part way, then failed: Next.js has sent 200, and instrumentation.ts tells
    // the proxy to forget the path.
    res.write(`${what} failed\n`)
    if (!session) {
      const raw = req.url.split('?')[0]
      await fetch('http://proxy:8081/pages/forget', { method: 'POST', body: raw }).catch(() => {})
    }
    return res.end()
  }
  if (url.searchParams.has('wait')) await sleep(Number(url.searchParams.get('wait')))
  res.end(`${what}\n`)
}).listen(3000)
// The API, which the proxy also needs a name for.
http.createServer((req, res) => res.end('api')).listen(4000)
JS
printf 'FROM node:24-alpine\nCOPY app.mjs /app.mjs\nCMD ["node", "/app.mjs"]\n' > "$work/app/Dockerfile"
docker build -q -t "$project-app" "$work/app" > /dev/null

proxy_image=$(sed -n '/^  proxy:$/,/^  [^ ]/s/^    image: *//p' "$repo_root/infra/deploy/compose.yml")
[[ -n $proxy_image ]] || { echo "compose.yml names no image for the proxy" >&2; exit 1; }
docker pull -q "$proxy_image" > /dev/null

docker network create "$network" > /dev/null
# The main copy answers as `web` and `api`; the stand-in copy as `web-standin`.
docker run -d --name "$project-web" --network "$network" --network-alias web --network-alias api \
  -e RELEASE=main "$project-app" > /dev/null
docker run -d --name "$project-standin" --network "$network" --network-alias web-standin --network-alias api-standin \
  -e RELEASE=standin "$project-app" > /dev/null
for container in "$project-web" "$project-standin"; do
  for ((i = 0; i < 50; i++)); do
    docker exec "$container" wget -q -O /dev/null http://127.0.0.1:3000/healthz 2> /dev/null && break
    sleep 0.2
  done
done
docker run -d --name "$project-proxy" --network "$network" --network-alias proxy \
  -p "127.0.0.1:$port:3000" \
  -e NGINX_ENTRYPOINT_QUIET_LOGS=1 \
  -v "$repo_root/infra/deploy/proxy:/etc/heynaija-proxy:ro" \
  --tmpfs /run/heynaija-proxy \
  "$proxy_image" nginx -c /etc/heynaija-proxy/nginx.conf -g 'daemon off;' > /dev/null
for ((i = 0; i < 50; i++)); do
  curl -fsS -o /dev/null --max-time 2 "http://127.0.0.1:$port/healthz" 2> /dev/null && break
  sleep 0.2
done
curl -fsS -o /dev/null --max-time 2 "http://127.0.0.1:$port/healthz" || { docker logs "$project-proxy"; echo "the proxy does not answer" >&2; exit 1; }
# nginx looks up `web` after it starts (`resolve` in nginx.conf), so the first tries
# above can find no address yet and log "no live upstreams". Errors count from here.
logs_from=$(docker logs "$project-proxy" 2>&1 | wc -l)

# get <path> [curl options]: one line, "<X-HeyNaija-Cache or -> <status> <body's first line>".
get() {
  local path=$1
  shift
  curl -sS --max-time 15 -D "$work/headers" -o "$work/body" "$@" "http://127.0.0.1:$port$path"
  local cache status
  cache=$(tr -d '\r' < "$work/headers" | sed -n 's/^[Xx]-[Hh][Ee][Yy][Nn][Aa][Ii][Jj][Aa]-[Cc][Aa][Cc][Hh][Ee]: *//p')
  status=$(head -n 1 "$work/headers" | cut -d' ' -f2)
  printf '%s %s %s\n' "${cache:--}" "$status" "$(head -n 1 "$work/body")"
}
# The `n=` of an answer: which time the stand-in drew it.
drawn() { sed -n 's/.* n=\([0-9]*\).*/\1/p' <<< "$1"; }
# expect <what> <answer> <regex>
expect() {
  if [[ $2 =~ $3 ]]; then pass "$1"; else fail "$1: got \"$2\", wanted /$3/"; fi
}
in_proxy() { docker exec "$project-proxy" "$@"; }
new_set() { in_proxy wget -q -O /dev/null --post-data '' http://127.0.0.1:8080/pages/new-set; }
member='-H Cookie: hn_session=alice'

step "A visitor's page is kept, and given to the next visitors"
first=$(get /p/1)
second=$(get /p/1)
expect "the first visitor's page is drawn" "$first" '^MISS 200 html visitor '
expect "the next visitor gets it from the proxy" "$second" '^HIT 200 html visitor '
[[ $(drawn "$first") == "$(drawn "$second")" ]] && pass "the same page, drawn once" || fail "the page was drawn twice: $first / $second"
get /p/1 > /dev/null
headers=$(tr -d '\r' < "$work/headers")
grep -qi '^cache-control: private, no-cache, no-store' <<< "$headers" && pass "browsers and Cloudflare are still told to keep nothing" || fail "Cache-Control changed: $headers"
! grep -qi '^x-heynaija-cacheable' <<< "$headers" && pass "the web app's mark never leaves the proxy" || fail "the mark reached the browser"

step "A member never gets a visitor's page"
for ((i = 0; i < 3; i++)); do
  answer=$(get /p/1 -H 'Cookie: hn_session=alice')
  expect "member's request $((i + 1)) is drawn for them, not from the proxy" "$answer" '^- 200 html member:alice '
done
answer=$(get /p/1 -H 'Cookie: __cf_bm=abc; hn_session=alice')
expect "with Cloudflare's cookie too" "$answer" '^- 200 html member:alice '
answer=$(get /p/1 -H 'Cookie: hn_session=alice' -H 'RSC: 1' -H 'Next-Router-State-Tree: %5B%5D')
expect "and a member's page load (RSC)" "$answer" '^- 200 rsc member:alice '
# The kept page is still the visitor's.
expect "the visitor's page is unchanged" "$(get /p/1)" "^HIT 200 html visitor n=$(drawn "$first") "

step "A visitor never gets a member's page"
for path in /p/2 '/p/3?_rsc=a1'; do
  get "$path" -H 'Cookie: hn_session=bob' > /dev/null
  get "$path" -H 'Cookie: hn_session=bob' -H 'RSC: 1' > /dev/null
  expect "a visitor after a member, $path" "$(get "$path")" '^MISS 200 html visitor '
  expect "a visitor's page load after a member's, $path" "$(get "$path" -H 'RSC: 1')" '^MISS 200 rsc visitor '
done
for cookie in 'hn_feed=latest' 'hn_data=saver' 'hn_flash=abc' 'csrf_token_x=1' 'hn_session='; do
  answer=$(get /p/4 -H "Cookie: $cookie")
  expect "a request with $cookie passes the cache" "$answer" '^- 200 html '
done
expect "so nothing was kept for /p/4" "$(get /p/4)" '^MISS 200 html visitor '
answer=$(get /p/5 -H 'Authorization: Bearer x')
expect "a request with an Authorization header passes the cache" "$answer" '^- 200 html '
expect "Cloudflare's own cookies do not stop a visitor's page being kept" "$(get /p/4 -H 'Cookie: __cf_bm=abc; cf_clearance=def')" '^HIT 200 html visitor '

step "Next.js's own page loads: _rsc is in the key, and the four Vary headers are honoured"
html=$(get /p/6)
load=$(get '/p/6?_rsc=k1' -H 'RSC: 1')
expect "a page load is not given the page" "$load" '^MISS 200 rsc visitor '
expect "the page is not given the page load" "$(get /p/6)" "^HIT 200 html visitor n=$(drawn "$html") "
expect "the same page load again is kept" "$(get '/p/6?_rsc=k1' -H 'RSC: 1')" "^HIT 200 rsc visitor n=$(drawn "$load") "
expect "another _rsc is another page" "$(get '/p/6?_rsc=k2' -H 'RSC: 1')" '^MISS 200 rsc visitor '
# The same address, told apart only by the headers Vary names.
expect "RSC without _rsc is not the page" "$(get /p/6 -H 'RSC: 1')" '^MISS 200 rsc visitor '
expect "a prefetch is not the full page load" "$(get '/p/6?_rsc=k1' -H 'RSC: 1' -H 'Next-Router-Prefetch: 1')" '^MISS 200 rsc visitor n=[0-9]+ release=main prefetch=1 '
expect "a segment prefetch is its own" "$(get '/p/6?_rsc=k1' -H 'RSC: 1' -H 'Next-Router-Prefetch: 1' -H 'Next-Router-Segment-Prefetch: /_tree')" '^MISS 200 rsc visitor .*segment=/_tree '
expect "another router state is its own" "$(get '/p/6?_rsc=k1' -H 'RSC: 1' -H 'Next-Router-State-Tree: %5B%22a%22%5D')" '^MISS 200 rsc visitor .*tree=%5B%22a%22%5D'
expect "and each is kept as itself" "$(get '/p/6?_rsc=k1' -H 'RSC: 1' -H 'Next-Router-Prefetch: 1')" '^HIT 200 rsc visitor .*prefetch=1 segment=- '

step "What else changes a visitor's page is in the key"
plain=$(get /u/ada)
expect "Save-Data: on gets its own page" "$(get /u/ada -H 'Save-Data: on')" '^MISS 200 html visitor .*data=saver'
expect "Save-Data: On is the same one" "$(get /u/ada -H 'Save-Data:  On ')" '^HIT 200 html visitor .*data=saver'
expect "no Save-Data is the first page" "$(get /u/ada)" "^HIT 200 html visitor n=$(drawn "$plain") .*data=full"
expect "WhatsApp's link preview gets its own page" "$(get /u/ada -A 'WhatsApp/2.23.20.0 A')" '^MISS 200 html visitor .*head=blocking'
expect "another preview bot shares it" "$(get /u/ada -A 'facebookexternalhit/1.1')" '^HIT 200 html visitor .*head=blocking'
expect "a browser still gets the browsers' page" "$(get /u/ada -A 'Mozilla/5.0 (Linux; Android 10) Chrome/131.0 Mobile Safari/537.36')" "^HIT 200 html visitor n=$(drawn "$plain") .*head=streamed"
get '/u/ada?fbclid=1' > /dev/null
expect "every query is its own page" "$(get '/u/ada?fbclid=2')" '^MISS 200 html visitor '

step "What is never kept"
for path in /login /c/unmarked; do
  get "$path" > /dev/null
  expect "an unmarked page, $path" "$(get "$path")" '^MISS 200 html visitor '
done
get /set-cookie > /dev/null
expect "a page that sets a cookie" "$(get /set-cookie)" '^MISS 200 html visitor '
for code in 404 500 302; do
  get "/status/$code" > /dev/null
  expect "a $code" "$(get "/status/$code")" "^MISS $code "
done
for path in /kratos/x /api/x /_next/x; do
  get "$path" > /dev/null
  expect "$path, even marked" "$(get "$path")" '^- 200 html visitor '
done
answer=$(curl -sS --max-time 5 -X POST -d x "http://127.0.0.1:$port/p/1")
expect "a POST goes to the web app" "$answer" '^html visitor n=[0-9]+ .*method=POST'
expect "a HEAD is answered from the kept page" "$(get /p/1 -I)" '^HIT 200 '

step "Streaming: a page that is drawn part by part arrives part by part"
read -r first_byte total < <(curl -sS --max-time 10 -o /dev/null -w '%{time_starttransfer} %{time_total}\n' "http://127.0.0.1:$port/slow")
awk -v f="$first_byte" -v t="$total" 'BEGIN { exit !(f < 1.0 && t >= 1.4) }' \
  && pass "a visitor's first part came after ${first_byte}s, the whole after ${total}s" \
  || fail "a visitor's streamed page was held back: first part ${first_byte}s, whole ${total}s"
expect "and it is kept whole" "$(get /slow)" '^HIT 200 html visitor .*part=1'
grep -qx 'part=2' "$work/body" && pass "with its last part" || fail "the kept page lost its last part"
read -r first_byte total < <(curl -sS --max-time 10 -o /dev/null -H 'Cookie: hn_session=alice' -w '%{time_starttransfer} %{time_total}\n' "http://127.0.0.1:$port/slow")
awk -v f="$first_byte" -v t="$total" 'BEGIN { exit !(f < 1.0 && t >= 1.4) }' \
  && pass "a member's first part came after ${first_byte}s" || fail "a member's streamed page was held back: ${first_byte}s"
big=$(get /big)
sum1=$(sha256sum < "$work/body")
big2=$(get /big)
sum2=$(sha256sum < "$work/body")
expect "a 300 kB page is kept" "$big2" "^HIT 200 html visitor n=$(drawn "$big") "
[[ $sum1 == "$sum2" && $(wc -c < "$work/body") -gt 300000 ]] && pass "whole" || fail "the kept 300 kB page differs from the one drawn"

step "A page that failed while it was drawn is never given to another visitor"
failed_page=$(get '/fail?x=1')
expect "the visitor it failed for gets it" "$failed_page" '^MISS 200 html visitor .* failed$'
sleep 0.3
expect "the next visitor gets a page drawn again" "$(get '/fail?x=1')" '^MISS 200 html visitor '
expect "and so does a page load for the same path" "$(get '/fail?_rsc=z' -H 'RSC: 1')" '^MISS 200 rsc visitor '
forget=$(in_proxy wget -q -S -O /dev/null http://127.0.0.1:8081/pages/forget 2>&1 | sed -n 's/^ *HTTP\/1.1 //p' || true)
expect "forgetting needs a POST" "${forget:-405}" '^405'

step "Which copy serves is in the key, and a deploy's new set forgets every page"
kept=$(get /hashtag/naija)
in_proxy touch /run/heynaija-proxy/standin
expect "the stand-in's visitors get the stand-in's page, not the main copy's" "$(get /hashtag/naija)" '^MISS 200 html visitor .*release=standin'
in_proxy rm -f /run/heynaija-proxy/standin
expect "back on the main copy, its kept page" "$(get /hashtag/naija)" "^HIT 200 html visitor n=$(drawn "$kept") .*release=main"
new_set
expect "after a new set, the page is drawn again" "$(get /hashtag/naija)" '^MISS 200 html visitor .*release=main'
expect "and kept again" "$(get /hashtag/naija)" '^HIT 200 html visitor '
code=$(in_proxy wget -q -S -O /dev/null http://127.0.0.1:8080/pages/new-set 2>&1 | sed -n 's/^ *HTTP\/1.1 //p' || true)
expect "a new set needs a POST" "${code:-405}" '^405'

step "The brake: while /run/heynaija-proxy/no-kept-pages is there, nothing is kept or given out"
expect "a page is kept" "$(get /hashtag/naija)" '^HIT 200 html visitor '
in_proxy touch /run/heynaija-proxy/no-kept-pages
braked=$(get /hashtag/naija)
expect "with the brake on, the visitor's page is drawn for them" "$braked" '^- 200 html visitor '
expect "every time" "$(get /hashtag/naija)" "^- 200 html visitor n=$(($(drawn "$braked") + 1)) "
in_proxy rm -f /run/heynaija-proxy/no-kept-pages
expect "with the brake off, the page kept before is given out again" "$(get /hashtag/naija)" '^HIT 200 html visitor '

step "Kept for 30 seconds, then drawn once for everyone"
get '/?wait=600' > /dev/null
kept=$(get '/?wait=600')
expect "the home page is kept" "$kept" '^HIT 200 html visitor '
# A page nobody asks for in 30 seconds is removed, so a visitor comes at 25 seconds.
echo "waiting 31 seconds"
sleep 25
expect "still kept after 25 seconds" "$(get '/?wait=600')" "^HIT 200 html visitor n=$(drawn "$kept") "
sleep 6
# Twenty visitors at once once it is out of date: one asks the web app again (0.6 s),
# the others get the kept page meanwhile.
for ((i = 0; i < 20; i++)); do
  curl -sS --max-time 10 -D "$work/h$i" -o "$work/b$i" "http://127.0.0.1:$port/?wait=600" &
done
wait
refreshed=0 stale=0 seen=''
for ((i = 0; i < 20; i++)); do
  status=$(tr -d '\r' < "$work/h$i" | sed -n 's/^[Xx]-[Hh][Ee][Yy][Nn][Aa][Ii][Jj][Aa]-[Cc][Aa][Cc][Hh][Ee]: *//p')
  seen+=" $status"
  case $status in
    EXPIRED) refreshed=$((refreshed + 1)) ;;
    UPDATING) stale=$((stale + 1)) ;;
  esac
done
((refreshed == 1 && stale == 19)) && pass "one drew it again, 19 got the kept page meanwhile" || fail "out of date, the twenty got:$seen"
expect "after that, the new page is kept" "$(get '/?wait=600')" '^HIT 200 html visitor '
[[ $(drawn "$(get '/?wait=600')") != "$(drawn "$kept")" ]] && pass "and it is a new one" || fail "the page was not drawn again after 30 seconds"

step "The proxy still counts its requests, kept pages too"
counts=$(in_proxy wget -q -O - http://127.0.0.1:8081/counts)
web_requests=$(sed -n 's/.*"web":{"requests":\([0-9]*\).*/\1/p' <<< "$counts")
((web_requests > 100)) && pass "$web_requests web requests counted" || fail "the counts look wrong: $counts"
errors=$(docker logs "$project-proxy" 2>&1 | tail -n +"$((logs_from + 1))" | grep -E '\[(error|crit|alert|emerg)\]' || true)
[[ -z $errors ]] && pass "the proxy logged no error" || fail "the proxy logged errors: $(head -5 <<< "$errors")"

echo
if ((failed)); then
  echo "page-cache test FAILED"
  exit 1
fi
echo "page-cache ok"
