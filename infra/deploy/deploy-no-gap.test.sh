#!/usr/bin/env bash
# Deploys with no failed request (docs/adr/0041): the real deploy.sh, compose.yml and
# proxy container, deploying two releases in turn, ten times, while requests are sent
# all through: pages, API reads and writes, slow requests and long-polls. None may fail,
# and neither app may close an idle connection the proxy keeps: the proxy closes it first.
# Visitors' pages are kept by the proxy for 30 seconds (docs/adr/0043): no request may
# get a page drawn by a copy older than one that already answered an earlier request,
# a member never gets a kept page, and a visitor never gets a member's.
# The status container runs too (docs/adr/0042), as on the servers, and reports to a
# stand-in for the status page's Worker: every report must be signed right, and each
# deploy step must reach it within 2 seconds.
# The web app and the API are stand-ins that start, answer and stop as the real ones
# do (a page asks the API through the proxy; on SIGTERM the API answers its long-polls
# at once and finishes the requests under way, as apps/api/src/shutdown.ts does).
# Postgres, Kratos and the migrations are stand-ins that only start and stop.
# Needs Docker, bash 4 or newer, git and curl; about four minutes.
# CI runs it when what it covers changes (.github/workflows/deploy-no-gap.yml).
# On a Mac, from a Linux container that uses the Mac's Docker, on its network (the
# ports are published on its 127.0.0.1), with a folder Docker can mount at the same path:
#   docker run --rm --network host -v /var/run/docker.sock:/var/run/docker.sock -v "$PWD:$PWD" -w "$PWD" \
#     -e TMPDIR="$PWD/.deploy-no-gap-test" docker:cli sh -c \
#     'apk add -q bash git curl coreutils && mkdir -p "$TMPDIR" && bash infra/deploy/deploy-no-gap.test.sh'
# FROM=<folder> first deploys the release in that folder (its infra/deploy, infra/kratos
# and infra/postgres), one from before the proxy container, then this one: the first
# deploy with the proxy. At the end it rolls back to it. Requests may fail during those
# two; the run says how many. For example, from the repository:
#   mkdir /tmp/before && git archive <commit before the proxy> infra | tar -x -C /tmp/before
set -euo pipefail
repo_root=$(cd "$(dirname "$0")/../.." && pwd)
work=$(mktemp -d)
project=deploy-no-gap-test
web_port=39180 api_port=39181
deploys=${DEPLOYS:-10}
real_docker=$(command -v docker)

server="$work/server/infra/deploy"
# Everything of the test project's, by compose's labels: the release from before
# the proxy does not name the proxy's volume, so `down -v` alone can leave it, and
# a run that was stopped can leave containers.
tidy() {
  "$real_docker" rm -f "$project-load" > /dev/null 2>&1 || true
  "$real_docker" ps -aq --filter "label=com.docker.compose.project=$project" | xargs -r "$real_docker" rm -f > /dev/null 2>&1 || true
  "$real_docker" volume ls -q --filter "label=com.docker.compose.project=$project" | xargs -r "$real_docker" volume rm -f > /dev/null 2>&1 || true
  "$real_docker" network ls -q --filter "label=com.docker.compose.project=$project" | xargs -r "$real_docker" network rm > /dev/null 2>&1 || true
}
cleanup() {
  (cd "$server" 2> /dev/null && docker compose --profile standin down -v --remove-orphans > /dev/null 2>&1) || true
  tidy
  "$real_docker" image ls --format '{{.Repository}}:{{.Tag}}' | grep "^$project-" | xargs -r "$real_docker" image rm > /dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT
tidy

step() { echo; echo "=== $*"; }
fail() { echo "FAIL: $*" >&2; exit 1; }
pass() { echo "PASS: $*"; }

# deploy.sh tidies the server's images as it goes: here that would be every unused
# image on the machine running the test, so only those two commands are left out.
mkdir -p "$work/bin"
cat > "$work/bin/docker" <<SH
#!/usr/bin/env bash
case "\$1 \${2:-}" in 'image prune'|'image rm') exit 0 ;; esac
exec "$real_docker" "\$@"
SH
chmod +x "$work/bin/docker"
export PATH="$work/bin:$PATH"

