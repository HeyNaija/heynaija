# ADR 0034 — nginx sends `/api/v1` straight to the API

**Date:** 4 December 2026 · **Status:** Proposed. Built in PR #232, merged
4 December 2026; deploys do not install the nginx file (`install-nginx.sh` is run by
hand) · **Roadmap:** `deployment` ·
**Related:** [ADR 0002](0002-conventional-stack-with-kratos.md) ("One origin"),
[ADR 0028](0028-games.md) (Trivia and chess long-polls),
[deployment/staging.md](../deployment/staging.md), [deployment/production.md](../deployment/production.md),
[loadtest.md](../loadtest.md)

## Context

Until now every request for `/api/v1/*`, from browsers and from the iOS and Android
apps, went nginx → web app → API: nginx proxied everything but `/media/` to the web
app, and the web app's Next.js rewrite (`apps/web/next.config.ts`) proxied it on.

Next 16 proxies a rewrite with its bundled `httpxy`, whose agent holds at most **256
requests to the API per web process** and queues the rest. Production runs 4 web
processes, so 1,024 API calls could be in flight at once on the whole site; staging,
with one, 256. A 2,000-player Trivia round on the load-test server (4 December 2026)
hit that cap: 1,024 long-polls held every socket, about half the answers waited in
the web app until they timed out, and the API and Postgres sat nearly idle. Every
other API call on the site shares the same sockets, so a big round would also hold
back feeds and posting.

The owner chose between three fixes: nginx sending `/api/v1` to the API itself, a
route handler in the web app forwarding with `fetch`, or patching the bundled agent's
limit. They chose nginx.

## Decision

**In a deployment, nginx proxies `/api/v1/` to the API's `/v1/`**, as it already serves
`/media/` without the web app (`infra/deploy/nginx/heynaija.conf.template`):

- **The API's port is published on loopback**, like the web app's:
  `127.0.0.1:${API_PORT:-3101}` (`infra/deploy/compose.yml`). 3101 is free on both
  servers: Koinovera uses 3001, 8000 and 4433 on staging, and nothing else runs on
  production. Since [ADR 0041](0041-deploys-with-no-gap.md), HeyNaija's proxy
  container holds both ports and passes requests on to the API and the web app;
  nginx is unchanged.
- **An `upstream heynaija_api` with `keepalive 32`**, HTTP/1.1 and an empty
  `Connection` header, so nginx reuses connections to the API. The name starts with
  `heynaija_` because upstream names are shared by every site in one nginx.
- **The same headers as the other locations:** `Host` and `X-Forwarded-Host` are the
  site, plus `X-Forwarded-Proto`, `X-Forwarded-For` and `X-Real-IP`.
- **`proxy_read_timeout 60s`**, well above the longest request the API holds open:
  Trivia's and chess's long-polls, 25 s (`LONG_POLL_MS`).
- **JSON is gzipped over 1 kB**, as the web app's proxy did.
- **`/api/internal/livekit/webhook` is unchanged:** it still goes through the web app,
  limited to the LiveKit server's address.
- **The rewrite stays** for development and CI, which run no nginx.
- `deploy.sh` checks the API answers on its port after each deploy.

## What the API sees differently

Next's proxy set `Host` to the API's own address and `X-Forwarded-Host` to the site;
nginx sends the site in both. The API reads neither: of the request headers it reads
only `Origin` (the cross-site write check, compared with `WEB_PUBLIC_URL`, and passed on
unchanged by both proxies), `Cookie`, `Authorization`, `X-Real-IP` and content headers.
It sets no cookies and builds no URLs from the request.

nginx passes the path in normalised form (decoded, `..` and `//` resolved). No route
needs more: path parameters are IDs, slugs, handles, hashtags and base64url signatures.

## Security

- **X-Real-IP stays trustworthy.** The API rate-limits signed-out callers by it
  (`apps/api/src/rate-limit.ts`). nginx sets it on every request from
  `CF-Connecting-IP`, trusted only from Cloudflare, so a caller's own value never
  reaches the API.
