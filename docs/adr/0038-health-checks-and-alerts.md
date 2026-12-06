# ADR 0038 — Health checks, and alert emails from the server itself

**Date:** 6 December 2026 · **Status:** Proposed · **Roadmap:** monitoring-alerts ·
**Related:** [ADR 0035](0035-sign-in-codes-sent-by-the-api.md) (sign-in codes, and the
main and backup mail accounts), [ADR 0036](0036-one-api-process-runs-the-jobs.md)
(deploys wait for health checks), [ADR 0037](0037-continuous-backup.md) (continuous
backup), [deployment/staging.md](../deployment/staging.md) ("Health checks and alerts")

## Context

Until now, a person heard about a problem on a server in three ways:

- UptimeRobot checks a few public pages from outside.
- healthchecks.io hears from `backup.sh` once a night (`BACKUP_PING_URL`).
- A member says something is wrong.

None of them sees a full disk, a database running out of connections, a queue that
stopped moving or a video worker that died. And on 3 December 2026 both servers
were found running an nginx site a month older than the template: deploys never
install nginx, and nobody had run `install-nginx.sh`.

The scaling plan lists the numbers to watch, each with a "look into it" limit and an
"act" limit. This change makes the servers watch those numbers and email a person.

Mail is tight. Resend Free sends 100 emails a day, and sign-in codes and
notifications share them. So an alert must never repeat itself.

## Decision

### Every long-running service has a health check

`compose.yml` already checked Postgres, Redis and the API. Now also:

- **The web app:** `GET /healthz` answers `ok` from inside the container. It asks
  nothing of the API, so an API outage shows as the API's problem, not the web app's.
- **Kratos:** its own `/health/ready` on the admin port.
- **The video worker:** it has no HTTP port. Every 30 seconds it checks that it is
  taking jobs and that Redis and Postgres answer. Each time they do, it writes a
  heartbeat file (`apps/api/src/video/heartbeat.ts`). The health check fails when
  that file is older than 90 seconds. So a worker that hangs, or lost Redis or
  Postgres, shows as unhealthy, and is not just "running".

`deploy.sh` already runs `docker compose up --wait`, so a deploy now also waits for
these three, and fails if one never becomes healthy.

### `health-check.sh` on each server, every 5 minutes

A shell script, run by cron as `heynaija`, like the nightly backup. It checks:

| What | Problem over | Over once back under |
| --- | --- | --- |
| Each service runs, and is healthy where it has a check | stopped, restarting, unhealthy or missing | running and healthy |
| Each disk the server uses (`/`, the checkout, Docker's folder) | 75% full | 60% |
| Database connections | 80% of `max_connections` | 60% |
| The oldest waiting job in each queue | 10 minutes | 1 minute |
| The oldest waiting sign-in code | 60 seconds | 10 seconds |
| The last nightly backup (`backup.sh`) | 30 hours ago | 26 hours |
| The continuous backup's last nightly backup | 30 hours ago | 26 hours |
| Postgres sending its changes to the continuous backup | its last try failed | a try worked |
| The installed nginx site is the template's (once an hour) | they differ | they are the same |

The limits are the scaling plan's. A problem starts over the "act" limit. It is over
only once the number is back under the "look into it" limit. So a number that hovers
around one limit sends one email, not one every 5 minutes.

How it reads each number:

- **Services:** `docker compose ps`, for every service in the compose file except
  the two that run once (`migrate`, `kratos-migrate`).
- **Connections and the continuous backup:** one `psql` query, of
  `pg_stat_activity` and `pg_stat_archiver`.
- **Queues:** BullMQ's own keys in Redis, read with `redis-cli` and a short Lua
  script. It works while the API is down, which is when it matters most.
  - Sign-in codes are never delayed, so the time since a code was queued is how long
    the member has waited.
  - Other queues have delayed jobs. A delayed job's time says when it was made, not
    when it became due. So the script remembers which job is next in line, and
    counts how long that same job has stayed there. A delayed job past its due time
    counts too: no worker took it.
  - A paused queue is left alone: its jobs are meant to wait.
  - `apps/api/src/jobs/health-check-queues.test.ts` runs the Lua script against
    queues real BullMQ filled. An upgrade that moves BullMQ's keys fails that test,
    rather than leaving this check blind.
- **Backups:** `backup.sh` and `continuous-backup.sh` write the time they finished
  into `.health-state/`. A server that has never written one counts from when the
  check first looked.
- **nginx:** `nginx-check.sh` renders the template as `install-nginx.sh` would, and
  compares it with the installed file. It reads only. It fetches Cloudflare's
  addresses to render, so it runs once an hour, not every 5 minutes.

On the video worker's own server (`DEPLOY_ROLE=video-worker`) it checks only that
server's service and disks. Production's script checks the rest.

### One email when something starts, one when it is over

- **A problem is emailed once two checks in a row have seen it.** A deploy restarts
  services for a few seconds, and a busy minute can pass a limit. Neither sends
  anything. The backups and nginx need only one check: they do not flicker.
- **The end of a problem also needs two checks in a row.**
- **Everything that changed goes in one email.** Its subject says how many problems
  are new and how many cleared. Its body lists them, and what is still open.
- **While nothing changes, nothing is sent.** A problem that lasts a week sends two
  emails: one when it starts and one when it is over.
- **A number it could not read changes nothing.** When Docker does not answer, that
  is the problem emailed. The services and queues it could not check stay as they
  were, and are not emailed as over.
- **What it remembers** is in `infra/deploy/.health-state/` on the server, which git
  ignores.

### Sent by the server itself, with curl

The email goes out with `curl`, which speaks SMTP. It does not go through the API or
Docker. The reasons:

- **The API may be the problem.** An alert sent by the API cannot say the API is
  down. The same goes for Docker.
- **The same accounts as the API.** It uses `SMTP_CONNECTION_URI` first, then
  `SMTP_BACKUP_CONNECTION_URI` if the first fails, as the API does (ADR 0035). No new
  account or key.
- **Nothing to install.** `curl` is on every server already.

It goes to `ALERT_EMAIL` in the server's `.env` (one address, or several separated by
commas). Without it, the script refuses to run, rather than check without telling
anyone. `./health-check.sh --test-email` sends a test.

