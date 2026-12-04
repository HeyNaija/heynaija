# Discover before/after comparison

Scripts used to measure signed-in Discover on a seeded database copy, for the
ADR 0014 amendment of 4 December 2026. Tidy or remove this folder before the
pull request; the numbers go in the PR description and the ADR.

## How it was run

1. Seed a throwaway database with `loadtest/seed.mjs --members=200000 --kratos=50
   --posts-per-member=15 --likes-per-member=50` (3M posts, ~2.4M follows, 10M
   likes). On the Mac's Docker Postgres (128 MB shared buffers) the seed's own
   inserts were too slow past the first batch of replies, so the rest was loaded
   with `seed-rest3.sql`: the same rows, loaded without indexes, which are then
   rebuilt with the same names and definitions.
2. `viewers.sql` makes readers of different kinds (lt_10 follows 2,000, lt_11
   follows nobody, lt_12 joined every community, lt_13 blocked/muted the 100
   busiest authors) and prints them as JSON (`psql -Atq < viewers.sql > viewers.json`).
3. `node measure.mjs <staging checkout> <this checkout> <database url> viewers.json`
   loads `PostsService` from each build, times `discover()` for each reader at the
   same moment (wall time and Postgres time, median of 3), and compares the two
   lists of 100: same posts, same order, same reasons.
4. `node tokens.mjs 20 > tokens.json` signs seeded members in through Kratos's API
   flow (code from Mailpit); `node http.mjs <api> tokens.json <seconds> <concurrency>`
   then times `GET /v1/feed/discover` signed in against a running API.
5. `node explain-shared.mjs <checkout> <database url> <moment> [method] [viewer]`
   prints `EXPLAIN (ANALYZE, BUFFERS)` of `sharedDiscover`, `discoverReader` or
   staging's `rankDiscover`.

## The full-scale measurement (4 December 2026, lt-app)

On the load test's 1M-member copy (docs/loadtest.md), with the stack on lt-app
and these scripts on lt-k6, Postgres reached through `ssh -L 15432:127.0.0.1:5432`.
The numbers are in ADR 0014 (amendment of 4 December 2026, "Measured").

1. The seeded `like_count` matched the real likes (0 mismatches); the seed has
   no reposts. Migration 0062 applied by the branch's `migrate` image (2.2 s).
2. `viewers.sql`, then `node --expose-gc shared.mjs <branch checkout> <url> 10`
   right after restarting Postgres and dropping the OS page cache (cold, then
   nine warm minutes, heap kept per minute).
3. `measure.mjs` for the 20 readers; then `reposts.sql` and `measure.mjs` again,
   so the lists have "@… reposted" reasons. All 40 lists were the same.
4. `KRATOS_PUBLIC_URL=http://10.0.0.3:3100/kratos MAILPIT_URL=http://10.0.0.3:8025
   node tokens.mjs 20`, then `http.mjs http://10.0.0.3:3100/api tokens.json 60 1`
   and `... 120 10` with staging's API image and the branch's, with
   `~/run-start.sh` / `~/run-stop.sh` around each run.
5. `explain-shared.mjs` for `sharedDiscover`, `discoverReader` (the reader who
   follows 2,000) and staging's `rankDiscover`.

The database was restored from `/var/lib/pg-snapshot` afterwards.