# --- The stand-ins for the web app and the API ------------------------------------------
mkdir -p "$work/app" "$work/load"
cat > "$work/app/app.mjs" <<'JS'
// The web app (ROLE=web, port 3000) or the API (ROLE=api, port 4000), standing in.
import http from 'node:http'
const { ROLE: role, STANDIN_RELEASE: release, API_INTERNAL_URL: api } = process.env
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const polls = new Set()
// When this copy started: every page says, so the requests can tell copies apart.
const started = String(Date.now())
// Idle connections this process closed itself; every answer says how many.
let closedIdle = 0
const server = http.createServer(async (req, res) => {
  const path = new URL(req.url, 'http://x').pathname
  res.setHeader('x-closed-idle', String(closedIdle))
  try {
    if (path === '/healthz') return res.end('ok')
    if (path.endsWith('/poll')) {
      // A long-poll, answered at once when the process stops (drainRequests).
      const answer = () => { polls.delete(answer); clearTimeout(timer); res.end(`${release} poll`) }
      const timer = setTimeout(answer, 3000)
      polls.add(answer)
      return
    }
    if (path.endsWith('/slow')) await sleep(800)
    if (req.method === 'POST') {
      let bytes = 0
      for await (const chunk of req) bytes += chunk.length
      return res.end(`${release} ${bytes}`)
    }
    if (role === 'web' && !path.endsWith('/slow')) {
      // A page asks the API, as the web app's server-rendered pages do. Like the web
      // app, it marks a page drawn for a visitor (no session cookie) as one the proxy
      // may keep (apps/web/lib/page-cache.ts).
      const member = /(?:^|;\s*)hn_session=/.test(req.headers.cookie ?? '')
      if (!member) res.setHeader('x-heynaija-cacheable', 'signed-out')
      res.setHeader('x-drawn-for', member ? 'member' : 'visitor')
      res.setHeader('x-started', started)
      const r = await fetch(`${api}/v1/release`)
      res.statusCode = r.ok ? 200 : 502
      return res.end(`${release} api ${await r.text()}`)
    }
    res.end(release)
  } catch (err) {
    res.statusCode = 500
    res.end(`${release} ${err.cause?.code ?? err.message}`)
  }
})
// Idle connections stay open as long as in the real apps: the web app's as long as
// compose.yml's KEEP_ALIVE_TIMEOUT says (Next.js's standalone server reads it the same
// way), the API's 72 s (Fastify's). Node.js closes one that idles longer itself.
const keepAlive = Number.parseInt(process.env.KEEP_ALIVE_TIMEOUT, 10)
server.keepAliveTimeout = role === 'api' ? 72_000 : keepAlive > 0 ? keepAlive : 5000
server.on('timeout', (socket) => { closedIdle++; socket.destroy() })
// Node loading the real app's code takes 1.4 to 1.8 s (docs/adr/0036).
setTimeout(() => server.listen(role === 'web' ? 3000 : 4000), 1500)
process.on('SIGTERM', () => {
  for (const answer of polls) answer()
  server.close(() => process.exit(0))
  setInterval(() => server.closeIdleConnections(), 50)
  setTimeout(() => process.exit(1), 8000).unref()
})
JS
cat > "$work/app/Dockerfile" <<'DOCKERFILE'
FROM node:24-alpine
COPY app.mjs /app.mjs
ARG ROLE
ARG RELEASE
ENV ROLE=$ROLE STANDIN_RELEASE=$RELEASE
CMD ["node", "/app.mjs"]
DOCKERFILE

