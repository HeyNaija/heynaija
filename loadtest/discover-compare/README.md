# Discover before/after comparison (work in progress)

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

## Measured so far (4 December 2026, Mac, Docker Postgres)

Window: 78,516 top-level posts in the last 72 hours (77,721 rankable), 7,126
replies, 3.2M likes on those posts.

- The minute's shared ranking, first run (cold): 13,839 ms, 13,701 ms of it in
  Postgres. Process heap after loading it: 97 MB.
- lt_0 (follows 14, no communities): staging 15,276 ms (15,642 ms in Postgres);
  this branch 376 ms for 100 posts (470 ms in Postgres, queries in parallel), 71 ms
  for a page of 30 (97 ms in Postgres). Same list: the same 100 posts, in the same
  order, with the same reasons.
- The other 19 readers, the HTTP runs and EXPLAIN were not run: the runs were
  stopped to spare the laptop, and the copy was dropped.

The 13.8 s was most likely counting the window's 3.2M likes one by one (no
EXPLAIN was run to confirm it). Since then, and not yet measured, the shared ranking takes likes and reposts from each post's
totals, `like_count` and `repost_count`, less those made since the moment (new
index `likes_created_idx`, migration 0062). So a seed that skips triggers must
recompute those counts: do not skip the counts step of `seed-rest3.sql`.
