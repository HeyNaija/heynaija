# ADR 0042 — An infrastructure page: public, off our servers, fed by signed reports

**Date:** 8 December 2026 · **Status:** Accepted · **Roadmap:** `monitoring-alerts` ·
**Related:** [ADR 0037](0037-continuous-backup.md) (continuous backup),
[ADR 0038](0038-health-checks-and-alerts.md) (health checks and alerts),
[ADR 0041](0041-deploys-with-no-gap.md) (the proxy and the stand-in copy),
[deployment/staging.md](../deployment/staging.md) ("The status file")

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
  the stand-in copy, then Kratos, Postgres and Redis, then the backups and the video
  worker. Each box has a health mark and a release mark. Clicking one says what it
  does, in plain words.
- **It shows each blue/green deploy,** step by step, as it happens, and can replay the
  last one at its recorded pace.
- **It also shows** the builds and deploys in GitHub Actions, what is on staging and
  not yet on production, the backups, and the scaling plan's "Numbers to watch".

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
  switched off by mistake.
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
   proxy's request times, and `deploy.sh`'s steps. It signs a report and sends it
   to the Worker. It has no database password, no Redis password and no Docker socket.
3. **The Worker** also reads GitHub's API with a read-only token, and asks each
   site's `/healthz` once a minute from outside.

Each server has its own key (`STATUS_KEY` in its `.env`, and the same key as a Worker
secret). A report is signed with HMAC-SHA256 over the server's name, the time, a
number that only goes up, and the body. The Worker refuses a report from an unknown
server, with a wrong signature, a time more than 60 seconds off, a number it has seen,
or a body over 64 KB. Reports also need an Access service token, so a stranger is
refused before the Worker runs. None of these keys goes into GitHub.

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
  every minute, and the `status` container, held to 64 MB and a quarter of a core.
  `docker stats` in the status file takes about 2 seconds a minute.
- **A problem's start time is now remembered.** `.health-state/alerts` keeps when each
  problem was emailed, as a third number on its `alert:` line. Lines from before have
  none, and still clear as before.
- **The status file has no secrets,** but it names services, disks and queues. It
  stays in `.health-state/` on the server, and only the owner view shows it whole.
- **On staging, the server's numbers include Koinovera's and Copyyt's.** The status
  file's per-service CPU and memory are ours alone; the whole server's load is not.
- **$5 a month** for Workers Paid, and a few cents more in a busy month.
- **A Cloudflare outage takes the page down,** and heynaija.ng with it.