# The requests: loops that each send one request after another, through the ports the
# server's nginx uses. On SIGTERM they finish the requests under way and report.
cat > "$work/load/load.mjs" <<'JS'
const { WEB: web, API: api } = process.env
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const member = { headers: { cookie: 'hn_session=test-member' } }
const kinds = [
  ['page', 6, () => fetch(`${web}/`, member)],
  ['visitor page', 4, () => fetch(`${web}/`)],
  ['slow page', 2, () => fetch(`${web}/slow`)],
  ['api read', 6, () => fetch(`${api}/v1/release`)],
  ['api write', 4, () => fetch(`${api}/v1/posts`, { method: 'POST', body: 'x'.repeat(2000) })],
  ['api slow', 3, () => fetch(`${api}/v1/slow`)],
  ['long-poll', 4, () => fetch(`${api}/v1/games/poll`)],
]
let stopping = false, sent = 0, closedIdle = 0
const failures = [], releases = {}
// Every page answered: when it was asked for and answered, the copy that drew it, for
// whom, and whether the proxy gave out a kept copy.
const pages = []
async function loop(name, send) {
  while (!stopping) {
    let failure
    try {
      const sentAt = performance.now()
      const r = await send()
      const text = await r.text()
      closedIdle = Math.max(closedIdle, Number(r.headers.get('x-closed-idle') ?? 0))
      if (r.ok) releases[text.split(' ')[0]] = (releases[text.split(' ')[0]] ?? 0) + 1
      else failure = `${r.status} ${text.slice(0, 100)}`
      if (r.ok && name.endsWith('page') && r.headers.has('x-started')) {
        pages.push({
          name, sentAt, answeredAt: performance.now(), started: Number(r.headers.get('x-started')),
          drawnFor: r.headers.get('x-drawn-for'), cache: r.headers.get('x-heynaija-cache'),
        })
      }
    } catch (err) {
      failure = `${err.cause?.code ?? err.message}`
    }
    sent++
    if (failure) failures.push(`${new Date().toISOString()} ${name}: ${failure}`)
    await sleep(40)
  }
}
const loops = kinds.flatMap(([name, n, send]) => Array.from({ length: n }, () => loop(name, send)))
// Pages that went back: drawn by a copy that started before the copy that drew a page
// already answered when this one was asked for. The proxy picks the copy as each request
// arrives and only ever moves to a newer one, so with nothing kept this cannot happen;
// a kept page from the copy before would.
function wentBack() {
  const answered = [...pages].sort((x, y) => x.answeredAt - y.answeredAt)
  let newest = 0, i = 0, back = []
  for (const p of [...pages].sort((x, y) => x.sentAt - y.sentAt)) {
    while (i < answered.length && answered[i].answeredAt < p.sentAt) newest = Math.max(newest, answered[i++].started)
    if (p.started < newest) back.push(`${p.name} ${p.cache ?? '-'} drawn by the copy started ${p.started}, after one started ${newest} had answered`)
  }
  return back
}
process.on('SIGTERM', async () => {
  stopping = true
  await Promise.all(loops)
  const visitors = pages.filter((p) => p.name === 'visitor page')
  const members = pages.filter((p) => p.name === 'page')
  const back = wentBack()
  console.log(`requests ${sent}`)
  console.log(`failed ${failures.length}`)
  console.log(`closed idle ${closedIdle}`)
  console.log(`visitor pages ${visitors.length}, kept ${visitors.filter((p) => p.cache === 'HIT' || p.cache === 'UPDATING').length}`)
  console.log(`member pages ${members.length}, kept ${members.filter((p) => p.cache).length}`)
  console.log(`drawn for someone else ${pages.filter((p) => p.drawnFor !== (p.name === 'page' ? 'member' : 'visitor')).length}`)
  console.log(`went back ${back.length}`)
  for (const b of back.slice(0, 10)) console.log(`back ${b}`)
  console.log(`releases ${Object.entries(releases).map(([k, v]) => `${k}=${v}`).join(' ')}`)
  for (const f of failures.slice(0, 30)) console.log(`failure ${f}`)
  process.exit(0)
})
JS
printf 'FROM node:24-alpine\nCOPY load.mjs /load.mjs\nCMD ["node", "/load.mjs"]\n' > "$work/load/Dockerfile"
docker build -q -t "$project-load" "$work/load" > /dev/null