When neither account can send, nothing is remembered as sent. The next check, 5
minutes later, tries again.

Not taken:

- **An email from the API** (its mailer and queue). It fails exactly when the API or
  Redis does.
- **A hosted monitoring service** (Grafana Cloud, Better Stack) that collects the
  numbers. Each server would run an agent sending it data, and it would hold the
  servers' details. That is more than a handful of numbers needs today. It may be
  worth it when the site needs graphs of these numbers over time.

### A ping, so a silent server is noticed

A check that does not run sends nothing, which looks the same as all being well. So
after each check that ran, the script pings `HEALTH_PING_URL`: a healthchecks.io check
expecting a ping every 5 minutes. If the server, cron or the mail account stop, the
pings stop, and healthchecks.io emails a person. Each server pings a check of its own.
The video worker's server gets its `.env` from production's, through `worker-env.sh`,
so its URL is kept on production as `VIDEO_WORKER_HEALTH_PING_URL`, and `worker-env.sh`
writes it there as that server's `HEALTH_PING_URL`.

### nginx after each deploy

`deploy.sh` runs `nginx-check.sh` once the release is deployed. When the installed site
differs from the template, it prints a warning and the difference. It does not fail
the deploy, and it does not install anything: installing needs sudo, which the deploy
account does not have. `health-check.sh` also emails it, within the hour.

## Tested

- `infra/deploy/health-check.test.sh` runs the real script against stand-ins for
  Docker, `df` and the clock, and two small SMTP servers in Python. It checks:
  1. a stopped service is emailed once when it stops, and once when it is back;
  2. one bad check sends nothing;
  3. unhealthy, restarting and missing services go in one email, and a service taken
     out of the compose file is forgotten without an email;
  4. Docker not answering is emailed, and what it could not check stays open;
  5. a disk over 75% is emailed, and cleared only under 60%;
  6. connections over 80%, and WAL that cannot be sent;
  7. a stuck job, a slow sign-in code and an overdue delayed job; paused queues left
     alone;
  8. backups over 30 hours old, or never seen to finish;
  9. an nginx site that differs, emailed with the difference, checked hourly;
  10. mail through the backup account when the main one fails, and tried again when
      both fail; `--test-email`; no `ALERT_EMAIL`;
  11. `--show`, one check at a time, and the video worker's own server;
  12. in both compose files, every service that runs all the time restarts and has a
      health check, and the video worker's check is the same in both.
- `deploy.test.sh` checks the nginx warning after a deploy, and that it never fails
  the deploy. `kratos-cleanup.test.sh` checks the backups write their finishing time,
  and only when they finished. `worker.test.sh` checks the worker's server gets
  production's `ALERT_EMAIL`, and its own ping URL rather than production's.
- `apps/api/src/video/heartbeat.test.ts` checks the heartbeat file, and that a check
  that fails or never answers stops it.
- These run in CI on every pull request. They were also run on Ubuntu 24.04.

## Not covered yet

- **Page speed and errors:** the scaling plan's p95 page time, API 5xx and 429 rates.
  They need numbers collected from the web app and the API, not a look at the server.
- **CPU and memory.** Load that is high for a while, as opposed to a full disk.
- **The time from asking for a sign-in code to the email arriving.** This checks the
  queue, not Kratos or the mail account's delivery.
- **The worker's server's backups:** it has none. Its data lives on production.

## Consequences

- **The first deploy with this change** waits for the web app, Kratos and the video
  worker to be healthy, as it already did for the API. A service that never becomes
  healthy now fails the deploy.
- **Each server needs setting up once:** `ALERT_EMAIL`, the cron line, and if wanted a
  healthchecks.io check for `HEALTH_PING_URL` (staging.md, "Health checks and alerts").
  Until then nothing is checked, as before.
- **Mail:** two emails per problem, from the shared allowance. A busy day of problems
  takes a few of Resend's 100.
- **Load:** every 5 minutes, a handful of `docker compose` commands, one `psql` query
  and one Redis script. Once an hour, one request to Cloudflare for its addresses.
- **Rollback:** take the cron line out. The health checks in `compose.yml` can stay:
  they only say whether a service is well.
