# ADR 0042 — An infrastructure page: public, off our servers, fed by signed reports

**Date:** 8 December 2026 · **Status:** Accepted · **Roadmap:** `monitoring-alerts` ·
**Related:** [ADR 0037](0037-continuous-backup.md) (continuous backup),
[ADR 0038](0038-health-checks-and-alerts.md) (health checks and alerts),
[ADR 0041](0041-deploys-with-no-gap.md) (the proxy and the stand-in copy),
[deployment/staging.md](../deployment/staging.md) ("The status file", "The status page"),
[deployment/status-page.md](../deployment/status-page.md) (the Worker, and setting it up)

## Context

To see what a server runs, whether a deploy is going on and whether everything is
healthy, a person today looks in three places:

- GitHub Actions, for builds and deploys;
- `health-check.sh --show` on each server, over SSH;
- the emails `health-check.sh` sends when a problem starts and ends (ADR 0038).

No one place shows staging and production together. Nothing shows which copy serves
during a deploy (ADR 0041), page times, or CPU over time. The owner wanted one page in
the spirit of Argo CD, and one that members could also look at to see how HeyNaija
runs.

Argo CD itself does not fit:

- it watches Kubernetes, and we run Docker Compose on single servers;
- it runs inside what it watches, so it goes down with it;
- it cannot see the proxy's two copies, which are Compose services.

UptimeRobot already has a public status page (since 25 October 2026). It says whether
a few pages answer, and nothing about what runs behind them.

## Decision

Taken by the owner on 8 December 2026, from the plan's recommendations.

### The page

- **It looks like Argo CD's application tree,** in HeyNaija's colours. It reads left to
  right, the way a request travels: Cloudflare, nginx, the proxy, the main copy and
  the stand-in copy, then Kratos, Postgres, Redis and LiveKit (added 9 December 2026),
  then the backups and the video worker. Each box has a health mark and a release mark. Clicking one says what it
  does, in plain words.
- **It shows each blue/green deploy,** step by step, as it happens, and can replay the
  last one at its recorded pace.
- **It also shows** the builds and deploys in GitHub Actions, what is on staging and
  not yet on production, the backups, and the scaling plan's "Numbers to watch".

- **Sign-ups, for the owner only** (added 25 December 2026): how many members joined
  today and in the last 7 days, how many there are, and when the last one joined. The
  plan had left members' numbers to the moderation page, which has none. They come from
  the join dates HeyNaija already keeps, so nothing new is recorded about anyone, and
  only the totals leave the server. The public view does not have them.

### Two views

- **Public, at `status.heynaija.ng`,** for everyone. It shows the tree, health,
  releases, builds, "Coming next", the blue/green steps, and how fresh the backups
  are. Most of that is public already: the repository, its runs and its pull requests.
  It is built from an allow-list of fields, so a new field stays private until someone
  adds it.
- **Owner, at `ops.heynaija.ng`,** behind Cloudflare Access, for the email addresses
  the owner lists. It adds what would help an attacker: live load, page times, queue
  waits, database connections, disk fill, and the text of open problems. The Worker
  also checks Access's own token, so the owner data stays private if Access is ever
  switched off by mistake. Only a person gets it: the servers' service tokens can
  send reports and nothing else.
- **Not members only.** The sign-in cookie belongs to heynaija.ng alone, so
  `status.heynaija.ng` never gets it. A page inside the app would need Kratos, on our
  server, so it would go down with the server. The app links to the public page from
  About or Progress instead.

### Where it runs

On a Cloudflare Worker with a Durable Object, on Workers Paid ($5 a month), so it
still works when our servers do not. The page's files are static assets, which are
free. Visitors' requests for data are cached for 10 seconds, and one rate-limiting
rule stops a single address from running up the bill.

### How the data gets there

Nothing new listens on any server. Each server sends out, over HTTPS:

1. **The status file.** `health-check.sh --status` writes `.health-state/status.json`
   every minute, from cron: every check `--show` prints, with its level, sentence and
   number; each service's state, image, CPU and memory; the last five releases; the
   problems emailed and not over yet; and the continuous backup's summary, which
   `continuous-backup.sh` keeps after each nightly run. It emails nothing and changes
   nothing the checks remember.