load_start() {
  docker run -d --name "$project-load" --network host \
    -e "WEB=http://127.0.0.1:$web_port" -e "API=http://127.0.0.1:$api_port" "$project-load" > /dev/null
  sleep 3
}
# Stops the requests and prints what they found; `failed N` is the line to check.
load_stop() {
  docker stop -t 30 "$project-load" > /dev/null
  docker logs "$project-load"
  docker rm "$project-load" > /dev/null
}

# --- The releases: a Git history as the server sees it -------------------------------------
seed="$work/seed"
mkdir -p "$seed/infra"
git init --quiet --initial-branch=main "$seed"
git -C "$seed" config user.name 'No-gap test'
git -C "$seed" config user.email 'no-gap-test@example.invalid'
release() {
  local name=$1
  # nginx-check.sh compares the server's nginx site with the template: no nginx here.
  printf '#!/usr/bin/env bash\nexit 0\n' > "$seed/infra/deploy/nginx-check.sh"
  rm -f "$seed/infra/deploy/.env"
  printf '%s\n' "$name" > "$seed/release.txt"
  git -C "$seed" add -A
  git -C "$seed" commit --quiet -m "$name"
  git -C "$seed" rev-parse HEAD
}
if [[ -n ${FROM:-} ]]; then
  cp -R "$FROM/infra/deploy" "$FROM/infra/kratos" "$FROM/infra/postgres" "$seed/infra/"
  before=$(release before)
  rm -rf "$seed/infra/deploy" "$seed/infra/kratos" "$seed/infra/postgres"
fi
cp -R "$repo_root/infra/deploy" "$repo_root/infra/kratos" "$repo_root/infra/postgres" "$seed/infra/"
a=$(release a)
b=$(release b)
git init --quiet --bare --initial-branch=main "$work/origin.git"
git -C "$seed" push --quiet "$work/origin.git" main
git clone --quiet --branch main "$work/origin.git" "$work/server"

# Each release's images: the stand-ins, tagged as deploy.sh names them.
for ref in ${before:-} "$a" "$b"; do
  for app in api web; do
    docker build -q --build-arg "ROLE=$app" --build-arg "RELEASE=$ref" -t "$project-$app:$ref" "$work/app" > /dev/null
  done
  docker pull -q alpine:3 > /dev/null
  docker tag alpine:3 "$project-kratos:$(git -C "$seed" rev-parse "$ref:infra/kratos")"
  docker tag alpine:3 "$project-postgres:$(git -C "$seed" rev-parse "$ref:infra/postgres")"
done
# The proxy's image is nginx's own. When it is missing, deploy.sh pulls it with the
# web app's and the API's images, which here exist only on this machine.
proxy_image=$(sed -n '/^  proxy:$/,/^  [^ ]/s/^    image: *//p' "$repo_root/infra/deploy/compose.yml")
[[ -n $proxy_image ]] || fail "compose.yml names no image for the proxy"
docker pull -q "$proxy_image" > /dev/null

