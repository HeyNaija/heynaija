# ADR 0040 — Postgres plans the API's queries once

**Date:** 7 December 2026 · **Status:** Proposed · **Roadmap:** `deployment` ·
**Related:** [ADR 0039](0039-several-api-processes.md) (connections and memory),
[loadtest.md](../loadtest.md#the-likely-first-bottlenecks) (item 9),
[deployment/production.md](../deployment/production.md#planning-queries-once),
scaling plan

## Context

After ADR 0039, signed-in pages still failed at 70 requests a second on the
load-test server (production's size: 8 cores, 16 GB, 1 million members). The
server's cores were the limit, and Postgres used about half of them.

On 7 December 2026 we measured where that time went, at 50 signed-in requests a
second, for 2 minutes:

| | Cores |
| --- | --: |
| Postgres | 3.35 |
| The web app | 1.66 |
| The API | 0.70 |
| Kratos | 0.40 |
| nginx and Redis | 0.08 |
| **In all** | **6.20** |

Most of Postgres's time was not spent running queries but planning them: 2.25 s of
planning every second, against 0.51 s of running. Postgres plans a query each time
it is sent without a name, and node-postgres sends every query without one. The
API's biggest queries took far longer to plan than to run:

| Query | Calls a second | Planning, each | Running, each |
| --- | --: | --: | --: |
| Loading a list of posts (feeds, profiles, threads) | 30 | 21 ms | 3.0 ms |
| The unread notifications count | 33 | 7.9 ms | 2.5 ms |

The second cost was Kratos: it opened 57 new Postgres connections a second, each a
new Postgres process. That is fixed apart, in Kratos's settings (#260).

## Decision

### Name the queries that keep coming back

`packages/db` (`src/named-statements.ts`) gives a query a name from its third run
in a process: `hn_` and the first 24 characters of a SHA-1 of its text. pg then
prepares it once on each connection and sends only the values after that, and
Postgres keeps its plan for that connection.

- **Postgres still decides which plan to keep.** For a named query it makes a plan
  for the values sent, 5 times, then compares a plan that fits any values. If that
  plan is not costlier, it keeps it and stops planning (`plan_cache_mode`'s
  default, `auto`). Otherwise it goes on planning each call, as before.
- **At most 300 names in a process.** A query whose text keeps changing would
  otherwise keep adding plans. Past 300, new queries go without a name, and the API
  logs that once. The load test used about 70 (see Measured).
- **A query whose plan Postgres refuses fails once.** A migration that adds a
  column to a table a query reads with `select *` changes what the query returns,
  and Postgres refuses to run its kept plan ("cached plan must not change result
  type"). The query fails, and from then on goes without a name in that process.
  Drizzle names every column it reads, so only a hand-written `select *` from a
  table can meet this; today one does, Trivia's publishing of results. It can
  happen only between a migration and the new release's start, in the old
  release's processes.
- **`DATABASE_NAMED_STATEMENTS=off`** in a server's `.env` stops the naming, from
  the API's next start. It is on unless set to `off`.

### Keep connections open longer

A connection's plans go when it closes. So an idle connection stays open for
10 minutes rather than pg's 10 seconds, and each is replaced after 30 minutes,
which gives back the memory Postgres holds for it. An idle pool no longer keeps a
command-line tool from exiting (`allowExitOnIdle`), which the longer wait would
otherwise do.

### Make the costly queries' text the same each time

- **Lists of posts send their IDs as one array** (`posts.id = any($1::uuid[])`), not
  one value each (`posts.id in ($1, $2, …)`). Otherwise a page of 18 posts and a page
  of 20 are different queries, each with its own name and plans.
- **The unread count hides whose notifications they are from the planner**
  (`n.recipient_id = (select $1::uuid)`). A few members have tens of thousands of
  notifications, so a plan for "any member" is costed for the average member, and a
  plan for one member with a handful looks cheaper. Postgres therefore planned the
  count afresh on every call, though the plan for any member ran faster (0.15 to
  0.5 ms against 0.4 to 7 ms on the load test's database). With the member hidden,
  both plans cost the same and Postgres keeps one after its 5 tries.
- **Whether Gists are open is written into the notifications query** as `true` or
  `false`, not sent as a value, so Postgres leaves out the Gist checks when it is
  false in a kept plan as in a fresh one.

## Measured

On 7 December 2026, on the load-test servers of [loadtest.md](../loadtest.md): two
Hetzner CCX33, the server under test limited to production's 16 GB, the database of
1 million members of 4 December, 4 API and 4 web processes. Each run started from the
same copy of the database and an empty Redis. "Before" is `main` of that day. The
other runs are this change together with Kratos's fix (#260). "Naming off" is this
change with `DATABASE_NAMED_STATEMENTS=off`: the post IDs as one array, the unread
count's change and Kratos's fix, without the named queries.

Signed-in pages at 50 a second, measured for 2 minutes:

| | Before | Naming off | This change |
| --- | --: | --: | --: |
| p95 | 232 ms | 137 ms | 87 ms |
| Postgres's CPU | 3.35 cores | 2.46 cores | 0.76 cores |
| The whole server's CPU | 6.20 cores | 5.14 cores | 3.48 cores |
| Postgres planning, a second | 2.25 s | 1.44 s | 0.10 s |
| Postgres running queries, a second | 0.51 s | 0.29 s | 0.29 s |
| New Postgres connections, a second | 57 | 0 | 0 |
| Private memory of Postgres's processes | | 484 MB | 1,268 MB |

- **The API sent about 70 different queries,** 52 of them 3 times or more in those
  2 minutes. Of 67,297 calls, Postgres planned 2,122 (3%).
- **The unread count** was planned on every call before: 33 a second, 7.9 ms each.
  With this change it took 0.013 s of Postgres time a second, against 0.34 s.
- **Kept plans cost Postgres about 0.8 GB** at this load: 1,268 MB of private
  memory against 484 MB with naming off, for 48 API connections, about 16 MB each.

Ramps, 30 s climbs and 2-minute holds:

| Requests a second | Before | This change |
| --- | --- | --- |
| 50, 70, 90 | 26% failed | none failed, p95 95 ms |
| 110, 130, 150 | | 1 of about 13,000 failed at 110; failing from 130 |

CPU by container in the last 90 seconds of each hold, this change:

| Requests a second | Web app | Postgres | API | Kratos | In all |
| --: | --: | --: | --: | --: | --: |
| 50 | 1.51 | 0.95 | 0.79 | 0.35 | 3.72 |
| 90 | 2.71 | 1.23 | 1.01 | 0.42 | 5.49 |
| 110 | 3.44 | 1.49 | 1.24 | 0.48 | 6.81 |
| 130 | 4.14 | 1.45 | 1.18 | 0.44 | 7.35 |

At 110 a second the server's 8 cores were nearly full, and the web app's 4 processes
used nearly all they can. The web app is the next limit.

## Consequences

- **Postgres spends its time running queries,** not planning them again, and
  signed-in pages get further before the server's cores run out.
- **Postgres holds more memory for each connection:** the kept plans, about 16 MB
  for each of the API's connections in the load test, 0.8 GB for production's 48.
  With ADR 0039's limits (4 GB each for the web app and the API, 4 GB of shared
  buffers) that still fits in production's 16 GB. Each connection keeps at
  most 300 plans, and is replaced after 30 minutes. Staging's API has at most 10
  connections.
- **A deploy whose migration adds a column** to a table read with `select *` can
  fail that query once in each old process. Nothing else changes for migrations.
- **A query run fewer than 3 times in a process is planned each time,** as before.
- **Turning it off** needs only `.env` and a restart of the API.
