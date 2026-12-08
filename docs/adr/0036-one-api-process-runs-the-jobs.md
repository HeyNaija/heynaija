# ADR 0036 — One API process runs the background jobs, and the API stops cleanly

**Date:** 5 December 2026 · **Status:** Proposed. Built in PRs #238, #241 and #242,
merged 5 December 2026 · **Roadmap:** `deployment` ·
**Related:** [ADR 0028](0028-games.md) (the Games jobs and long-polls),
[ADR 0034](0034-nginx-sends-the-api-its-requests.md), [ADR 0035](0035-sign-in-codes-sent-by-the-api.md),
[deployment/staging.md](../deployment/staging.md), [loadtest.md](../loadtest.md)

## Context

Every API process started every BullMQ worker, every job schedule and the work
done at start-up (in Nest's `onApplicationBootstrap`). Today there is one API
process, so that was fine. The next steps for a rush of members run more than one:
several API processes on one server, like the web app's `WEB_WORKERS`, and two
copies of the API side by side during a deploy. With two, three things go wrong:

- **A chess game can stop being followed.** One job per game follows it, with the
  game's id as the job's id. A new process found the games still being played and
  queued them, but the old process's job still held that id, so the new one's was
  dropped. Then the old process stopped, its job ended as done, and no job followed
  the game.
- **An older release can swallow a new kind of job.** Each worker checked the job's
  name and did nothing for a name it did not know, so BullMQ marked the job done.
  During a deploy, the new release can queue a kind of job the old one still
  running jobs does not know.
- **Start-up work ran in every process:** Keno's missed draws, scoring earlier game
  events, the first read of the news feeds.

Deploys also took the site down for about 8 seconds. On staging on 30 November
2026, all 12 deploys that replaced the web app showed it:

- `docker compose up` stopped the web app along with the API, and started it again
  only once the new API was healthy.
- Docker checked a starting API's health every 5 seconds.
- The API ignored SIGTERM, so Docker waited 10 seconds and killed it. Jobs under
  way were cut off, and run again only once BullMQ found them stalled, 30 to 60
  seconds later.
- Kratos restarted on every deploy, so sign-in stopped for about 12 seconds. Its
  image is tagged with the contents of `infra/kratos`, but the build job pushed the
  tag again on every release, as a copy that differs only in when it was built, and
  `deploy.sh` pulled it.

## Decision

### One process runs the jobs: the one holding the job lock

The job lock is a Postgres advisory lock (`pg_try_advisory_lock`) held by a
database connection of its own (`apps/api/src/jobs/job-lock.ts`):

- **Postgres lets go of it when that connection ends,** however the process ended:
  a clean stop, a crash, a kill, a Postgres restart.
- **A process without the lock asks for it once a second.** When it gets it, it
  starts the jobs.
- **The process with the lock checks its connection every 5 seconds.** If the
  connection drops or does not answer, the process stops its jobs before it
  connects again and asks for the lock again.
- **A start that fails part-way** (Redis away) stops what did start, lets go of the
  lock, and tries again 2 seconds later.
- **The key is one per Redis database** (7_340_100 plus the database's number),
  since that is where the queues are. Every API process of a server reaches the
  same Redis database, by whatever address, so they share one lock. A second API run
  against the same Postgres with queues of its own (development) has its own.

What runs only in that process: every BullMQ worker and its schedules, and the work
done when jobs start (games still being played, Keno's missed draws, scoring
earlier game events, the first read of the news feeds). Each part is a provider
with `startJobs` and `stopJobs` (a `JobRunner`); the lock finds them with Nest's
`DiscoveryService`, so a new worker needs no list kept elsewhere.

What runs in every process: answering requests, queueing jobs, the chess and
Trivia `LISTEN` connections for long-polls, and setting up The Arbiter's and
Keke's accounts at start-up (safe to run twice).

`main.ts` starts the lock after the API answers requests, so a new process is
ready as soon as it can answer, whether or not it runs jobs. The command-line
tools never start it.

### Jobs that survive a handover

Every worker runs jobs by name (`processorFor` in `apps/api/src/jobs/worker.ts`):

- **A kind of job it does not know is put back for 30 seconds,** not marked done.
  By then the new release has usually taken over the jobs, and it runs it.
- **A job stopped part-way goes back in line as it was,** without counting as a
  try, and is offered again a second later. Following a chess game does this:
  when the process stops its jobs, the game's stream is closed and the job waits.
  The next process to run jobs opens the stream again. It also queues every game
  still being played that no job follows, so a game whose job gave up is tried
  again.
- **The stopping worker cannot take a job back.** A worker that runs several
  jobs at once is usually already waiting for its next one when it is told to
  stop, and BullMQ still hands it what that wait brings. Put back at once, the
  stopped job would be handed straight back and run on in the stopping process
  (found on 5 December 2026, when it failed the chess test 10 times in 25): hence
  the second's wait. A new job that wait brings is told to stop too, since the
  stop repeats its word every 50 ms until the worker has closed.
- **Stopping waits up to 3 seconds for jobs under way:** enough for an email, a
  push or a picture. A longer one (a Keke answer, reading the news feeds) finishes
  in the background if the process carries on, or is run again by BullMQ about 30
  seconds later if the process exits. These jobs were already written to be safe
  to run twice, since a restart could always cut one off.

### The API stops cleanly

On SIGTERM (Docker) or SIGINT (`apps/api/src/shutdown.ts`):

1. **Long-polls answer at once,** and new ones do not wait, so they do not hold the
   stop for 25 seconds.
2. **The HTTP server stops taking requests** (Fastify answers 503 on connections
   already open) **and finishes those under way,** for up to 8 seconds. At the same
   time the jobs stop and the job lock is let go.
3. **Everything else closes** through Nest's hooks: queues, Redis, listeners.
   Nest's own order closes these before the HTTP server, which would fail the
   requests under way, so the order above is ours.
4. **The process exits** after 15 seconds at most. Compose gives it 20
   (`stop_grace_period`).

The log says how long each part took:
`stopped in 25 ms: requests 4 ms, jobs 16 ms, the rest 9 ms`.

### Deploys

- **`deploy.sh` runs the migrations first, while the old release still serves.**
  They only ever add, so the old code works with them. One that fails stops the
  deploy there, with the old release still running.
- **Then it replaces the API on its own, and then the web app,** each with
  `docker compose up -d --wait --no-deps`. The web app keeps serving pages while
  the API restarts. Without `--no-deps`, compose stops the old container, then runs
  the migrations again and waits for the API's health before starting the new one.
- **Then the rest:** Kratos if it changed, and the video worker.
- **Docker checks the API's health every second while it starts**
  (`start_interval: 1s`), so the deploy goes on as soon as the API answers.
- **Kratos's image is pulled only when the server does not have its tag yet,** and
  the build job does not build a tag the registry already has. Kratos restarts only
  when `infra/kratos` changes.

## Measured

On 5 December 2026, on a laptop, two API processes from this branch on one
database copy and one Redis database:

- A new process answered requests 0.7 to 1.4 seconds after it started.
- The second process waited, and said so: "another API process runs the background
  jobs; this one takes over when it stops".
- SIGTERM to the one running jobs: it exited 0.04 to 0.07 seconds later. The other
  ran the jobs 1.1 seconds after the SIGTERM, most of that its once-a-second ask.
- Once, Keke's read of the news feeds was under way: the stop waited the grace (5
  seconds then, 3 now) and left the read to be run again.

Compose's order, with stand-in services (Docker 29.1, Compose 2.40): one `up` of
both stopped the web container before starting the new API, and started the web
app only once the API was healthy. `up api` and then `up` left the web app running
while the API restarted, and replaced it in about a second.

The first staging deploy, on 5 December 2026, was slower than expected (from
`journalctl -u docker` and the containers' logs; no requests came during it):

- **The API was down for 4.5 seconds,** then the web app for 3.2. Expected: 2 and 1.
- **The old API kept serving for 10 seconds before Docker killed it,** because the
  release before this one had no SIGTERM handler. That happens only once.
- **Compose stopped each old container, then ran the migrations again** and waited
  for the API's health before starting the new one. For the web app it also ran
  Kratos's migrations. That was 1.5 seconds of the API's gap and 2.7 of the web
  app's. The order above came after this; at first `deploy.sh` ran
  `up -d --wait api` and then `up -d --wait`.
- **Node takes about 2 seconds to load the API's code** before Nest starts, and
  Nest 0.35 seconds more.

With stand-in services (Compose 2.40), the order above took the web app's gap from
2.6 to 0.2 seconds, and the API's to 0.2 seconds plus its own start-up. Expected
on staging: about 3 seconds for the API and half a second for the web app.

Tests: `apps/api/src/jobs/jobs.test.ts` (the lock, a takeover, a dropped
connection, a new kind of job and a job stopped part-way, with two processes' jobs
against a real Postgres and Redis), `games/chess/game-watcher.test.ts` (a game
followed across a handover), the long-poll tests in `game-events.test.ts` and
`round-events.test.ts`, and `infra/deploy/deploy.test.sh` (the order, a failed
migration, and Kratos not pulled again). The two job tests fail with the old
behaviour put back, and so does `deploy.test.sh` with the old order.

## Consequences

- **All background work stays on one process,** as it was. When the API runs
  several processes, requests spread over all of them and jobs stay on one.
- **A handover leaves no process running jobs for about a second.** Jobs wait in
  Redis meanwhile.
- **Two processes can run jobs at once for a moment** if the holder's connection
  drops: Postgres may hand the lock to another process before the holder notices
  (at once for a dropped connection, up to 5 seconds for one that hangs). The jobs
  are safe to run twice, as they already had to be across restarts.
- **A connection that breaks without Postgres noticing** (a network fault between
  two servers; not possible while everything runs on one) keeps the lock until
  Postgres notices, and no process runs jobs meanwhile. App servers on other
  machines will need TCP keepalives on that connection.
- **Migrations run while the old release serves.** A migration that needs a lock
  on a busy table waits for it for up to `MIGRATE_LOCK_TIMEOUT_MS` (5 seconds), and
  queries on that table wait behind it. After three tries it fails the deploy, and
  the old release keeps running. An index built on an existing table (which needs
  a waiver) holds up writes to that table while it builds. Before, the API was down
  while migrations ran.
- **A deploy still has two short gaps,** the API's and then the web app's. No gap
  at all needs two copies of each behind a proxy, which builds on this (built:
  [ADR 0041](0041-deploys-with-no-gap.md)).
- **Rolling back to a release from before this** runs jobs in every process again,
  as before; with one process that changes nothing.
- **A Kratos tag already in the registry is never rebuilt.** To rebuild Kratos on a
  newer base image, change a file in `infra/kratos`.