# The status container's image is Node.js's own, pulled the same way. Its reports go to
# a stand-in for the status page's Worker, on the compose network, which checks each one
# with status/sign.mjs as the Worker does and keeps what the test looks at.
status_image=$(sed -n '/^  status:$/,/^  [^ ]/s/^    image: *//p' "$repo_root/infra/deploy/compose.yml")
[[ -n $status_image ]] || fail "compose.yml names no image for the status container"
docker pull -q "$status_image" > /dev/null
status_key=$(od -An -tx1 -N32 /dev/urandom | tr -d ' \n')
mkdir -p "$work/worker"
cp "$repo_root/infra/deploy/status/sign.mjs" "$work/worker/sign.mjs"
cat > "$work/worker/worker.mjs" <<'JS'
import { createServer } from 'node:http'
import { check } from './sign.mjs'
const keys = { [process.env.SERVER]: process.env.KEY }
let lastSeq
let reports = 0
let standin = 0
const refused = []
// Each deploy seen, by its start: when each step was first received, and its requests.
const deploys = new Map()
function take(r, receivedAt) {
  reports++
  if (r.serving === 'standin') standin++
  const d = r.deploy
  if (!d) return
  const key = `${d.release} ${d.startedAt}`
  if (!deploys.has(key)) deploys.set(key, { release: d.release, startedAt: d.startedAt, steps: new Map() })
  const seen = deploys.get(key)
  for (const { step, at } of d.steps) if (!seen.steps.has(step)) seen.steps.set(step, receivedAt - at)
  seen.ok = d.ok
  seen.requests = d.requests
}
// One `name value` per line, for the test's grep: the deploys that started after `since`.
function summary(since) {
  const list = [...deploys.values()].filter((d) => d.startedAt >= since)
  const late = []
  let slowest = 0
  for (const d of list) {
    for (const [step, ms] of d.steps) {
      slowest = Math.max(slowest, ms)
      if (ms > 2000) late.push(`late ${d.release.slice(0, 7)} ${step} ${ms} ms`)
    }
  }
  const counted = list.filter((d) => d.ok === true && d.requests && d.requests.answered !== null)
  return [
    `reports ${reports}`,
    `refused ${refused.length}${refused.length ? ` (${[...new Set(refused)].join(', ')})` : ''}`,
    `standin ${standin}`,
    `deploys ${list.length}`,
    `done ${list.filter((d) => d.ok === true).length}`,
    `slowest ${slowest}`,
    `counted ${counted.length}`,
    `answered-least ${counted.length ? Math.min(...counted.map((d) => d.requests.answered)) : 0}`,
    `failed-most ${counted.length ? Math.max(...counted.map((d) => d.requests.failed)) : 0}`,
    ...late,
  ].join('\n') + '\n'
}
createServer((req, res) => {
  const chunks = []
  req.on('data', (c) => chunks.push(c))
  req.on('end', async () => {
    const body = Buffer.concat(chunks).toString('utf8')
    const url = new URL(req.url, 'http://x')
    if (req.method === 'POST' && url.pathname === '/report') {
      const receivedAt = Date.now()
      const result = await check({ headers: new Headers(req.headers), body, keys, lastSeq, now: Math.floor(receivedAt / 1000) })
      if (!result.ok) {
        refused.push(result.reason)
        res.statusCode = 401
        return res.end()
      }
      lastSeq = result.seq
      take(JSON.parse(body), receivedAt)
      return res.end()
    }
    if (url.pathname === '/summary') return res.end(summary(Number(url.searchParams.get('since') || 0)))
    res.statusCode = 404
    res.end()
  })
}).listen(8787)
JS
printf 'FROM %s\nCOPY sign.mjs worker.mjs /worker/\nCMD ["node", "/worker/worker.mjs"]\n' "$status_image" > "$work/worker/Dockerfile"
docker build -q -t "$project-worker" "$work/worker" > /dev/null

cat > "$work/stand-ins.yml" <<'YAML'
services:
  postgres:
    image: alpine:3
    command: ["sleep", "infinity"]
    healthcheck: {test: ["CMD", "true"], interval: 1s}
  kratos:
    image: alpine:3
    command: ["sleep", "infinity"]
    healthcheck: {test: ["CMD", "true"], interval: 1s}
  migrate: &oneoff
    image: alpine:3
    command: ["true"]
  kratos-migrate: *oneoff
YAML
cat >> "$work/stand-ins.yml" <<YAML
  status-worker:
    image: $project-worker
    environment: {SERVER: $project, KEY: $status_key}
