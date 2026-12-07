# ADR 0014 — Discover: a third feed ranked by published rules, and a Top order for replies

**Date:** 28 October 2026 · **Status:** Accepted, amended the same day
(Discover is the first and default tab, for visitors too; see
[Amendment](#amendment-28-october-2026-discover-is-the-default)) and on
4 December 2026 (the points that are the same for everyone are worked out once
a minute, and each reader's own added on top; see
[Amendment](#amendment-4-december-2026-the-shared-part-once-a-minute-the-readers-part-on-top)),
and on 6 December 2026 (with several API processes, one works out each minute and
the others read it; see
[Amendment](#amendment-6-december-2026-one-api-process-works-out-each-minute)).
Discover built 28 October 2026; Top not yet built ·
**Amends:** the "Feeds in time order" promise in the charter
(`apps/web/app/(main)/charter/page.tsx`) and the privacy policy, when Discover
ships; [ADR 0013](0013-reply-order.md), by adding a third reply order

## Decision

Latest and Following stay as they are: newest first, not ranked.

Members get a third feed, **Discover**: recent posts ranked by rules published on
the site, worked out only from what anyone can already see on HeyNaija, with a
line on every post saying why it is there. It is a choice. Latest stays the
default tab. *(Amended: Discover is now the first tab and the default.)*

The replies to the post in focus get a third order, **Top**, beside Newest and
Oldest. Newest stays the default.

Nothing on HeyNaija is ranked by predicting what a member will engage with, by
what they have read or how long they looked at it, by follower counts, or by
payment.

## Why

- With up to 200 members in the pilot, a member can read all of Latest today.
  Once more is posted than a member reads in a visit, newest first hides the
  conversations that got going while they were away. A newcomer who follows
  nobody sees strangers' posts in the order they happened. Discover is for both.
- X ranks its For You feed with a transformer that predicts about twenty actions
  per post, from likes and replies to dwell time, mutes and reports, and adds
  them up with weights
  ([xai-org/x-algorithm](https://github.com/xai-org/x-algorithm)). Threads ranks
  For You by predicted likes, reply clicks, follows and scrolling past, and does
  not publish the weights; its Following feed stays in time order. Both learn
  from impressions and time spent looking, which HeyNaija does not record and
  would not want to. They are also the opaque ranking HeyNaija set out against.
- Bluesky keeps Following in time order as the default and offers Discover as a
  feed you can remove. Its custom feeds are separate services that return a list
  of post IDs. Discover takes that shape: one more feed, chosen by the member,
  with its rules shown, behind an interface that could move into its own
  service.
- Using only public activity means Discover tells nobody anything they could
  not find out already. Who liked a post is not public here (only its author is
  told), so likes count only as the post's public total. Discover never names or
  counts the people you follow who liked something. Replies, quotes and reposts
  are public, under the post or on profiles, so Discover can name them.
- One formula with stated numbers, the same for everyone plus the reader's own
  follows and communities, can be checked: anyone can work out why a post is
  where it is. Trending topics already work this way (`/topics`).
- Ranking gives a post reach it would not otherwise have. So a post that two or
  more members have reported waits out of Discover until a moderator decides.
  It stays everywhere else.
- Discover ends: 100 posts at most, then it points to Latest. A ranked feed with
  no end is the "keeps you scrolling" design the charter rules out.
- On a busy post, newest first puts the latest one-liners above the answers
  people found useful. X, Threads and Bluesky all rank replies by default: X
  looks at whether the reader follows the replier and whether they pay for
  Premium, and Bluesky's switch to "hot" replies by default in November 2024
  drew complaints. HeyNaija keeps Newest as the default and offers Top as a
  choice, with a stated rule and nothing personal or paid.

## How Discover ranks

Opening Discover fixes a moment, `asOf`. Everything below is worked out as of
that moment, and every page of that visit uses the same one.

### Which posts

Top-level posts that are:

- posted in the 72 hours before `asOf`;
- live, by an active member the reader can see (no block either way, not
  muted), the same rules as every feed;
- not the reader's own;
- not under open reports from two or more different members, or one from the
  image scanner;
- worth at least one point.

Replies are not shown on their own. Their activity counts toward the post they
are under.

### Points

| For each | Points |
| --- | --- |
| Different member, other than the author, who replied anywhere in its conversation or quoted it | 2 |
| Like (its like count) | 1 |
| Repost (its repost count) | 1 |
| Person the reader follows and can see, among those who replied, quoted or reposted | 3 more |
| The reader follows its author | 2 |
| It is in a community the reader joined | 1 |

Only actions up to `asOf` count: by active members, on replies and quotes that
are still live. The first three rows are the same for every reader.

### Score

```
score = points / (hours since posted + 2) ^ 1.5
```

As on Hacker News, a post loses ground as it ages. A busy post from this
morning sits above a busier one from two days ago, and a quiet post from an
hour ago can sit above both. The `+ 2` stops a brand-new post from scoring
without limit.

Then the posts are spread out: taking each author's posts best first, the
second scores half, the third a quarter, and so on.

Discover is in score order, highest first, ties by ID, up to 100 posts, 30 a
page like the other feeds.

### Why each post is there

The first that applies:

1. Someone the reader follows replied, quoted or reposted: "@ade replied",
   "@ade quoted this", "@ade reposted", with "and 2 others you follow" when
   there are more. The one named is the latest to act.
2. The reader follows its author: "You follow @ade", as in Following.
3. It is in a community the reader joined: "From Lagos, which you joined", as in
   Following.
4. Otherwise: "Active on HeyNaija".

### Paging

A ranked list cannot be paged by time. The cursor is `[1, asOf, score, id]`.
Every page ranks again as of the same moment and continues after that score and
ID. Posts, likes and reposts all have `created_at`, so nothing new moves the
list and nothing is stored per member. The score travels as Postgres prints
it, which reads back as the same number, so the boundary compares exactly. A
cursor of any age continues the ranking it began.

The first page returns `asOf`, and the page puts it in its address
(`/?feed=discover&at=…`, `DiscoverMoment`), so a reload after a bookmark, a
follow or a delete asks for the same moment and nothing on screen moves. An
`at` more than an hour old, or one that does not parse, is ignored and the
ranking starts from now. Opening the tab again starts afresh.

Between pages, an unlike, a deleted reply or a suspension can only lower a
post's score, and a block or a takedown removes it, so a post can come round
again further down. The browser drops a post it already shows (`MorePosts`).
Following
someone between pages can lift a post above the cursor, where it is missed
until the next visit.

### Where it runs

In the API, as `PostsService.discover`: one statement ranks and returns post IDs
with their reasons, then the hydration every feed uses (`select`), as trending
does. The ranker takes a reader and `asOf` and returns `{ postId, reason }[]`.
If ranking ever needs its own process, it moves behind that interface and
nothing else changes.

`GET /v1/feed/discover?limit=&cursor=&at=` is for signed-in members. It
returns the page, `asOf` and the rules, the numbers above (`DISCOVER_RULES` in
`apps/api/src/posts/discover.ts`). `GET /v1/feed/discover/rules` returns the
rules alone, with no session, for `/about/discover`, which states them in words
from those numbers, as `/topics` does.

No new table, queue, cache or service. Nothing is stored about what anyone
reads.

### Performance

Measure before release with the load-test kit: a Discover journey in
`k6/journeys.js` on the 20,000-member seed, with the usual targets (p95 under
300 ms, errors under 1%), and `EXPLAIN (ANALYZE, BUFFERS)` on the ranking
statement for a member who follows many and one who follows nobody.

`posts.root_id` has no index, so the statement reads the window's posts,
replies included, from `posts_created_idx` and groups them by `root_id`, rather
than looking up each candidate's conversation. Likes and reposts are read by
post from their primary key and `reposts_post_created_idx`. If it is too slow:

1. Work out the points that are the same for everyone once a minute, as
   trending does (`Refreshing`), and add each reader's own points on top.
2. Only then, a separate ranking service behind the same interface.

### In the app

- Tabs: Latest, Following, Discover. Discover is for members only, like
  Following. Latest stays the default, and the choice is not saved.
- On Discover, the label beside the tabs reads "Ranked by published rules" and
  links to `/about/discover`, which states the rules with the numbers from the
  API. Latest and Following keep "Newest first, not ranked".
- After the last post, or with nothing to show: "That's Discover for the last
  3 days. Latest has every post, newest first."
- A `discover` kind in `FeedSource`, so "More posts" and its plain link work as
  they do for the other feeds.

## How Top orders replies

- `order=top` on `GET /v1/posts/:id` and `GET /v1/posts/:id/replies`, for the
  replies to the post in focus. Replies in an opened branch stay oldest first
  (ADR 0013, amendment).
- The post author's replies still come first, newest first. Everyone else's are
  in score order, with the same decay as Discover:
  `points / (hours since posted + 2) ^ 1.5`, where points are 2 for each
  different member (other than the reply's author) who answered the reply, and
  1 for each of its likes. Worked out as of `asOf`; ties newest first. Who the
  reader follows and anything paid play no part.
- Reply cursors for Top are version 3 and carry `asOf` and the score. Newest
  and oldest keep version 2.
- Scoring every reply on each page is fine for hundreds of replies, not for the
  10,000 to 100,000 in the thread fixtures ([loadtest-threads.md](../loadtest-threads.md)).
  Until those are measured, Top is offered on posts with up to 2,000 direct
  replies (`TOP_REPLIES_MAX`). Above that, the switch offers Newest and Oldest
  and says why.
- The sentence above the replies says which order is in use. For Top: "@ade's
  own replies come first, then everyone else's, top first: the replies more
  people answered and liked recently. Nothing is ranked by who you follow or by
  payment."

## What changes in public, with Discover

These changed in the same change that built Discover, not before.

- **Charter**, "Promises we keep today": from "Feeds in time order. Posts are not
  ranked by what keeps you scrolling, and feeds say why a post is there." to
  "**Feeds you can check.** Latest and Following are in time order. Discover
  ranks recent posts by rules published on the site, using only what anyone can
  see here, and says why each post is there. Nothing is ranked by what keeps you
  scrolling, and nothing is paid for."
- **Privacy policy**: "Latest and Following are in time order. Discover ranks
  recent posts by published rules, using only public activity (replies, quotes,
  reposts and like counts), who you follow and which communities you joined. We
  do not record what you read, rank posts by guessing what you will engage with,
  show advertising, or sell or rent your data to anyone."
- **About**: the paragraph on feeds names Discover and what it uses, instead of
  "Neither is a personalised recommendation engine". Top joins it when built.
- **Draft constitution**: it lists "chronological feeds" among the charter
  commitments that may change only if disclosed and approved. Its wording
  becomes "time-ordered Latest and Following feeds and published rules for any
  ranked feed". The draft asks that revisions carry a version date and a
  changelog, so this is Draft v0.3.1 (`apps/web/lib/governance.ts`,
  `docs/governance/CHANGELOG.md`).
- **Announcement**: a post in Building HeyNaija sets out Discover, with the
  rules, before it is deployed.

## Amendment, 28 October 2026: Discover is the default

Discover is the first tab and what Home opens on, for members and for visitors
who are not signed in. The tabs are Discover, Latest and, for members,
Following. Home remembers the tab a reader last chose, in a cookie in their
browser (`hn_feed`, a year). Latest and Following do not change.

Three rule changes make it work as the default:

1. **Every post starts with 1 point** (`startingPoints`). Without it a post
   nobody had touched scored 0 and was left out, so as the default a new
   member's first post would have reached almost nobody. A post with only its
   starting point says "New on HeyNaija" (`recent`); "Active on HeyNaija" now
   means someone took part.
2. **The reader's own posts from the last hour come first**, newest first,
   marked "Your post" (`own`). They are read as of now rather than `asOf`, so a
   post just written shows at once on a page kept at its moment. They are not
   ranked, and only the first page has them.
3. **Visitors get Discover.** `GET /v1/feed/discover` takes no session. With no
   reader, only the points that are the same for everyone count (the starting
   point, people in the conversation, likes, reposts). That ranking is the same
   for every visitor, so it is worked out once a minute
   (`visitorRefreshSeconds`) and shared; a visitor's later page from a ranking
   since replaced is ranked again as of its own moment. (Since the amendment of
   4 December 2026, members' Discover shares that work too, and the rule is
   `refreshSeconds`.)

Why: X and Threads open on their ranked feeds. With the rules published and
every post explained, a ranked default keeps the charter's wording, which says
what each feed uses rather than which opens first. The pilot measures first
sessions and weekly posters: a newcomer who follows nobody opens on the busiest
conversations and their communities, and the starting point keeps a new post
from going unseen.

Addresses: `/` opens the default; `/?feed=discover`, `/?feed=latest` and
`/?feed=following` name a tab and are what the tabs link to (choosing one sets
the cookie); Latest's older pages are `/?feed=latest&cursor=…`. Opening
Discover puts its moment in the address (`/?feed=discover&at=…`).

Consequences: in Latest every new post was at the top for everyone; in Discover
a stranger's new post is placed by its score. At the pilot's size, with fewer
than 100 posts in three days, that is still nearly every post. End-to-end tests
that look for other members' posts on Home now open Latest by name.

## Amendment, 4 December 2026: the shared part once a minute, the reader's part on top

**Status:** Accepted, 4 December 2026.

### Why

The load test of 4 December 2026 ([loadtest.md](../loadtest.md)) seeded 1 million
members and about 87,000 posts in the last 72 hours. One signed-in Discover took
5.5 s of Postgres time on its own and 15–17 s under load, and the site served
fewer than 5 signed-in requests a second. Home opens on Discover, so every
signed-in visit to Home paid for it, the page after signing in too. Visitors'
Discover, worked out once a minute for everyone, answered in 14 ms.

Each signed-in page read every post in the window with its replies, quotes,
reposts and likes. Most of that is the same for every reader. This is the
first fix named under "Performance" above.

### Decision

The rules and their numbers do not change. Neither do the reasons on posts, the
end after 100 posts, paging by score and ID, or the reader's own posts first.
What changes is how the work is split.

1. **Once a minute, the shared ranking.** For every post in the window, the API
   works out the points that are the same for everyone: the starting point,
   people in the conversation, likes and reposts. It does this as of the start
   of a minute, the first time that minute's ranking is asked for. With the
   points, it notes which posts are left out for everyone (deleted, taken down,
   marked sensitive, held for reports, by a suspended member) and whose authors
   are under 18. The ranking is kept in the API's memory, not in the database.
   Likes and reposts are not counted one by one. Each post already keeps its
   totals, the numbers shown on it (`like_count` and `repost_count`, kept by
   triggers, counting active members only). The ranking takes those and
   subtracts the likes and reposts made since the start of the minute. The
   result is the same count as before, up to the moment, but it reads only the
   few likes since then, from a new index of likes by time (`likes_created_idx`).
2. **When a member opens Discover, their own part.** The API reads only what is
   the reader's: whom they follow, which communities they joined, whom they
   blocked or muted, who blocked them, which authors under 18 follow them, and
   what the people they follow replied to, quoted or reposted in the window. It
   reads each of these by the reader or by the people they follow, never post by
   post. It adds the reader's points to the shared points, leaves out what the
   reader may not see, spreads authors out and keeps the best 100.
3. **A bounded set with the same result.** The reader's points can only raise a
   post. Only posts by people they follow, in communities they joined, or acted
   on by people they follow get any. So those are ranked together with the best
   400 posts of the shared ranking. Any other post scores for this reader what it
   scores for everyone, which is no more than the 401st shared score. If the
   100th post in the reader's list scores above that, no post left out can enter
   the list or change how an author's posts are spread, so the list is the one
   ranking every post would give. If not, for example when the reader blocked or
   muted many of the busiest authors, the API looks at four times as many and
   checks again.
4. **Visitors** get the shared ranking with no reader's part, as before.
5. **Moments are whole minutes.** A first page is ranked as of the latest
   minute whose shared ranking is ready. While a new minute's ranking is being
   worked out, the minute before's is used, so nobody waits for it. Later pages
   and a reload with `at` use the same minute. Each API process keeps the last
   10 minutes' rankings it used. A page from a minute no longer kept (a reload
   after a restart, an old cursor) has that minute worked out again. Only one
   such older minute is worked out at a time, so old or made-up cursors cannot
   pile up work.

`refreshSeconds` (60) replaces `visitorRefreshSeconds` in `DISCOVER_RULES`: it is
now how often the shared part is worked out for everyone, not only for
visitors. The apps do not read the rules; the web's rules page does.

### How the list can differ from today's

For the same moment, the list is the same as before: the same posts, in the same
order, with the same reasons. This was checked on the load test's copy (see
[Measured](#measured)) for 20 members, among them one who follows 2,000 people,
one who follows nobody, one in every community and one who blocked or muted the
100 busiest authors: before and after this change, each got the same 100
posts, in the same order, with the same reasons. It held on the seed as it was,
and again after adding reposts by the people they follow, which named someone
they follow on 4 to 100 of the posts in every list but that of the member who
follows nobody.

What differs:

- **The moment.** Discover is ranked as of the start of a minute, not the
  instant it was opened. A post another member just wrote can take a minute or
  two to appear in Discover. The reader's own posts still show at once, at the
  top. Latest still shows every post at once.
- **What is left out for everyone** is as of when the minute's ranking was
  worked out. So are likes, replies, quotes and reposts by members suspended
  since. These take effect from the next minute's ranking. Some are checked
  again when the page is put together, so they still never show: a post that
  was deleted, taken down, marked sensitive or held for reports since, and a
  post by a member suspended since. Such a post leaves a gap: that page shows
  one post fewer.
- **The reader's own part** (follows, communities, blocks, mutes) is read when
  they open Discover, as before. A follow made within the minute counts at once.
- **Scores** are worked out in the API rather than in Postgres, by the same
  formula. The last digit can differ from what Postgres would give. That matters
  only for a cursor made before this change: its next page may repeat or skip a
  post at the boundary, once. An `at` or cursor made before this change, which
  is not the start of a minute, is read as the start of its minute.

### What changes in public

- `/about/discover`: "Discover is ranked as of the moment you open it" becomes
  "Discover is ranked as of the start of the minute you open it", with "A post
  someone just wrote can take a minute or two to appear". The line on visitors
  becomes: "The points that are the same for everyone are worked out once a
  minute. Yours are added when you open Discover. If you are not signed in, only
  the points that are the same for everyone count."
- The charter, privacy policy, About page and draft constitution do not change.
  Discover uses the same things, and stores nothing about what anyone reads.
- The roadmap entry says that pages are ranked as of the start of a minute.

### Where it runs, now

This replaces "No new table, queue, cache or service" under "Where it runs". There
is still no new table, queue or service. There is a cache: each API process
holds the rankings of the last 10 minutes it used: about 21 MB each, 213 MB for
all 10, at the load test's size. With more than one API process (scaling plan),
each works out its own minutes. The moments are whole minutes, so a later page
served by another process finds, or works out, the same minute, with the same
counts.

There is one new index, `likes_created_idx` on `likes (created_at)` (migration
0063). Every new like adds one entry to it.

### Measured

On 4 December 2026, on the load test's copy: 1 million members, with Postgres
and the API on one Hetzner CCX33 (8 dedicated vCPUs) and the measuring scripts
on a second. The window held about 74,000 posts, with over 3.1 million likes
between them. The seed made no reposts, so the comparison ran twice: on the
seed as it was, and after adding 6,589 reposts, by 2,166 of the people the
measured members follow, on the 300 busiest posts. The tables are from the
second run. The first gave the same lists in about the same times; the member
who follows 2,000 people took 63 ms rather than 101 ms.

**The minute's shared ranking** (`sharedDiscover`):

| | Time | Of it, in Postgres |
| --- | --- | --- |
| The first minute, with Postgres just restarted and the server's file cache empty | 3.7 s | 3.6 s |
| Each later minute | 1.1 to 1.3 s | 1.0 to 1.2 s |
| Each minute while serving ten members at a time (below) | | 1.9 s |
| A minute already kept | under 0.1 ms | none |

Of the 1.1 s, about 0.7 s is finding the window's posts, most of it checking
that each author is active against the 1 million members, and 0.2 s is counting
the people in each conversation. Nobody liked or reposted during the
measurement, so reading the likes and reposts since the moment took under
0.1 ms; each one since adds an index entry to read. On a laptop, before likes
came from each post's totals, the first minute took 13.8 s.

Each minute kept takes about 21 MB of the API's memory, 213 MB for all 10.
Building `likes_created_idx` on the copy's 10 million likes took 2.2 s, and the
index takes 213 MB.

**One member's Discover** (`PostsService.discover`), the median of three, every
member ranked as of the same minute, before and after this change. "After" uses
a minute already kept, as every page but the first in a minute does.

| Member | Follows | Communities | Before: 100 posts | After: 100 posts | After: a page of 30 | Same list |
| --- | --- | --- | --- | --- | --- | --- |
| Follows 2,000 people | 2,002 | 0 | 4,160 ms | 101 ms | 91 ms | yes |
| Follows nobody | 0 | 0 | 4,135 ms | 29 ms | 24 ms | yes |
| Joined every community | 10 | 8 | 4,229 ms | 46 ms | 38 ms | yes |
| Blocked 50 and muted 50 of the busiest authors | 14 | 1 | 4,315 ms | 32 ms | 26 ms | yes |
| 16 others | 5 to 20 | 0 to 2 | 4,053 to 4,280 ms | 26 to 44 ms | 21 to 32 ms | yes |

Before, 3.7 s of the 5.8 s that `EXPLAIN (ANALYZE)` took went to counting the
likes on the window's posts, read from all 10 million likes. After, the
member's own part is one statement: 6 ms on average for the 20 members in the
ten-at-a-time run below, and 62 ms under `EXPLAIN` for the member who follows
2,000 people, most of it reading the 6,396 replies, quotes and reposts those
people made in the window.

**Over HTTP**: `GET /api/v1/feed/discover?limit=30` through the web app, from the
second server, signed in as 20 members in turn (the four above among them), for
one minute one at a time and two minutes ten at a time:

| | Pages a second | Median | 95th percentile | Busiest |
| --- | --- | --- | --- | --- |
| Before, one at a time | 0.2 | 4,479 ms | 5,313 ms | Postgres |
| After, one at a time | 31 | 27 ms | 90 ms | |
| Before, ten at a time | 1.2 | 8,485 ms | 9,637 ms | Postgres, all 8 cores |
| After, ten at a time | 104 | 91 ms | 157 ms | the API process, one core full; Postgres about 5.4 cores |

No request failed. In the ten-at-a-time run the API process's memory reached
730 MB (about 150 MB before this change), while it worked out a new minute
each minute, and settled at 212 MB once the run stopped.

The scripts that took these numbers, and how they were run, are in
`loadtest/discover-compare` at commit dc449fc. They were removed after: they
compare with the ranking this change replaced.

### Consequences of this amendment

- A signed-in page's cost no longer grows with the number of posts in the
  window. It grows with how many people the reader follows and what they did.
- The minute's shared ranking still grows with the window: it reads the
  window's posts, their replies and quotes, and the likes and reposts made since
  the moment. It no longer reads every like in the window. It takes about 1.1 s,
  1.0 s of it in Postgres (3.7 s just after Postgres restarts), at the load
  test's size, once a minute in each API process that serves Discover in that
  minute.
- The API process, not Postgres, is now what limits signed-in Discover: one
  process served about 100 pages a second with its CPU full and Postgres at
  about two-thirds. It also holds more memory than before (see
  [Measured](#measured)).
- A restart loses the kept minutes. A member reading at that moment has their
  minute worked out again on their next page.
- Tests that write a post and expect it in Discover at once now move Discover's
  clock to the next minute (`discoverRankings.now`). The end-to-end test reloads
  Discover until the next minute's ranking has the new posts.

## Amendment, 6 December 2026: one API process works out each minute

### Why

With several API processes on one server ([ADR 0039](0039-several-api-processes.md)),
each process worked out each minute's shared ranking itself. On the load-test server,
with 4 processes, they all started the same minute at the same moment. The query then
took 8.5 s on average instead of 3.1 s, and Postgres spent 170 s on it in the run
instead of 22 s. Signed-in pages were slower with 4 processes than with one.

### Decision

1. **One process works out each minute.** The first process to need a minute's
   ranking claims it in Redis and runs the query. It keeps the result, the minute's
   rows, in Redis for 11 minutes (`hn:discover:rows:<format>:<rules>:<minute>`). Any
   other process that needs that minute meanwhile waits for the rows and reads them
   (`apps/api/src/shared-work.ts`).
2. **Each process still ranks the rows itself** and keeps its last 10 minutes in
   memory, as the 4 December amendment says. Only the query is shared.
3. **The key names the rules.** It holds a short hash of the rules and a format
   number. A release with other rules or another query never reads rows worked out
   by the release before.
4. **Redis is never required.** If Redis is away, or no rows come within 30 seconds,
   a process works the minute out itself, as one process always did. If the process
   doing the work fails, its claim is let go and the next to look takes it on. If it
   stops without letting go, the claim expires after 60 seconds.
5. **Trending posts are shared the same way** (`hn:trending:1`, kept for a minute).
   Each process still keeps the list for a minute, so a list can now be up to two
   minutes old, not one.

### What does not change

- The rules, the points and the moments. Every process ranks a minute from the same
  rows, so a later page served by another process now gets the same counts.
- Nothing new about members is kept. For each post in the window the rows hold its
  ID, its author's and community's IDs, its age in hours, its shared points, whether
  anyone took part and whether its author is under 18: what each process already
  held in memory. A minute's rows took about 1 MB at the load test's size, and
  expire after 11 minutes.

## Consequences

- A post's place in Discover can be worked out by hand from public numbers.
  That also makes it easier to game with coordinated replies and reposts. A
  member counts once per conversation, authors are spread out and reported posts
  wait, which limits it, and moderators see the same numbers.
- Popular posts reach further than they do in Latest. That is the point, and why
  reported posts wait.
- Without a record of what a member has seen, Discover shows the same posts
  again on the next visit until they age out or are overtaken.
- Nothing new is stored, so the data export does not change.

## Not done

- "Show fewer like this": it would need a stored choice per member and post,
  included in the data export. Add it if members ask.
- Skipping posts a member has already seen. Recording reads is a privacy change
  of its own.
- Other sources: people followed by the people you follow, hashtags, a mix of
  communities within a page.
- A learned model. Not before there are far more members, and then only as a
  separate service behind the same interface, with its rules still published.
- The numbers here (72 hours, the points, 1.5, the halving, 100 posts, two
  reports, 2,000 replies) are starting values. Changing one amends this ADR, and
  the rules page shows the new numbers.
