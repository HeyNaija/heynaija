# ADR 0039 — Several API processes on one server

**Date:** 6 December 2026 · **Status:** Proposed · **Roadmap:** `deployment` ·
**Related:** [ADR 0036](0036-one-api-process-runs-the-jobs.md) (the job lock and clean
stops), [ADR 0034](0034-nginx-sends-the-api-its-requests.md), [ADR 0038](0038-health-checks-and-alerts.md)
(the connections alert), [deployment/production.md](../deployment/production.md#several-api-processes),
[loadtest.md](../loadtest.md), scaling plan PR 5

## Context

The API runs as one Node process, so it uses about one core of production's eight.
In the load test of 4 December 2026, once nginx's own limits were raised, that one
process was the limit: with 4,000 Trivia players, questions were 1.26 s late at p95
([loadtest.md](../loadtest.md)). The web app has run several processes on one port
since October (`WEB_WORKERS`, `apps/web/workers.mjs`).

Since [ADR 0036](0036-one-api-process-runs-the-jobs.md), several API processes can
share the background jobs safely: only the one holding a Postgres advisory lock runs
them. Sessions, rate limits and job queues are in Redis. A Trivia or chess long-poll
waits for a Postgres `NOTIFY`, which every process's listener hears.

Each API process keeps its own pool of database connections (`DATABASE_POOL_MAX`, 20
by default). Postgres allows 100, its own default. Four processes at 20 would take 80
of them before Kratos, the video worker, migrations and backups.

## Decision

### `API_WORKERS` processes share the API's port

The API image runs `dist/workers.js` (`apps/api/src/workers.ts`). With `API_WORKERS`
unset or 1, it is `main.js` and nothing else: one process, as before. With more, the
first process starts that many copies of `main.js` with Node's `cluster` module. They
share port 4000; the first process hands each new connection to the next copy in
turn, and answers nothing itself.

- **The default stays 1.** A server runs more only when its `.env` asks. Production's
  is to be 4 ([production.md](../deployment/production.md#several-api-processes));
  staging stays at 1, since it shares its cores with Koinovera.
- **One process runs the jobs:** whichever holds the job lock, as in ADR 0036. When
  it dies, Postgres lets go of the lock with its connection, and another process
  takes the jobs over within about a second. That may be one that was waiting or the
  new process started in its place, whichever asks first.
- **A process that dies is started again.** More than 10 restarts in a minute is a
  broken release: the first process stops the others and exits with 1, and Docker's
  restart policy takes over.
- **A stop is the same in every process.** Docker signals only the first process,
  which passes SIGTERM to each copy. Each stops as one API alone does (ADR 0036):
  long-polls answer, requests finish, the job lock is let go. The first process exits
  when all of them have, and kills any copy still running after 17 seconds, before
  Docker's 20.

### Database connections

| Setting | Before | Now |
| --- | --: | --: |
| Postgres's `max_connections` (`POSTGRES_MAX_CONNECTIONS`) | 100 | 200 |
| Each API process's pool, one process | 20 | 20 |
| Each API process's pool, several processes | (20) | 12 |

`DATABASE_POOL_MAX`, when set, still decides the pool; staging sets 10. Each API
process holds 3 of its connections all the time: the job lock's (every process holds
one, to ask for the lock or keep it), and the chess and Trivia listeners'. A pool opens
connections only when they are needed, so the rest are open only under load.

On production, with 4 API processes, at the very most:

| Who | Connections |
| --- | --: |
| 4 API processes × 12 | 48 |
| Kratos (Ory's default: 2 a core) | 16 |
| The video worker, from its own server (its pool) | 20 |
| Migrations, during a deploy | 1 to 2 |
| Backups (the nightly dump, pgBackRest) | 1 to 3 |
| `health-check.sh`, a person's `psql` | a few |
| **In all** | **about 92** |

`health-check.sh` emails at 80% of `max_connections` (ADR 0038): 160 of 200, so only
a leak or a mistake sets it off. Blue/green PR 6 will run two copies of the API during
a deploy, adding up to 48 more for a few seconds: about 140, still under 160.

Raising `max_connections` restarts Postgres, so the first deploy with this change
restarts it once, on staging and on production. Requests fail for the few seconds
that takes, as for any release that changes `infra/postgres`. Each connection slot
costs Postgres a little shared memory whether it is used or not; 100 more is a few MB.

### Memory

| Setting | Default |
| --- | --: |
| Each API process's heap (`API_WORKER_HEAP_MB`) | 768 MB |
| The API container's limit (`API_MEMORY`) | 4 GB |

As for the web app ([loadtest.md](../loadtest.md)): without a heap limit, Node.js lets
each process grow to about 4 GB before collecting hard, and several processes could
take memory Postgres needs. The container's limit is the backstop: past it, the kernel
stops an API process and the first process starts another, rather than the kernel
stopping Postgres. 4 GB fits 4 processes of 768 MB heap plus what Node.js keeps
outside it (256 MB each). With more processes, raise `API_MEMORY` to at least
`API_WORKERS` × (`API_WORKER_HEAP_MB` + 256 MB).

The heap is 768 MB, as for the web app, not less, because of signed-in Discover. Each
API process keeps up to 10 minutes of its shared ranking, about 21 MB each at the load
test's size, and in that test one process serving signed-in Discover reached 730 MB
while it worked out each new minute ([ADR 0014](0014-discover-and-top-replies.md#measured)).
A process past its heap limit stops, and the first process starts another. With one
process, Docker restarts the container.

Measured in Docker on 6 December 2026, with 4 processes on a small database: each used
about 200 MB idle and about 230 MB under load, and the first process about 50 MB. The
container used about 560 MB idle and about 700 MB under load.

Production's 16 GB then holds, at most: Postgres's 4 GB of shared buffers and its
connections' working memory, the web app's 4 GB, the API's 4 GB, Kratos and Redis.
These are limits, not what is used: at the load test's busiest, the web app used
3.8 GB ([loadtest.md](../loadtest.md)) and one API process 730 MB.

### A fix to ADR 0036's clean stop

Testing a stop with several processes found a fault that one process had too. A
long-poll answers at once when the API stops, as ADR 0036 says. But Node.js closes
only the connections idle when the close begins. The long-poll's connection went idle
a moment later and stayed open for the client's keep-alive (nginx keeps its
connections to the API up to 60 seconds). The stop waited 8 seconds for it, then hit
its 15-second limit and exited with 1. So a deploy while anyone was on a Trivia or
chess page left the API down for about 15 seconds, not 2.

The stop now closes each connection as soon as it is idle, every 50 ms while the HTTP
server closes (`shutdown.ts`). In the test, one process with a waiting long-poll now
stops within the test's limit of 3 seconds and exits with 0. Before the fix, the same
test took 15 seconds and the process exited with 1.

## What behaves differently with several processes

None of these breaks anything; each is listed so nobody is surprised.

- **Discover's ranking is worked out in each process,** once a minute each (the shared
  ranking of ADR 0014's 4 December amendment): 4 of those queries a minute, not 1. At
  the load test's size each took about 1 second of Postgres's time, so 4 processes
  spend about 4 seconds a minute on it, against 1. Each process also keeps its own
  minutes in memory (see Memory).
- **A later Discover page can come from another process,** which works out the same
  minute again. It can differ only by what was undone since that minute (an unlike, a
  deleted reply, a removed post), so rarely a post near the end of a page can show
  twice or be missed. A deploy already did this, since a new process keeps no rankings.
- **A feature flag change reaches the other processes within 5 seconds.** The process
  that made the change sees it at once (`FLAG_CACHE_TTL_MS` in `feature-flags.ts`).
- **Trending posts and topics** are worked out once a minute in each process, so two
  reloads can show lists a minute apart.
- **If Redis is away,** each process counts rate limits in its own memory until it is
  back, so the limits are `API_WORKERS` times looser meanwhile.
- **Trivia's wake-up spread is per process.** Pages woken by one change are spread
  over up to half a second, more for more pages, to spare the process and Postgres
  (#231). Each process spreads only its own pages, so with 4 processes, 2,000 pages are
  spread over about an eighth of a second each, and Postgres gets the reads 4 times
  faster than from one process. The load test shows whether it keeps up; if not, the
  spread can count every process's pages.
- **Start-up work runs in every process:** setting up The Arbiter's, Chess Arena's and
  Keke's accounts. It was written to run more than once.
- **Redis:** each process keeps about 12 connections (queues it adds jobs to, rate
  limits, the session cache).

## Measured

On 6 December 2026, on a laptop, against the tests' Postgres and Redis
(`apps/api/src/workers.test.ts`, which runs the API as Docker does):

- With 2 processes, one ran the jobs and the other waited.
- The process running the jobs was killed (SIGKILL). Another process ran them within
  about a second, and a new process was started in its place. There was still one
  holder of the lock.
- SIGTERM to the first process with a long-poll waiting: the long-poll answered at
  once, and every process stopped within 3 seconds, with exit 0.
- A Trivia long-poll waiting on one process answered within 2 seconds after the host
  voided the question through another process.
- A chess long-poll waiting on one process answered within 2 seconds after a move was
  recorded by another process.
- Without the wake-up, both long-polls would have waited 25 seconds.
- A release whose processes cannot start: the first process gave up after 10 restarts
  and exited with 1.

Then the API's Docker image, on the laptop's Docker (10 cores, 8 GB), against the dev
stack's Postgres and Redis:

| | 1 process | 4 processes |
| --- | --: | --: |
| Container memory, idle | about 140 MB | about 570 MB |
| Container memory, under load | about 185 MB | about 700 MB |
| API's CPU at its busiest, a mix of signed-out reads | 136% | 308% |
| Postgres's CPU meanwhile | 506% | 809% |
| Requests a second, that mix | 1,081 | 1,030 |
| API's CPU at its busiest, one light endpoint | 102% | 278% |
| Requests a second, that endpoint | 50,300 | 53,100 |
| Answering after `docker run` | 1.3 to 1.7 s | 1.7 to 1.9 s |

- With 4 processes the API used about 3 cores. With one, it stayed at about one.
- The requests a second did not grow. With the mix of reads, Postgres was the limit;
  with the light endpoint, the machines sending the requests were. Both shared the
  laptop's cores with the API, so this does not show what the API gains alone.
- `docker stop` stopped all 4 processes in 0.46 seconds, with exit 0. Each logged its
  stop in 30 to 40 ms.
- A release whose processes cannot start (here, a database behind its migrations):
  the container exited after 10 restarts, as above.

Not measured yet: the load test the scaling plan asks for (the API using more than
one core, Trivia players and signed-in pages before and after). It needs a rented
server of production's size ([loadtest.md](../loadtest.md)).

## Consequences

- **The API can use several cores,** set by one line in a server's `.env`.
- **Background jobs stay on one process,** as ADR 0036 decided.
- **The first deploy restarts Postgres once** (`max_connections`).
- **A deploy still has the API's gap of about 2 seconds:** all processes stop, then
  the new container's start. With several processes the new container starts them in
  parallel, so the gap grows little. No gap at all is PR 6.
- **App servers (stage 3)** will each run their own `API_WORKERS`, so the connection
  budget above must be counted again for each server.
- **Rolling back** to a release from before this runs `dist/main.js`: one process,
  whatever `API_WORKERS` says, with a pool of 20. It also restarts Postgres once
  more, back to 100 connections.