- **Only nginx and the web app reach the API** (through the proxy container, since
  [ADR 0041](0041-deploys-with-no-gap.md)). Its port is bound to `127.0.0.1`, so
  the internet cannot reach it, and Docker's published ports skipping `ufw` does not
  matter. Processes on the server itself can reach it, as they could already reach
  the web app's port, which forwards whatever `X-Real-IP` it is given.
- **Only `/v1/` is exposed.** The API's other routes (`/healthz`, the Kratos
  webhooks under `/internal/kratos/`, which need the webhook secret, and LiveKit's,
  which checks its signature) are not under `/api/v1/`, so nginx never sends a
  visitor to them.

## Consequences

- **The 256-per-process cap is gone** for browsers and the apps. The web app's own
  server-side calls to the API go straight to `http://api:4000` as before (to
  `http://proxy:4000` since [ADR 0041](0041-deploys-with-no-gap.md)).
- **nginx's own limit is now the one that matters.** Ubuntu's default `nginx.conf`
  allows 768 connections per worker process, one process per core, and each request
  in flight to the API holds two: Cloudflare's and nginx's own. See "nginx's
  connection limit" in [production.md](../deployment/production.md#nginxs-connection-limit).
- **Order matters when deploying and rolling back.** The site file needs the API's
  port, so the release that publishes it is deployed before `install-nginx.sh` is
  run, and rolling back past that release needs the old site file first
  ([staging.md](../deployment/staging.md#the-api-straight-from-nginx)).
- **The load test now runs through nginx** (`loadtest/compose.loadtest.yml`), with
  Ubuntu's default limits, so it measures production's path.

## Measured

On the load-test server (4 December 2026; 8 cores, 4 web processes as in
production, the 1M-member database), one Trivia round of 10 questions of 20 s per
run, with the Trivia fix of the same day (PR #231) in every run. k6 went through
an nginx with production's proxy settings (`loadtest/compose.loadtest.yml`).

| Players | Path, nginx limit | Question shown late, avg / p95 | Answers taken | Requests failed | Answer request, avg / p95 | API CPU, avg / max | Postgres CPU, avg / max |
| --: | --- | --: | --: | --: | --: | --: | --: |
| 2,000 | web app's proxy (before) | 0.54 / 0.93 s | 51.35% | 9,739 of 64,231 | 4.86 / 10 s | 24 / 132% | 51 / 376% |
| 2,000 | nginx, 768 | 0.33 / 0.61 s | **100%** | 0 of 64,103 | 6 / 12 ms | 39 / 129% | 88 / 410% |
| 3,000 | nginx, 768 | 0.50 / 0.93 s | 99.85% | 63 of 96,123 | 66 / 335 ms | 46 / 180% | 94 / 413% |
| 4,000 | nginx, 768 | round never started | — | 9,517 of 67,765 | — | 20 / 99% | 56 / 342% |
| 4,000 | nginx, 4,096 | 0.67 / 1.26 s | **100%** | 0 of 128,094 | 0.73 / 2.49 s | 54 / 143% | 129 / 442% |

- **The web app is out of the way:** with nginx in front it used 0% CPU during every
  round, and nginx itself averaged 2 to 6% of a core.
- **nginx's default limit is the next cap:** 768 connections per worker, 8 workers.
  nginx spread connections evenly (at 2,000 players each worker held 481 to 512). At
  3,000 every worker reached 740 to 764 and nginx began closing idle connections to
  make room; at 4,000 it turned away 9,511 requests (`worker_connections are not
  enough`) and the host could not open the round. With 4,096 connections per worker
  and 16,384 open files, 4,000 players lost nothing.
- **The API is next:** at 4,000 players questions showed late by 1.26 s at p95, just
  over the 1 s target, and answers took up to 5.2 s when everyone answered at once.
  The API is one Node process, and peaked at 143% CPU; Postgres had cores to
  spare (its busiest statement, a player's view of the round, took 0.2 ms).