YAML
cat > "$server/.env" <<ENV
COMPOSE_PROJECT_NAME=$project
COMPOSE_FILE=compose.yml:$work/stand-ins.yml
IMAGE_PREFIX=$project
DEPLOY_BRANCH=main
WEB_PORT=$web_port
API_PORT=$api_port
POSTGRES_PASSWORD=test-only
REDIS_PASSWORD=test-only
KRATOS_SECRETS_CIPHER=test-only-test-only-test-only-32
KRATOS_SECRETS_COOKIE=test-only-test-only-test-only-32
KRATOS_WEBHOOK_SECRET=test-only-test-only-test-only-32
SITE_URL=https://test.invalid
SMTP_CONNECTION_URI=smtp://mail.invalid:25/
SMTP_FROM_ADDRESS=test@test.invalid
S3_ENDPOINT=https://s3.invalid
S3_ACCESS_KEY_ID=test-only
S3_SECRET_ACCESS_KEY=test-only
S3_MEDIA_BUCKET=media
S3_UPLOADS_BUCKET=uploads
COMPOSE_PROFILES=status
STATUS_URL=http://status-worker:8787/report
STATUS_KEY=$status_key
ENV

deploy() {
  local started
  started=$(date +%s)
  bash "$server/deploy.sh" "$1" > "$work/deploy.log" 2>&1 || { cat "$work/deploy.log"; fail "deploying $1 failed"; }
  echo "deployed ${1:0:7} in $(($(date +%s) - started)) s"
}
# The release that answers on the API's port, and on the web app's (whose page asks the API).
serves() {
  [[ $(curl -fsS --max-time 5 "http://127.0.0.1:$api_port/v1/release") == "$1" ]] \
    && [[ $(curl -fsS --max-time 5 "http://127.0.0.1:$web_port/") == "$1 api $1" ]]
}
proxy_id() { (cd "$server" && docker compose ps -q proxy); }
status_id() { (cd "$server" && docker compose ps -q status); }

if [[ -n ${before:-} ]]; then
  step "A release from before the proxy, then the first deploy with it, under requests"
  deploy "$before"
  serves "$before" || fail "the release from before the proxy does not answer"
  load_start
  deploy "$a"
  load_stop | tee "$work/first.out"
  serves "$a" || fail "the first deploy with the proxy does not answer"
  pass "first deploy with the proxy: $(grep '^failed ' "$work/first.out") requests failed"
else
  step "The first deploy, on an empty server"
  deploy "$a"
  serves "$a" || fail "release a does not answer after the first deploy"
fi
proxy=$(proxy_id)
agent=$(status_id)
[[ -n $agent ]] || fail "the status container is not running after the first deploy"

step "$deploys deploys in a row, under requests"
loop_started=$(($(date +%s) * 1000))
load_start
ref=$a
for ((i = 1; i <= deploys; i++)); do
  if [[ $ref == "$a" ]]; then ref=$b; else ref=$a; fi
  deploy "$ref"
  serves "$ref" || fail "deploy $i: release ${ref:0:7} does not answer"
  [[ $(proxy_id) == "$proxy" ]] || fail "deploy $i replaced the proxy"
  [[ -z $(cd "$server" && docker compose ps -aq api-standin web-standin) ]] || fail "deploy $i left a stand-in"
  sleep 2
done
load_stop | tee "$work/load.out"
grep -qx 'failed 0' "$work/load.out" || fail "requests failed during the deploys (above)"
requests=$(sed -n 's/^requests //p' "$work/load.out")
((requests > 1000)) || fail "too few requests were sent to tell: $requests"
grep -q "^releases .*${a}=.*${b}=\|^releases .*${b}=.*${a}=" "$work/load.out" || fail "the requests did not reach both releases"
pass "$deploys deploys, $requests requests, none failed"
# Visitors' pages kept by the proxy (docs/adr/0043): many given out, none to a member,
# none drawn for someone else, and none from a copy older than one already seen.
grep -qx 'member pages [0-9]*, kept 0' "$work/load.out" || fail "a member got a page the proxy kept"
grep -qx 'drawn for someone else 0' "$work/load.out" || fail "a page drawn for a member went to a visitor, or the other way round"
grep -qx 'went back 0' "$work/load.out" || fail "a page came from an older copy after a newer one had answered (above)"
visitor_line=$(grep '^visitor pages ' "$work/load.out")
[[ $visitor_line =~ ^visitor\ pages\ ([0-9]+),\ kept\ ([0-9]+)$ ]] && ((BASH_REMATCH[2] * 2 > BASH_REMATCH[1])) \
  || fail "the proxy kept too few visitors' pages: $visitor_line"
