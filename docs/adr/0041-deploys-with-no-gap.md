# ADR 0041 — Deploys with no gap: a proxy container and a stand-in copy

**Date:** 7 December 2026 · **Status:** Proposed · **Roadmap:** `deployment` ·
**Related:** [ADR 0034](0034-nginx-sends-the-api-its-requests.md) (the API's port),
[ADR 0036](0036-one-api-process-runs-the-jobs.md) (one process runs the jobs, clean stops),
[ADR 0039](0039-several-api-processes.md) (connections),
[deployment/staging.md](../deployment/staging.md#day-to-day), scaling plan (stage 2, PR 6)

## Context

A deploy still failed requests after ADR 0036 and #242. On production on 5
December 2026, the API was down for 2.1 seconds and the web app for 0.8, and nginx
answered 502 eight times (all to Meta's crawler). Compose replaces a container by
stopping the old one and then starting the new one, and Node takes 1.4 to 1.8
seconds to load the API's code before it answers.

What any fix has to work with:

- **The server's nginx sends every request to two loopback ports:** the web app's
  (`WEB_PORT`, 3100) and the API's (`API_PORT`, 3101, ADR 0034). On staging that
  nginx is shared with Koinovera and Copyyt, and deploys never install or reload it:
  the deploy account has no sudo. So the switch from one copy to another has to
  happen behind those ports, inside our own containers.
- **The API's address is fixed in other places:** the web app's image is built
  with `http://api:4000`, and Kratos calls the API's webhooks at `api:4000`.
- **People run commands on the API's container by name:** twelve documented
  commands use `docker compose exec api` (invites, moderators, privacy requests),
  and the logs are `docker compose logs api`.

## Decision

1. **A proxy container holds both ports.** It is nginx 1.30 (the stock image), with
   its settings in `infra/deploy/proxy/nginx.conf`. It passes every request on
   unchanged: headers, bodies, and streamed pages as they are written, with the web
   app's `X-Accel-*` headers left for the server's nginx. It sets no limits or
   timeouts of its own that are tighter than the server's nginx. A deploy does not
   replace it, so the server's nginx never loses it.
2. **Two copies of the web app and the API.** The main copy (`web`, `api`) serves.
   The stand-in copy (`web-standin`, `api-standin`) has the same settings and runs
   only during a deploy. Its compose profile is never turned on, so compose starts or
   stops it only when a command names it.
3. **A file says which copy serves.** While `/run/heynaija-proxy/standin` exists (in
   the `proxy-state` volume), the proxy sends every request to the stand-in;
   otherwise to the main copy. nginx looks for the file on every request, so a
   switch needs no reload and closes no connection. The main copy is an nginx
   upstream that follows the container's address when it is replaced (`resolve`),
   and keeps connections to the web app and the API open, as the server's nginx
   does to the API (decision 7). The stand-in's address is looked up only when a
   request goes to it.
4. **A deploy, in order** (`deploy.sh`):
   1. Postgres and Redis, then the migrations, while the old release serves (as
      before).
   2. The new release as the stand-in. Once its web app and API both answer
      through the proxy, the proxy sends it every new request. After a one-second
      pause, for requests already on their way to the main copy, the main copy is
      replaced: compose stops the old one, which is sent nothing now and finishes
      what it has, and starts the new release.
   3. Once the new main copy answers through the proxy, the proxy sends it every new
      request. After the same pause, the stand-in is stopped, finishes what it has,
      and is removed.
   4. Everything else: Kratos if it changed, the video worker.
5. **The web app and Kratos reach the API through the proxy** (`proxy:4000`), so
   their calls reach the copy that serves: the web app's `API_INTERNAL_URL` in
   `compose.yml` and in the `Dockerfile`, and Kratos's four webhook addresses.
6. **When something fails, the copy that was serving goes on serving.**
   - A stand-in that does not start, or does not answer through the proxy, is
     removed. The main copy goes on serving, and the deploy fails.
   - A main copy that does not start leaves the stand-in serving, and the deploy
     fails. The next deploy keeps the stand-in serving while it replaces the main
     copy.
   - A `proxy/nginx.conf` with a mistake fails the deploy before anything changes
     (`nginx -t`). A changed one is loaded with a reload, only when it changed.
7. **The web app keeps an idle connection open longer than the proxy does,** as the
   API does. Added 8 December 2026, after the first staging test:
   - Since nginx 1.29.7, nginx keeps connections to every upstream open unless told
     otherwise, so the proxy kept idle connections to the web app for up to 60
     seconds. Node.js closes an idle connection after 5 seconds (6 with its own
     margin). When the proxy sent a request on a connection just as the web app
     closed it, the web app closed it with the request unread, and the proxy got a
     reset (`recv() failed (104: Connection reset by peer)`). nginx sends a GET again,
     so the member saw nothing, but a POST failed with 502. A busy web process closes
     late, so the busier the web app, the more often it happened.
   - The web app now keeps an idle connection for 72 seconds (`KEEP_ALIVE_TIMEOUT` in
     `compose.yml`, which Next.js's standalone server reads). That is above the
     proxy's 60, so the proxy always closes an idle connection first, as with the API
     (72 s, Fastify's). `proxy/nginx.conf` says so for the web app (`keepalive 64`,
     an empty `Connection` header) instead of leaving it to nginx's default. The web
     image's build fails if Next.js stops reading `KEEP_ALIVE_TIMEOUT` (`Dockerfile`).
   - The proxy closes a connection to the web app after 100 requests
     (`keepalive_requests`; nginx's default is 1,000). With the default, a web process
     ran out of heap in both 5-minute runs below, after about 4.5 minutes, while its
     connections carried hundreds of requests each. The other three processes stayed
     at about 300 MB. With 100, memory grew evenly over the 4 processes, and none ran
     out.
   - Measured locally with staging's web image and proxy settings: signed-out pages,
     API reads, and a POST to the web app every fourth page, for 5 minutes each.
     - Before, with 4 web processes: 92,236 requests, 8 resets, and 4 of 17,308
       POSTs failed with 502.
     - Before, with 1 web process: 48,008 requests, 1 reset, and 1 of 8,981 POSTs
       failed with 502.
     - In packet captures, every reset was a request sent on a connection the web
       app had answered on before, after it had been idle for several seconds (6.0 to
       6.2 in the clearest runs). None was on a new connection.
     - After, with 4 web processes: 75,332 requests and 14,107 POSTs. No reset, and
       none failed. In the packet capture, the web app closed no connection itself.
   - A new connection for each request (`Connection: close`, as nginx did before
     1.29.7) also stopped the resets, but it cost more. In four paired runs on the
     same load, the web app used 13% to 71% more CPU a page, and the median page
     took 21 to 98 ms longer. With `keepalive_requests 100`, the proxy opens one new
     connection per 100 requests instead.
   - `deploy-no-gap.test.sh` fails if the web app or the API closes an idle
     connection the proxy keeps.

### Why not the other ways

- **Blue and green, taking turns as the live copy** (`api-blue`, `api-green`; one
  switch a deploy). Every `docker compose exec api` and `logs api` would need
  the colour live that day, and so would `restore.sh` and the health check. A
  stand-in keeps every name and command as it was. It costs a second start of the
  new release (deploys take a few seconds longer) and a second hand-over of the job
  lock.
- **Switching with an nginx reload.** A reload closes the idle connections the
  server's nginx keeps open to the API's port. A POST sent on one at that moment
  fails: nginx sends again only requests that are safe to repeat. With the file,
  a deploy reloads nothing; only a changed `proxy/nginx.conf` is reloaded.
- **Switching in the server's nginx** (two upstreams): every deploy would need sudo,
  and on staging it would touch the nginx shared with Koinovera and Copyyt.
- **Two containers under one name** (`docker compose up --scale`): Docker's names
  give both addresses while one stops, so some of the web app's and Kratos's calls
  would reach the copy that is stopping.
- **HAProxy**, which can switch without a reload: its cache is too small for
  signed-out pages, which are kept in this proxy
  ([ADR 0043](0043-visitors-pages-kept-30-seconds.md)), and nginx is what we run
  already.

## Measured

`infra/deploy/deploy-no-gap.test.sh`, on this Mac, 7 December 2026: the real
`deploy.sh`, `compose.yml` and proxy, with stand-ins for the web app and the API that
take 1.5 seconds to start and stop as the real ones do (long-polls answered at once,
requests under way finished). Requests were sent all through, by 25 loops: pages
that ask the API, API reads and writes, slow requests and long-polls.

| What | Requests | Failed |
| --- | --- | --- |
| Ten deploys in a row, two releases in turn (13 to 14 s each) | 59,167 | **0** |
| The first deploy with the proxy, onto staging's current layout | 9,369 | 2,044, in about 2.7 s |
| A rollback to staging's current layout | 5,676 | 2,304, in about 3 s |

In the last two, failed requests came back at once and were sent again, so the
count is high for the time. The test's slow requests (0.8 s) lengthen the first
deploy's gap; the real API stops in under 0.1 second.

**On staging, 8 December 2026**, with the real web app and API:

- **The first deploy with the proxy** (GitHub's deploy of #263): the old web app and
  API stopped at 08:04:30.3 UTC, and the proxy was serving 1.0 second later. nginx
  logged no error for HeyNaija's ports; no visitor came in that second. Kratos
  restarted about ten seconds later.
- **Ten deploys in a row** (by hand, `deploy.sh` with two commits that hold the same
  code, so that every deploy replaced the main web app and API): 22 to 27 seconds
  each. Signed-out requests were sent all through from outside, through Cloudflare
  and the server's nginx, about 24 a second: pages, Discover and the feed. Of 7,728
  requests none failed, and nginx logged no error and no 5xx answer for HeyNaija.
- **Two connections reset by the web app** during the run, both GETs. The proxy sent
  each again, as nginx does for a GET, and it got a 200. Neither came at a switch:
  one as a deploy began, while the main copy served untouched, and one 29 seconds
  after the last deploy. A POST reset that way would fail.

Through the proxy, the API got the `Host`, `X-Real-IP` and `X-Forwarded-*` headers
as sent, a header with an underscore, a 3 MB body, and its 6 kB cookie came back
whole. A streamed page arrived part by part, with `X-Accel-Buffering: no` for the
server's nginx.

## Consequences

- **A deploy fails no request,** except when the release changes `infra/postgres`
  (Postgres restarts), Kratos's files or settings (Kratos restarts, and sign-in
  stops for a few seconds), or the proxy's own service in `compose.yml` (its image
  or ports: the proxy restarts, about a second). A change to `proxy/nginx.conf` alone
  is a reload.
- **The first deploy with this change** fails requests once, while the old web app
  and API let go of the ports and the proxy starts: 2.7 s in the test, and 1.0 s on
  staging, where the API stops in under 0.1 second. Kratos
  restarts in the same deploy, because its webhook addresses change.
- **Rolling back to a release from before this** removes the proxy first, and
  requests fail for a few seconds until that release's API and web app have
  started.
- **For about ten seconds of each deploy two copies run.** They need the memory of
  a second web app and API (they start small), and up to 48 more Postgres
  connections with `API_WORKERS=4`: about 140 of 200, under the health check's 160.
- **The job lock changes hands twice a deploy** (old main copy, stand-in, new main
  copy), so background jobs pause for about a second each time.
- **Deploys take a few seconds longer:** the new release starts twice. In the test, 13
  to 14 seconds, against 10 for the rollback with the old order.
- **The stand-in's logs go with it.** For the few seconds it serves, its requests
  are in `docker compose logs api-standin`, which is removed at the end of the
  deploy.
- **A deploy that stopped half way may leave the stand-in serving.** The site
  works; `docker compose ps api-standin` shows it. The next deploy puts the main
  copy back. `restore.sh` removes the stand-in before it restores, and sends
  requests to the main copy.
- **One more hop for every request,** inside the server: well under a millisecond,
  not measured on the servers.
- Scaling plan PR 7 caches signed-out pages in this proxy, and PR 9's app servers
  run one too.