2. **The `status` container** reads that file every 10 seconds, with the server's load
   from `/proc`, which copy serves, whether the web app, API and Kratos answer, the
   proxy's request counts, and `deploy.sh`'s steps. It signs a report and sends it
   to the Worker. It has no database password, no Redis password and no Docker socket.
   - **The proxy counts its own requests** with nginx's JavaScript module (njs), which
     is in nginx's image: each request, each 5xx, and how long each took, in 15 time
     buckets in shared memory. It writes no log line, and a reload keeps the counts.
     The container asks for them on the proxy's port 8081, which only Docker's network
     reaches, and works out the slowest 5% from the buckets. Long-polls count as
     requests but not toward the slowest 5%, since they wait on purpose. The plan was
     for the proxy to send the container its log lines, but Node.js cannot receive
     nginx's syslog over a Unix socket, and a log line per request costs more than a
     count.
   - **`deploy.sh` writes each step** to `.health-state/deploy-steps` as it starts it,
     with the time in ms. The container sends a new step at once. The time comes from
     bash's own clock: `date +%s%3N` on Ubuntu 26.04 (uutils 0.10) does not zero-pad
     the milliseconds, so they can go backwards.
3. **The Worker** (`infra/status-page/`) takes the reports at
   `ops.heynaija.ng/ingest`, and keeps what it knows in one Durable Object, backed
   by SQLite:
   - each server's last report, and the highest `seq` taken from it, on disk, so a
     copied report is refused even after the object restarts;
   - one point a minute for each server, for 7 days;
   - each server's last 20 deploys, step by step, for the replay;
   - how many reports were refused, and why.

   A server is "late" after 30 seconds without a report, and "silent" after 90. The
   Worker also reads GitHub's API with a read-only token: the deploy workflows' runs
   at most every 15 seconds, and the rest every minute. Each answer is asked for again
   with its ETag, so one that has not changed does not count against the token. And
   a Cron Trigger asks each site's `/healthz` once a minute, from outside, and each
   LiveKit server's address. The public data and page are kept for 10 seconds in each
   Cloudflare data centre, or 2 seconds while a server deploys. Browsers are told to
   keep neither (`no-cache`): a copy read back from Cloudflare's cache carries the
   zone's browser cache time, 4 hours by default, and pages stopped moving.

Each server has its own key (`STATUS_KEY` in its `.env`, and the same key as a Worker
secret). A report is signed with HMAC-SHA256 over the server's name, the time, a
number that only goes up, and the body. The Worker refuses a report from an unknown
server, with a wrong signature, a time more than 60 seconds off, a number it has seen,
or a body over 64 KB. Reports also need an Access service token, so a stranger is
refused before the Worker runs. None of these keys goes into GitHub.

### The page, as built (PR 4)

- **The Worker sends the whole page,** with the numbers of that moment, so it reads
  without JavaScript. The same code draws it in the Worker and in the browser
  (`infra/status-page/src/page/`). The public page is made from the public view only;
  a test fills every owner-only field of a report with a marker, and finds none in
  the page.
- **The script asks for `/data` again** every 10 seconds while the tab is on screen,
  and every 2 seconds while a server deploys. **Pause updates** stops it (WCAG 2.2.2).
  The page names what is not working, not only that something is.