pass "pages: $visitor_line; members' never kept, none went back to an older copy"
# An idle connection the web app or the API closes itself is one the proxy may send a
# request on just then: a reset, and a POST fails (ADR 0041, decision 7). The proxy
# lets go of idle connections first.
grep -qx 'closed idle 0' "$work/load.out" || fail "the web app or the API closed idle connections the proxy kept (above)"
pass "the proxy closed every idle connection itself"

# The status container: every report signed right, every step of every deploy at the
# Worker within 2 seconds, the stand-in seen serving, and each deploy's requests counted
# by the proxy with none failed, as the requests themselves found.
summary=$(docker exec "$(cd "$server" && docker compose ps -q status-worker)" wget -q -O - "http://127.0.0.1:8787/summary?since=$loop_started")
echo "$summary"
grep -qx 'refused 0' <<< "$summary" || fail "the stand-in Worker refused reports"
grep -qx "deploys $deploys" <<< "$summary" && grep -qx "done $deploys" <<< "$summary" && grep -qx "counted $deploys" <<< "$summary" \
  || fail "the stand-in Worker did not see each of the $deploys deploys through to done, with its requests"
! grep -q '^late ' <<< "$summary" || fail "deploy steps reached the stand-in Worker more than 2 seconds late"
(($(sed -n 's/^standin //p' <<< "$summary") > 0)) || fail "no report said the stand-in copy was serving"
(($(sed -n 's/^answered-least //p' <<< "$summary") > 0)) || fail "a deploy's requests were not counted"
grep -qx 'failed-most 0' <<< "$summary" || fail "the proxy counted failed requests during a deploy"
# Never replaced (its files did not change), never restarted, never out of memory.
[[ $(status_id) == "$agent" ]] || fail "a deploy replaced the status container"
[[ $(docker inspect -f '{{.RestartCount}} {{.State.OOMKilled}} {{.State.Health.Status}}' "$agent") == '0 false healthy' ]] \
  || fail "the status container restarted or is not healthy: $(docker inspect -f '{{.RestartCount}} {{.State.OOMKilled}} {{.State.Health.Status}}' "$agent")"
# The proxy logged nothing about the status container's port.
! docker logs "$proxy" 2>&1 | grep -q ':8081' || fail "the proxy logged errors for the status container's requests: $(docker logs "$proxy" 2>&1 | grep ':8081' | head -5)"
pass "status reports: $(sed -n 's/^reports //p' <<< "$summary") signed, steps at most $(sed -n 's/^slowest //p' <<< "$summary") ms late, agent using $(docker stats --no-stream --format '{{.MemUsage}}' "$agent" | cut -d/ -f1)"

if [[ -n ${before:-} ]]; then
  step "Back to the release from before the proxy, under requests"
  load_start
  deploy "$before"
  load_stop | tee "$work/rollback.out"
  serves "$before" || fail "the release from before the proxy does not answer after the rollback"
  [[ -z $(docker ps -q --filter "label=com.docker.compose.project=$project" --filter label=com.docker.compose.service=proxy) ]] \
    || fail "the proxy is still running after the rollback"
  pass "rollback to before the proxy: $(grep '^failed ' "$work/rollback.out") requests failed"
fi
echo
echo "deploy-no-gap ok"