- **The page follows the device's light or dark setting.** One theme button switches
  to the other theme, and the browser keeps that choice (as the web app's `hn-theme`).
  A small script in `<head>` applies it before the page is drawn; the CSP allows no
  inline script, so it is a file of its own, `theme.js`. Choosing the device's own
  theme forgets the choice.
- **A deploy shows as 8 steps,** each made of the steps `deploy.sh` writes. From them
  the page works out which copy answers, which release each copy runs, and when the
  database is changing. **Replay last deploy** plays them at their recorded pace.
- **The page runs only its own files:** a Content-Security-Policy with no inline
  script or style and no other site. The script, styles, font and logo are static assets,
  the font and logo copied from the web app's own.
- **Every sentence about a part was checked against the repository** on 9 December
  2026. Claims the repository does not back were left out: that Cloudflare turns away
  attacks, that it caches videos, and how long the stand-in runs.
- **LiveKit gets a box,** checked only from outside: its address answers `OK`. An agent
  on the LiveKit servers can come later. Staging's LiveKit server was taken down to
  save cost (9 December 2026), so staging's box shows LiveKit as off, and nothing is
  counted as down.
- **Colours:** `--faint` is under 3:1 against the light backgrounds, so state marks
  and lines use `--muted`; `--warm` is used for marks only, never for text.

### Read-only

The page has no button that deploys, rolls back, restarts or switches copies. A button
needs a key that can change production, and the page would be a third place holding
one. It links to GitHub's **Run workflow** pages instead. Buttons would need an ADR of
their own.

### The pull requests

1. `health-check.sh --status` and this ADR.
2. The `status` container, the proxy's request times, and `deploy.sh` writing its
   steps.
3. The Worker, with both addresses.
4. The page.
5. Sign-in 429s from Cloudflare's analytics, later.

## Consequences

- **One more cron line and, from PR 2, a container on each server:** the status file
  every minute, and the `status` container, held to 192 MB and a quarter of a core
  (64 MB until 28 December 2026, too little after a restart of the server).
  `docker stats` in the status file takes about 2 seconds a minute.
- **The proxy runs a little JavaScript on every request** (the count), and loads njs
  for it. Measured on 8 December 2026 with `ab`, through a proxy held to one core:
  about 62,000 requests a second with the count and 96,000 without, so about 6 µs of
  CPU per request, with the same p99 (under 1 ms). At 1,000 requests a second that is
  under 1% of a core. njs's QuickJS engine was about 7% faster, not enough to change
  engine. A proxy that cannot load njs does not start; `deploy.sh` checks the file
  with `nginx -t` before loading it, as for any change to the proxy's file. Reloads
  were tried both ways: from the file before PR 2 to this one (the counts start), and
  back (port 8081 goes, and the counts start again from zero after).
- **`deploy-no-gap.test.sh` runs the `status` container too,** reporting to a stand-in
  Worker that checks each signature. On 8 December 2026: 10 deploys and 66,081
  requests, none failed; 82 reports, all taken; every step at the Worker within 988 ms
  of being written; the container at 28 MiB.
- **A problem's start time is now remembered.** `.health-state/alerts` keeps when each
  problem was emailed, as a third number on its `alert:` line. Lines from before have
  none, and still clear as before.
- **The status file has no secrets,** but it names services, disks and queues. It
  stays in `.health-state/` on the server, and only the owner view shows it whole.
- **On staging, the server's numbers include Koinovera's and Copyyt's.** The status
  file's per-service CPU and memory are ours alone; the whole server's load is not.
- **The Worker is deployed by hand,** from the owner's Mac with Wrangler, not by
  GitHub. Its keys are Worker secrets. `deployment/status-page.md` has the steps.
- **Its tests run in Cloudflare's own runtime** (workerd, with
  `@cloudflare/vitest-plugin`), in a CI job of their own. The Worker is a pnpm
  workspace of its own, with its own lockfile, so no other job and no image fetches
  Wrangler and the runtime (over 100 MB). The plan named
  `@cloudflare/vitest-pool-workers`; Cloudflare has since renamed it.
- **A minute's slowest 5% is an upper bound.** A report carries its own 10 seconds'
  p95, not the counts behind it, so the minute keeps the slowest of its reports'.
- **"By hand" means none of the workflow's last 10 runs deployed that release.** A
  server left on a release older than those looks the same.
- **What the Durable Object costs.** Reports every 10 seconds from three servers keep
  it awake all day. Even if every second is billed, that is about 324,000 GB-s a
  month, under the 400,000 Workers Paid includes. To check in Cloudflare's dashboard
  after the first week. So is the CPU per report: in local runs the runtime measured
  it as under 1 ms, against the 10 ms the plan allows.
- **$5 a month** for Workers Paid, and a few cents more in a busy month.
- **A Cloudflare outage takes the page down,** and heynaija.ng with it.
- **LiveKit's box knows only whether its address answers,** not whether rooms work or
  how busy it is.
- **The tree is wide** (six columns). Under 60% it would be too small to read, so on a
  phone it scrolls sideways, and "What each part does" lists every part in words.
- **The page's text about each part is written by hand** (`src/page/parts.ts`). A
  change to a part needs a change to its words there.
