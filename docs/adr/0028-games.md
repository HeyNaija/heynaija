# ADR 0028 — Games: a pluggable section with Chess on Lichess and free-to-play Keno

**Date:** 3 November 2026 · **Status:** Accepted 3 November 2026. Built in seven
phases, 3 to 15 November 2026: the module, the registry, the `games` schema and flag and
a games homepage (1); Chess on Lichess (2, 3 and 6); Keno (4); seasons, the Game Score
and competitions (5); and Trivia (7). Each phase's section below says what it built.
Behind the `games` flag, and `trivia` for Trivia, both off by default in production ·
**Spec:** [docs/games/GAMES.md](../games/GAMES.md), the standing rules for this work

## Decision

HeyNaija gets a Games section to give members reasons to come back:
leaderboards, monthly seasons and competitions, tied into posts and communities.
The launch games are **Chess**, played on Lichess, and **Keno**, built here and
free to play. The section is **pluggable**: a later game is a folder in the API,
a folder in the web app and an entry in the registry, and nothing else.

All of it sits behind the **`games` feature flag** (docs/feature-flags.md): on in
development and staging, off in production until the team launches it. While the
flag is off for a member, or they are not on its allow-list, every `/v1/games` route
answers 404 like an address that does not exist. So did the web's `/games` pages
until 20 November 2026. Since then they follow the rule for every link
(docs/deployment/app-links.md): someone signed out is asked to sign in and comes
back, and a member Games is not open to is told so.

## Why

- The pilot's question is whether members come back (PLAN.md §9). Games give a
  reason to return that is social: results become posts, leaderboards can be
  narrowed to the people you follow or a community, and competitions can belong
  to a community.
- Chess has a free, open platform that already does the hard parts: play, legal
  moves, ratings and fair-play checks. Lichess needs no client secret or app
  registration, and its Board API lets a game be played inside another site.
- Keno is simple, quick on a cheap phone and needs no partner, so it can be built
  here. Played for money it is a lottery that needs a licence in Nigeria, and
  payments are a Phase 1 non-goal, so it is free to play and stays that way.

## How it works

### Architecture

- **API:** `apps/api/src/games/`, a `GamesModule` that imports `core/` (registry,
  manifests, and later seasons, scoring, leaderboards, competitions and post
  hooks), `chess/` and `keno/`. Until now the API had one flat `AppModule`; the
  settings, database, sign-in guards, invites and rate limiter it needs now live
  in a global `PlatformModule` (`apps/api/src/platform.module.ts`), so feature
  modules can use them. Nothing else moved.
- **Registry in code.** Each game has a manifest (slug, name, tagline,
  description, cover, status `live`, `beta` or `coming_soon`, ranking by rating
  or points, whether it has competitions, and the providers that give the core its
  stats and standings). `core/registry.ts` lists them. The API is the source of
  truth for a game's status; the web app reads the manifests from
  `GET /v1/games`, without the providers.
- **Web:** `apps/web/app/(main)/games/`, inside the normal shell. Each game's
  client code is loaded only on its own pages, so `/games` stays light.
- **Database:** a separate Postgres schema, `games`, kept apart from the social
  tables as `restricted` is (ADR 0005), though unlike `restricted` it is not a
  privacy boundary. Migration `0046_games_core` creates the schema and the shared
  tables: `game_profiles`, `seasons`, `season_scores`, `competitions`,
  `competition_entries` and `game_events` (append-only, the audit trail and the
  source of game posts). Chess and Keno add their own tables in their phases.
  `game` columns are plain slugs with no constraint, so a new game needs no
  migration; services check slugs against the registry.
- **Standings are precomputed** (a BullMQ job or a refreshed table), never worked
  out with heavy queries when a page loads.
- **Safety:** blocks and mutes apply to leaderboards, challenges and game posts as
  they do to feeds. Suspended members cannot use any Games route (`SessionGuard`)
  and will not appear on leaderboards.

### The switch

Games is the `games` flag in `apps/api/src/flags/registry.ts`, following the
repository's feature flags (docs/feature-flags.md). *Amended 3 November 2026:* phase
1 was first built with `GAMES_ENABLED` and `GAMES_MEMBERS` environment settings,
because that was the only pattern in `main`; on merging `staging`, which has the
flag system, Games moved onto it as GAMES.md asks ("following however the repo
already gates features").

- Defaults follow the flag policy: on in development and staging, off in
  production until launch, when a site moderator turns it on from Moderation,
  Feature flags, with no deploy. The same page can keep it to named members (an
  allow-list), which is how a launch can start small.
- Every Games route is `@UseGuards(SessionGuard, FeatureGuard)` with
  `@Feature('games')`: a member the flag is off for gets a 404.
- `GET /v1/me` returns `features.games` with the other flags. The web app shows
  the Games link only when it is true: last in the sidebar, so that when it appears
  as the page fills in only the compose button below it moves, and in the account
  menu on phones, which have no sidebar. `apps/web/proxy.ts` rewrites `/games/*` to
  the missing page for anyone else, failing closed (`lib/games-gate.ts`).
- Games is for members only: a visitor with no session always gets the missing
  page.

Turning the flag off deletes nothing.

### The Lichess dependency

- Lichess owns chess, ratings and anti-cheat; HeyNaija owns the social layer.
  Lichess is the source of truth for legal moves and results.
- Linking uses OAuth2 with PKCE through the web app's single origin. Only the
  scopes needed are asked for: `challenge:read`, `challenge:write` and
  `board:play` first; team and tournament scopes only when community tournaments
  are built. Unlinking deletes the token.
- Tokens are encrypted at rest and never sent to the browser. The repository
  has no encrypted-column helper yet (ADR 0005 lists encrypted columns as unbuilt),
  so phase 2 adds one, with its key from the environment.
- Lichess rate limits are respected: one request at a time per member, and back
  off on 429.
- The board uses chessground and chessops. They are GPL-3, which can be combined
  with HeyNaija's AGPL-3.0-or-later.
- If Lichess is down or changes its API, members can still play on lichess.org.
  Here, cached ratings and challenges go stale until it is back.

### Keno is free to play only

- **No money anywhere.** Members get free tokens each day. Tokens and points can
  never be bought, transferred or redeemed for anything of value. Any proposal to
  attach prizes needs legal review first.
- Rounds are shared and global, drawn by a BullMQ repeatable job (every 5 minutes
  by default), idempotent and safe across restarts. Draws happen only on the
  server.
- **Provably fair:** before a round, SHA-256(serverSeed) is published; after it,
  the seed is revealed and the numbers are derived from the seed and the round
  id, and a public page lets anyone check a round.
- A daily cap uses the existing Redis rate limiter.

## Phase 2: linking Lichess, ratings and challenges (3 November 2026)

Built on the decisions above, with these choices made by the owner before it
started: tokens encrypted with a key from the environment, the challenge
notification in the app, by email and by push (and optional, like the others),
any two members who have both linked Lichess may challenge each other, linking
only on the chess page, and Chess marked Beta on /games.

### Linking (OAuth2 with PKCE)

- "Connect Lichess" on /games/chess asks the API for an address
  (`POST /v1/games/chess/link`) and sends the member there. Lichess knows
  HeyNaija by its host (`client_id` is the host of `WEB_PUBLIC_URL`: heynaija.ng
  in production), with no secret and no registration, and asks only for
  `challenge:read`, `challenge:write` and `board:play`.
- Lichess sends the member back to `/games/chess/callback`, a route handler in the
  web app, which passes the code and state to the API with the member's session.
  The browser never holds a token.
- The state and the PKCE verifier are kept in Postgres
  (`games.lichess_link_attempts`), not a cookie or Redis: the state only as a
  SHA-256 hash, the verifier sealed, for ten minutes, deleted as it is used, and
  only for the member who started it. A replayed or someone else's callback does
  nothing.
- One Lichess account belongs to one member. Unlinking revokes the token at
  Lichess where it can, and forgets it either way.
- *Added 15 November 2026, for the apps:* an app asks with `?return=app`. The state
  then starts `app.` and Lichess returns the member to `/lichess/return`, a web
  route outside `/games` that finishes nothing: it passes the code and state on to
  `ng.heynaija.app://lichess/return`, and the app calls `link/complete` with its own
  session. The mark is inside the hashed state, so it cannot be added or removed on
  the way back, and the code exchange uses the same return address. The phone's
  browser has no HeyNaija session, which is why the web callback cannot be used.

### Tokens at rest

`GAMES_TOKEN_KEY` (32 bytes as 64 hex characters, made by `pnpm infra:env` and
`infra/deploy/gen-env.sh`) seals tokens with AES-256-GCM (`TokenBox`), with the
member's id bound in, so a sealed token copied to another member's row does not
open. Boxes carry a version (`v1.`) so the key can be changed later. Without the
key, linking is simply not offered. **Losing the key loses nothing but the
links:** every member connects Lichess again.

### Ratings

Blitz, Rapid, Classical and Correspondence ratings are read when an account is
linked, on demand (a Refresh button, six times an hour), and every six hours by a
BullMQ job that reads up to 300 accounts in one call to Lichess's public
`/api/users`, which needs no token. They are shown on the chess page and, to
members with Games, on profiles, with the Lichess username: it is public on
Lichess already. Since 12 December 2026 a profile shows them only when the member
has chosen to (see "Games on profiles").

### Challenges, made on Lichess only when accepted

A challenge is a row here (`games.chess_challenges`) until the challenged member
accepts. Then the API makes the challenge on Lichess with the challenger's token
and accepts it straight away with the other's; the Lichess challenge id is the
game. If accepting fails it withdraws the Lichess challenge and the one here stays
open. Why: an unaccepted challenge on Lichess runs out on Lichess's own timetable,
and a member deciding tomorrow would find nothing there; holding both tokens, the
API can make the game at the moment both have said yes.

- Rated or casual, a colour, and one of a fixed list of time controls the Board
  API allows for direct challenges: Blitz 3+2, 5+0, 5+3; Rapid 10+0, 10+5, 15+10;
  Classical 30+0, 30+20; Correspondence 1, 3, 5 or 7 days a move. No Bullet. The
  API refuses anything else, and the page offers exactly this list.
- Both members must have linked Lichess and have Games, and neither may block the
  other; a blocked member reads as one who has not linked. One open challenge per
  pair. An open challenge runs out after a day (a week for correspondence),
  worked out when read: nothing sweeps it.
- One Lichess request at a time per member: each member's calls take a Postgres
  advisory lock. A 429 from Lichess is passed on as "try again in a minute", and
  the scheduled job stops until its next run.
- The notification (`chess_challenge`) says who and what game, links to the
  challenge, and disappears once the challenge is settled or runs out, so it is
  never emailed or pushed late.

## Phase 3: playing and watching here, Chess Arena and results (3 November 2026)

Owner's choices before it started: game threads grouped in a community of their
own, **Chess Arena**, looked after by an automated account, **The Arbiter
(`@arbiter`)**; a thread only when the challenger asks (a box, ticked by default);
the result as The Arbiter's reply in that thread; live games listed on the chess
page and shown on profiles.

### Live games without a stream to the browser

Nothing in HeyNaija streamed to the browser, and in deployment it would not get
through unchanged: nginx buffers responses and closes one with nothing sent for 60
seconds, and the web app compresses what it passes on. So the browser **long-polls**:
`GET /v1/games/chess/games/:id?after=<version>` answers at once if the game has
changed since that version, and otherwise waits up to 25 seconds for the next
change. One plain answer at a time; nginx, Cloudflare and the web app need nothing
new.

On patchy mobile data a reply can be lost on the way while the client still
thinks the request is open (a Trivia player on 3G missed whole questions that way,
22 November 2026). A move has no set time to come, so the game page and the app
give up on a request and ask again (`apps/web/lib/chess-wait.ts`, the app's
`ChessWait.kt`): after 10 seconds in a game with a clock, and after 30 seconds in
a correspondence game. The server answers at once if the game moved on meanwhile.
A player's own move, draw offer, resignation or abort comes back from Lichess
within a moment, so if no reply has brought it 3 seconds after Lichess took it,
the client asks again then. While a game goes on, a failed request is tried again
within 2 seconds. The app sets its socket limit on purpose: OkHttp's default of 10
seconds had cut every Android wait short, and each cut was then treated as an
error with a growing pause.

A request starts listening for the game's changes before it reads the game
(4 December 2026). It used to start after. A move that came in during the read
then sent its NOTIFY too early, and the page saw the move only when it gave up on
the request, or after 25 seconds. Trivia's long-poll had the same fault.

The streaming happens between servers. For each game being played, one BullMQ job
(`GameWatcher`, with the game's id as the job id, so one per game however many API
processes there are) holds the Board API stream open with a player's token, keeps
`games.chess_games` up to date and raises `version`, and sends
`pg_notify('chess_game', id)`. Each API process keeps one `LISTEN` connection
(`GameEvents`) and wakes its waiting requests. A dropped stream is opened again,
backing off; when the API starts it picks up every unfinished game.

Players move, offer, accept or decline draws, resign and abort with their own
token (`/move`, `/draw`, `/resign`, `/abort`); Lichess decides what is legal and the
board goes back if it says no. "Either colour" is settled before the game is made
on Lichess, so HeyNaija knows who is white. The board is chessground and chessops,
loaded only on a game page (`import()`), as the Gists audio library is; they are
GPL-3.0-or-later and named on `/licence`. The board's squares use the existing
tokens. A challenger is told when their game starts (`chess_game_started`, in the
app, by email and by push, under the same Settings box as challenges).

### The Arbiter, HeyNaija's first automated account

Every post has a member as its author, and there is no system account. Posting a
game's thread in a player's name would have them say something they did not
write; a person moderating Chess Arena is not needed yet. So HeyNaija has its first
automated account: The Arbiter. It is a member row with a fixed id, made when the
API starts (`ensureArena`) together with Chess Arena and its place as Chess Arena's
moderator. It has no sign-in: nothing in Kratos, so nobody can sign in to it, and
its handle is reserved (`RESERVED_HANDLES`), so nobody can take it. It carries an
`automated` badge, shown as "Automated" beside its name on posts and "Automated
account" on its profile, and is notified of nothing. (Changed on 15 November 2026,
by the owner, for all of HeyNaija's automated accounts: posts show an official
tick, a shield so it is not read as the NIN identity tick, and tapping it says
"Official HeyNaija account" and "Automated: nobody signs in to it"; the profile
shows the tick and "Automated account".) If someone already had
`@arbiter`, it takes `@arbiter_hn` and leaves theirs alone.

In Chess Arena only The Arbiter starts posts; members reply, without joining. The
Arbiter never takes moderation actions: reports about Chess Arena reach the site
moderators, who already cover every community, until a person is appointed.

### Spectators' replies hidden from the players

While a game is on, replies in its thread by anyone but the two players are
hidden from the two players: one predicate (`hiddenFromPlayer`) in the query every
post goes through for display, in thread replies, in reply previews and quotes,
and in reply and mention notifications, which wait until the game ends rather than
being lost. Once it ends, everything shows. The page says plainly it is a courtesy,
not anti-cheat: anyone can watch on lichess.org. Known limit: a post's reply count
includes the hidden replies, so the players can see that people are talking, not
what they say.

### When a game ends

The watcher sees Lichess's final status and, once: marks the game finished, reads
both players' new ratings, writes a `chess_game_finished` event per player (what
phase 5 will score) and the all-time tallies in `game_profiles`, and has The Arbiter
reply in the thread with the result and the rating changes.

## Phase 4: Keno, free to play (3 November 2026)

Built on "Keno is free to play only" above, with the numbers chosen by the owner:
20 free tokens a member a day, reset at midnight Lagos time; a draw every five
minutes; standings for this month and all time; no Keno posts yet.

### Rules

- Numbers 1 to 80, 20 drawn a round. A ticket is 1 to 10 numbers for one round and
  costs one token; a member may play several tickets in a round. Unused tokens do
  not carry over.
- Tickets go into the next round until 15 seconds before its draw; after that, into
  the round after.
- Points come from a table in code (`keno/payouts.ts`, version `v1`), the shape of
  a common casino table, scaled to points. Each ticket keeps the version it was
  played under, so a new table only changes tickets played after it.
- Settings: `KENO_DRAW_EVERY_MS` (default 300000) and `KENO_DAILY_TOKENS`
  (default 20).

### Provably fair

- Rounds are made two ahead, each with a fresh 32-byte random seed and its SHA-256
  published at once, so a round's hash is public before any ticket for it can be
  bought. Until the draw the seed is sealed with `GAMES_TOKEN_KEY` (TokenBox, bound
  to the round's time) when that key is set, and kept as it is otherwise; it never
  reaches a browser before the draw.
- The numbers come from the seed and the round number alone: for counter 0, 1, 2 …,
  HMAC-SHA256 with the seed as key and `"<round>:<counter>"` as message, read as
  eight unsigned 32-bit big-endian numbers; each below 4,294,967,280 (80 × 53,687,091,
  so every number is equally likely) gives (value mod 80) + 1, skipping numbers
  already drawn, until there are 20 (`keno/draw.ts`).
- Each round's page shows its hash, its seed after the draw and its numbers, checks
  them in the browser with Web Crypto (the same steps, `_components/fair.ts`, tested
  against the same examples as the server), and gives a one-line Node.js command
  that checks it without HeyNaija's page.
- Known limit: whoever runs the servers could read a sealed seed before its draw
  (they hold the key). What the commitment guarantees is that nobody can change the
  numbers after tickets are in: any change would no longer match the published hash.

### The draw job

- A BullMQ job scheduler (`keno-draws`, `every: KENO_DRAW_EVERY_MS`, which BullMQ
  lines up with the clock) runs one job per interval however many API processes
  there are. Each run (`KenoService.tick`) draws every round that is due, each in
  one transaction that takes the round with `FOR UPDATE SKIP LOCKED` and scores its
  tickets, then makes sure the next two rounds exist (a unique `draws_at` keeps them
  single). A run that comes twice, or late, changes nothing.
- The API runs it on start too, so a round missed while it was down is drawn then,
  with its tickets, and its page says it was drawn late.
- It does nothing while the `games` flag is off for everyone, as in production, so
  no rounds pile up there (`FeatureFlags.onForAnyone`).

### Tokens: Postgres decides, Redis first

GAMES.md asks for the daily cap on the existing Redis limiter. Its windows start
at a member's first action, not at midnight, and it has no "how many left", so:
buying a ticket takes the member's advisory lock and counts their tickets since
midnight in Lagos in Postgres, which decides and gives the "14 of 20 tokens left
today" figure, and survives Redis being down. Before that, the Redis limiter counts
a burst limit (30 a minute) and an outer bound on the day, under a key that carries
the Lagos date, so its window is that day.

### Scores and standings

When a round is drawn, in the same transaction: the member's all-time Keno stats
in `game_profiles` (rounds, tickets, points, best match), their points this month
in `season_scores` (a `seasons` row for the Lagos month is made if needed; XP stays
0 until phase 5), and one `keno_round_played` event per member per round. The
leaderboard reads only these rows: this month from `season_scores`, all time from
`game_profiles` with an index on its points. Blocks either way and inactive members
are left out, ties share a rank, and the member's own row shows wherever they
stand. The games homepage shows this month's top five.

## Phase 5: seasons, the Game Score, scoring explainer and competitions (4 November 2026)

With these choices by the owner: the XP table below, competitions for Keno only
until chess tournaments arrive with Lichess team linking (phase 6), results posted
by The Arbiter in a new Game Night community, and the explainer kept behind the
`games` flag until launch.

### Seasons and XP

- A season is a Lagos calendar month (`core/seasons.ts`), made on demand. All-time
  totals are kept beside it and never reset.
- XP rules live in one place, `core/scoring.ts` (`XP_RULES`, `xpFor`):
  - chess: 10 XP for a game played to the end, +10 for a win, +5 for a draw, 0 for an
    aborted game; rated and casual count alike;
  - Keno: 2 XP for each round a member has a ticket in, +1 per 10 points scored in
    it, at most +20;
  - competitions: 5 XP for playing in one, +100 / +60 / +40 for 1st / 2nd / 3rd, +20
    for 4th to 10th.
- XP is stored on the `game_events` row (`xp`) and added to the totals in the same
  transaction that writes the event: `season_scores.xp` per game and season,
  `game_profiles.stats.xp` per game for all time, and `games.xp_totals` (member,
  period, xp) for the Game Score per season and for all time. An event is counted
  exactly once because its XP and the totals change together.
- Events from phases 3 and 4 had no XP. On start the API scores any event whose
  `xp` is null, in batches taken with `SKIP LOCKED`, so the backfill is safe to run
  again or in two processes.
- `/games/scoring` ("How games scoring works") reads the same rules from
  `GET /v1/games/scoring`, so the page cannot state a number the scoring does not use.

### Leaderboards

`core/leaderboards.ts` serves every board from the precomputed rows: the Game Score
(`xp_totals`), Chess (XP in chess) and Keno (points), for any season or all time,
for everyone, the people the viewer follows (and them), or the members of a
community. Blocks either way, mutes and inactive members are left out, as from
feeds; ties share a rank; the viewer's own row is always given. The Keno board of
phase 4 now uses it too, which adds mutes to it.

### Competitions

- Site moderators make them (`/games/competitions/new`, linked from Moderation):
  a name, the game and format (`keno_points`: most Keno points from tickets in
  rounds drawn during the play window), who can enter (open, one community, or by
  invitation: `games.competition_invites`), the entry window and the play window.
  They can be saved as drafts, changed until entry opens, published and cancelled.
- A BullMQ job scheduler (`games-competitions`, every minute, one run however many
  API processes) moves them on: open → live at the start; finished once the end
  has passed and every Keno round drawing before it is drawn. It does nothing while
  Games is off for everyone.
- Members enter or withdraw while entry is open. Live scores are kept as rounds
  are drawn: the Keno draw adds each entrant's points from that round to
  `competition_entries.score` in the same transaction.
- Finishing (once, `SKIP LOCKED`): places by score, ties sharing; only members who
  played get one; one `competition_placed` event each, with its XP; then The
  Arbiter posts the top ten (names, not @handles, so nobody is pinged) in Game
  Night, or in the competition's own community. A competition nobody played
  finishes with no post.
- No notifications yet: entrants follow the page, and the result is a public post.

### Game Night and The Arbiter

Game Night (`game-night`) is made on start beside Chess Arena, with The Arbiter as
its moderator. Only The Arbiter starts posts in either (`ARBITER_ONLY` in
`chess/arena-ids.ts`); members reply, and composers do not offer them. The
Arbiter's bio now says it posts game threads and results for HeyNaija Games.

### Games homepage

Your Game Score this season, your rank and your all-time XP; the season
leaderboard with a tab per board; live and upcoming competitions; and The
Arbiter's latest posts from Game Night and Chess Arena, through the normal post
list so blocks and mutes apply.

## Phase 6: community Lichess teams and tournaments (5 November 2026)

A HeyNaija community can link a Lichess team and run Arena and Swiss tournaments
for it. The owner chose: a moderator of the community who leads the team on
Lichess links it and makes its tournaments; games are played on lichess.org;
Arena and Swiss; Game Score XP for places only.

### Linking a team

- `games.community_teams`: one team per community and one community per team,
  with the team's name and size as Lichess last said (read again on view at most
  once an hour), and who linked it.
- To link, the member must moderate the community, have Lichess connected, and be
  listed by Lichess as one of the team's leaders (`GET /api/team/{id}`, public).
  Lichess lists only leaders who are publicly visible; a hidden leader cannot link.
- A community moderator or a site moderator can unlink. Tournaments already made
  run to the end and finish as usual.

### Permission to make tournaments

Making a tournament needs `tournament:write`, which only moderators who run
tournaments are asked for: "Allow tournaments" on the community's chess page runs
the usual PKCE linking with the extra scope (`lichess_link_attempts.scopes`
remembers what was asked), and the new token replaces the old one. The scopes
granted are kept on `lichess_accounts.scopes`. A cookie brings the moderator back
to the community's page from the callback.

### Tournaments are competitions

- Made on Lichess first, with the moderator's own token, after checking again that
  they lead the team: an Arena (`POST /api/tournament`, entry limited to the team
  with `conditions.teamMember.teamId`) or a Swiss (`POST /api/swiss/new/{team}`).
  Then a chess competition for the community: format `lichess_arena` or
  `lichess_swiss`, the tournament's id (`competitions.lichess_tournament_id`) and
  its settings. If saving it fails, the tournament is ended on Lichess.
- What is offered is what Lichess accepts: names of 2 to 30 characters; the clocks
  in `TOURNAMENT_CONTROLS` (Blitz, Rapid and Classical; no Bullet, since games are
  not played through the Board API here, Blitz is fine); Arena lengths that leave
  room for 3 to 150 games (Lichess's rule); 3 to 15 Swiss rounds; a start 10
  minutes to 60 days ahead. Lichess allows 12 tournaments a day per account; so
  does `chessTournament`.
- Members join and play on lichess.org (they must be in the team). HeyNaija has no
  Enter button for these: the HeyNaija members of the community who have connected
  Lichess are matched from the results.
- A job scheduler (`chess-tournaments`) reads the state and results of tournaments
  that have started, from Lichess's public endpoints, at most every
  `CHESS_STANDINGS_EVERY_MS` (two minutes) each and 20 a run, oldest first, and
  stops the run if Lichess says to slow down. Each read replaces the competition's
  entries with the matched members (score; Swiss points doubled so half points are
  whole; and their rank on Lichess, `competition_entries.source_rank`).
- When Lichess says it has finished, it finishes as any competition, but placed in
  Lichess's order (its tiebreaks), with no shared places; the usual placement XP,
  and The Arbiter's post in the community with the Lichess link. A tournament
  Lichess has not finished a day after it was due is finished from the last
  standings read, and the post says so.
- Its maker (while still a moderator of the community) or a site moderator can
  cancel it; it is ended on Lichess with the maker's token when that works, and
  the page says when it may still run there. The Keno cancel route refuses
  tournaments so this one is always used.

## Phase 7: Trivia (15 November 2026)

Hosted, live trivia rounds, anime first (plan: `trivia-plan.md` outside the
repository). The owner chose: hosts are site moderators who are adults by their
stated age; live rounds first, with multiple-choice and typed questions; 10 points
a right answer and 5, 3 and 2 more for the first three; results posted by The
Arbiter in the round's community or Game Night; minors as "a member" in those
posts; text only and no prizes; hosting on the web, playing on the web and in the
apps.

### Rounds and questions

- `games.trivia_rounds` (host, optional community, title, start time, seconds a
  question, whether it goes on by itself, status, The Arbiter's thread and result
  posts, a `version` for long-polls), `games.trivia_questions` (position, kind,
  prompt, choices and the right one, or accepted answers; when it opens and closes,
  by the database's clock; when it was judged or voided; the first three; counts),
  `games.trivia_answers` (one per member per question) and `games.trivia_results`
  (a member's points, right answers, firsts, time and place in a published round).
- Status: `draft` (the host's alone) → `scheduled` (The Arbiter's thread posted)
  → `live` (a question has been opened) → `reviewing` (every question asked, or
  ended) → `published`; `cancelled` from any but the last. Nothing about a round
  changes once a question has opened.
- The host opens each question. Its `opens_at` is `clock_timestamp()` plus three
  seconds and `closes_at` that plus the round's seconds, so every screen counts
  down from the same moment. With `auto_advance`, judging a question schedules the
  next one eight seconds later.

### Who was first

The answer insert carries its own check: `insert ... select ... where opens_at <=
clock_timestamp() and closes_at > clock_timestamp() for share on conflict ...`, with
`answered_at` defaulting to `clock_timestamp()` and an identity `seq` breaking an
exact tie. An answer that arrives a microsecond late is refused by the same
statement that would have written it. A typed answer is final (`on conflict` does
nothing); a choice can be changed while the question is open (owner, 19 November
2026): the conflict updates the choice with a new `answered_at` and `seq`, so the
last choice counts at the time it was made, and the same choice again changes
nothing. `for share` holds the question row while the answer is written, so judging
(`for update skip locked`) leaves it to the next caller instead of reading a choice
that is being replaced; the phone's clock and the order requests
arrive in never count. Answers are rows, not posts, so nobody reads them before the
question closes; a question's text is sent only once `opens_at` has passed by the
database's clock (the round view returns `serverTime` for the countdown), and each
member gets the choices in their own order (seeded by question and member) so
"the second one" helps nobody.

### Judging

- A question is judged once its time is up, by whichever comes first: a player's
  long-poll, the host's next action, or the `trivia-tick` job scheduler (every 30
  seconds). `select ... for update skip locked` makes it once only across API
  processes. Judging marks every answer, places the right ones by `answered_at`
  then `seq`, gives `10 + 5/3/2` points, and The Arbiter adds an update to the
  thread's story with the question, the answer and how many got it (20 November;
  at first it was a reply).
- Typed answers are normalised (NFKD, accents off, lower case, a leading "the"
  dropped, letters and digits only) and match an accepted answer exactly, or within
  one edit from 6 letters and two from 12 (Damerau-Levenshtein).
- Review: after the last question the host has 15 minutes. Accepting a group of
  wrong answers (by their normalised form) makes them right and works the places
  out again, which can change who was first; voiding a question gives it no points.
  The host's view counts answers in each group written within 0.6 seconds of the
  question opening, as a hint of automation. Then the host publishes, or the tick
  job does.

### What a waiting page reads (4 December 2026)

The load test of 4 December 2026 found each waiting page read the whole round again
after every change: 12 to 15 statements, with the standing of everyone who had
answered. Lateness grew by about 2.4 ms a player, and one API process held 500
players at most. So the round view is now read in two parts:

- **The shared part** is what every player sees alike: the round, its questions, the
  last answer shown and everyone's standing. It is read once per version of the
  round, in one snapshot (`repeatable read`), and kept in the API process's memory.
  Requests that need it while it is being read wait for that read.
- **The player's own part** is read on each request, in one statement: the round's
  version, the database's clock, the player's answers, and the members they blocked
  or who blocked them. Blocks come out of the standings per request, so a block
  counts from the next request.
- Both parts must be of one version. If the round changed between the two reads,
  the player's part is read again.
- A kept copy is used for at most 5 seconds. Every change the Trivia service makes
  raises the version, but a few are made elsewhere: an erased account, a new display
  name, a suspension. Those show within 5 seconds.
- When many pages find a question due at the same time, they share one judging in
  each API process. Judging writes every answer's result, points and place in one
  statement, not one per answer. The Arbiter's update to the thread follows without
  holding the pages back.
- Pages that wake at the same moment are spread out at random: about 0.25 ms for
  each page waiting, and at most half a second. So 2,000 pages are answered over
  half a second instead of all asking at once, and answers being sent still get
  through. The order is new each time, so no player is always last.

### Results

Publishing writes `trivia_results` (places by points, then by less time on right
answers, ties shared), adds each member's points to the season's `trivia` scores
and `game_profiles` stats, and records a `trivia_round_played` game event: XP 2,
+1 a right answer, +2 a first, at most +20. The Arbiter posts the top ten as an
update to its thread (below, 19 November), and replies under that with the first
right answer on each question and its time, by display name; a member under 18 or
a deleted account is "a member". Once only: the publish takes the round's row with
`skip locked` and needs it to be `reviewing`.

### Flags, limits and safety

- `trivia` flag (on in development and staging, off in production), on top of
  `games`. A game's manifest may now name its own flag; `/api/v1/games` leaves the
  game out while it is off for the member.
- Rate limits: `triviaAnswer` 60 a minute (choices can be changed), `triviaHost` 120 an hour,
  `triviaRound` 10 rounds a day.
- A member blocked by the host, or who blocked them, does not see the round and
  cannot answer. A round whose host does nothing for 10 minutes ends by itself.
- Hosting needs `trivia_host` adult assurance (`declared`, as Gists' hosting).
  Who hosts where: below, 12 December 2026.

### Pictures (16 November 2026)

At the owner's request a question may have one picture (the first release was
text only), on the web and in the apps.

- It is an ordinary post image (`/v1/me/images`): the same size limit, the same
  checks before it is used (Arachnid Shield's hash match, then resizing to 640
  and 1600 pixel WebP), and a description for screen readers, which the host must
  write. `trivia_questions.image_id` points at it and `image_alt` holds the
  description.
- Only a ready image of the editor's that no question uses yet, or one already on
  the round, can be put on a question, and each on one question only.
- It is sent like the question's text: never before the question opens, so nobody
  has its address during the countdown. While the question is open, pages load
  the 640 version only, so a slow phone is not also fetching a large file against
  the clock.
- The abandoned-upload sweep leaves an image alone while a question has it. When
  the question closes, the image goes on The Arbiter's update with the answer, so
  the talk under it shows what was asked; from then on it is that post's, reported,
  removed and erased with it like any post's image. A question voided before it
  closes has no answer posted, so its picture is shown nowhere.

### The poster (11 December 2026)

At the owner's request a round may have a poster: the picture on The Arbiter's
thread, the post that announces the round. Without one the thread is posted as
before, with no picture.

- It is an ordinary post image, like a question's picture: the same upload, the
  same checks before it is used (Arachnid Shield's hash match, then resizing), and
  a description for screen readers, which the host must write.
  `trivia_rounds.poster_image_id` points at it and `poster_alt` holds the
  description (migration 0067).
- Only a ready image of the editor's that no round or question uses yet, or one
  already on the round, can be its poster. It cannot also be one of the round's
  question pictures.
- The abandoned-upload sweep leaves it alone while a round has it. When the round
  goes on the schedule, it goes on The Arbiter's thread in the same transaction as
  the post; from then on it is that post's, reported, removed and erased with it
  like any post's image. In feeds and on the thread it is drawn like any post
  picture, within the post-media height (320 on phones, 420 on wide screens).
- The Arbiter's posts are never edited, so once the round is on the schedule its poster stays
  as it is: the API refuses another one (`not_editable`), and the form shows it
  without the means to change it. A round put on the schedule without a poster
  stays without one.
- Only The Arbiter's thread shows it. The round's page, the Trivia list and the
  apps' round screen do not (the apps show it on the post, like any post's
  picture). The apps have no form for writing rounds, so nothing changed there.

### Results as a story update (19 November 2026)

At first the results were a reply in the round's thread. Feeds list top-level
posts only, so they reached nobody who did not open the thread again, and the
round left feeds once it had been announced. The results are now an update to
the thread's story ([ADR 0024](0024-stories.md)):

- The top ten is posted with `storyOf` the thread. The round comes back to the
  top of Latest, Following and its community at that time, as the newest update
  under a box of the announcement, and the story's followers are told
  (`story_update`). The first right answer on each question is a reply under the
  results, so talk about them goes there, apart from the answers' replies.
- A new start time is an update too, since people planning to play need it.
  Other changes (title, seconds, how many questions) stay replies.
- A round with no thread, or whose thread has been taken down or deleted (an
  update needs its first post live), gets its results as a post of its own in
  the round's community or Game Night, as before.
- Members are not made to follow a round's story by playing it: players are on
  the round's page when the results come out.

**Each question's answer too (20 November 2026).** With only the results as an
update, the owner found the story showed one thing, while its point is to show
how something went. Each question's answer is now an update as well, so the
story reads as the round did: a new time if there was one, each question with
its answer, then the results.

- Talk about a question goes in the replies to its own answer, not all together
  under the announcement. The announcement says so.
- Followers are told of every update, answers included. The owner's call: a
  member who taps Follow story has asked for each one. A round of ten questions
  can mean ten notifications in a few minutes.
- The feed shows the round once, at its newest update, so it stays one card that
  moves up as the round goes on.
- On the story page, more than four updates fold: the announcement, "Updates 1
  to N" folded, then the newest three (ADR 0024).

### Questions from a file (20 November 2026)

At the owner's request a host can bring questions in from a JSON file instead of
typing each one, and take a round's questions out again.

- **Import** is in the round form, new or edit. The browser reads the file; the
  API is unchanged and checks the round on save as before. The file's questions go
  after those already in the form, and an empty question makes way. A title in the
  file fills an empty Title box. The file is checked against the API's limits
  first, and every problem is listed by question number, so nothing is cut or
  guessed. A choice question's `answer` is the right choice's text, not its
  number, so it cannot point at the wrong one.
- **Download questions** is on the host's console, for a round in any state, so a
  finished round can be used again. It includes spellings the host accepted
  during review.
- **Pictures are not in the file.** Each uploaded picture can be on one question
  only, so a file cannot carry it to another round. The host adds pictures in the
  form after importing.
- The format is `{ "format": "heynaija-trivia", "version": 1, "title", "questions":
  [{ "question", "choices" + "answer" | "answers", "note" }] }`. Import also takes
  a file without `format` and `version`, or a plain list of questions, since hosts
  write these by hand. `apps/web/lib/trivia-file.ts` reads and writes it.

### The waiting room (11 December 2026)

The owner asked to see who is waiting before a round starts. The server knew
nobody until they answered, but every open round page already asks the round's
long-poll at least every 25 seconds. That ask is the sign that a member is here.

- **Kept in Redis, not the database.** Per round, two sorted sets: when each
  member joined and when they last asked (`trivia:lobby:{<round>}:joined` and
  `:seen`). Each ask from a member who can play, while the round is scheduled,
  marks them here; one not seen for 40 seconds is swept out; both sets expire 40
  seconds after the last ask. No migration, nothing to export or erase: the
  sets are gone within a minute of a member leaving. Several API processes share
  them. One Lua script per step keeps each change whole.
- **Leaving** is its own call, `POST /v1/games/trivia/rounds/:id/leave` (204, no
  body), sent when the page closes (`sendBeacon`) or the app's round screen goes
  for good. A page in a background tab, or an app in the background, only stops
  asking, and drops out after 40 seconds.
- **Waking the others, bundled.** A change (an arrival, a leaving, a sweep) raises
  the room's stamp and sends the round's NOTIFY, at most once every 3 seconds, or
  5 ms for each member waiting up to 10 seconds. A change inside that gap is
  marked due and sent when it ends. The NOTIFY is only sent while the round is
  scheduled, so a leaving after the first question wakes nobody.
- **Lost wakes.** The round's reply carries `lobby: { stamp, waiting, people }`.
  A page sends the stamp it shows as `lobby=` with its next ask, and a newer stamp
  answers at once, as `after` and `has` do.
- **Read once per stamp.** Each API process keeps the room it last read for each
  round, by stamp, for at most 30 seconds (1 second for an arrival, so a newcomer
  sees the others), and requests that need it while it is read wait for that read.
  It reads at most 1,000 ids, the newest, and their names from `members`
  (active, not deleted).
- **Per viewer**, as the leaderboards: the viewer first ("You"), then the others
  newest first, leaving out members the viewer blocked or who blocked them, members
  they muted, and suspended or deleted accounts; at most 12 faces in all, and
  `waiting` counts the rest. Hosts read the room without joining it. Members under
  18 show as in the standings.
- **Redis away** means `lobby: null`: the round goes on without a waiting room.
- Older apps send no `lobby` and do not show the room, but still count as waiting.

### Community moderators host (12 December 2026)

The owner asked for community moderators to run Trivia nights in their own
communities, without making them site moderators. One rule now decides who may
run a round (`TriviaService.hostRights`, read again on every action):

- **Site moderators** who are adults, by their stated age (`trivia_host`), may host
  anywhere and run every round, as before.
- **Community moderators** who are adults may host in the active communities they
  moderate, and run every round there, whoever wrote it, drafts included. Any
  number of moderators share a community's rounds.
- **Game Night** rounds (no community) are run by site moderators and by the Game
  Night community's own moderators. A form that names `game-night` makes a round
  with no community, as the website always did.
- **The round's own host is no exception.** Someone who stops being a moderator,
  or is suspended, loses the console at once, on their own rounds too; before,
  a round's host kept it. Their rounds stay for the others to run, and a live round
  nobody runs ends by itself after 10 minutes, as any.
- **Who answers.** Whoever may run a round sees its answers, so watches it: its
  host, site moderators who may host, and the moderators of its community. A
  community moderator plays every other round. The player's view reads the
  viewer's role in the round's community (Game Night's for a round with none) in
  its one statement; the age is read only for moderators, as before.
- **A host who lost the role.** The player's view adds `you.runs`: false for a
  round's own host who may no longer run it. They still watch without answering,
  since they know the answers, and the website shows no console link. The apps
  ignore `runs`, so their line "Run it from the website" stays until a later app
  version reads it; nothing breaks meanwhile.
- **Who plays.** Every member, as before, wherever the round is posted, but for
  the next point.
- **Adult-only communities** (ADR 0020, question 8): a round in one is for adults
  only, like the community. It is left out of the list, its page is not found and
  answers are refused for anyone who does not count as an adult (`communityOpenTo`).
  The Arbiter has no age on record, so `PostsService.create` now lets HeyNaija's
  automated accounts (`members/automated.ts`, `AUTOMATED_IDS`) post in a community
  marked sensitive; before, a round put there could not be scheduled. Their posts
  carry the community's mark like any other.
- **The list** (`GET /v1/games/trivia`) adds `hostsIn`: null for a site moderator
  (anywhere); otherwise `{ gameNight, communities: [{ slug, name }] }`, the
  website's **Posted in** choices. `hosting` adds the rounds in the communities the
  viewer moderates. The host view adds the same `hostsIn`, for the edit form, and `host` (`handle`, and `you`), so a moderator running someone else's round sees whose it is.
  `mayHost` keeps its name, and is true for a community moderator who may host.
- **The apps** need no change: they read `mayHost`, `you.host` and `you.canAnswer`
  from the API, ignore `hostsIn`, and hosting stays on the website.
- No migration: the role is the existing `community_memberships.role`, which a site
  moderator sets on Moderation → Community moderators.

## Games on profiles (12 December 2026)

The owner asked (25 November 2026) that profiles not show members' games unless
they choose to. Profiles showed one thing from Games: the Lichess line (the
Lichess name, the four ratings, "Playing now" and Challenge). No XP or Game
Score is on a profile.

- **One switch, off for everyone.** `members.show_games_on_profile` (migration
  0068), default false, members who linked Lichess before today too. It is about
  the member's profile, not about chess, so it is a member column, and it covers
  any game a profile shows later. `PUT /v1/games/on-profile` with `{ show }`
  (204, the `profile` rate limit) sets it; `/v1/me` gives it as `gamesOnProfile`.
- **Off, others see a Challenge button at most** (owner's choice). The chess
  members endpoint answers `{ shown: false, canChallenge: true }` to a viewer who
  could challenge them (both linked, both with Games, no block), with no name,
  ratings or game, and the same 404 as "not linked" to anyone else. Older apps
  cannot read that answer and show nothing, which is what hiding asks for.
- **The member always sees their own line**, with `shown` saying whether others
  do. Their profile says "Your games are hidden from your profile" with **Show
  them**; Settings has the box under "Games on your profile", and the Chess page
  has it under the Lichess account.
- **Profiles only** (owner's choice). The opponent picker on the Chess page,
  challenges, live games, game pages, tournaments and leaderboards still name
  members and their Lichess accounts as before: there a member has chosen to play.
- Exported as `showGamesOnProfile` (format 27). Erasing an account needs
  nothing new: it deletes the Lichess link, so there is nothing left to show.

## Data export and account deletion

- The export is `heynaija-export/29` (format 20 is ADR 0029's; 22 added Trivia pictures, 26 Trivia posters, 27 the games-on-profile switch, 28 ADR 0017's Gist reminders, 29 ADR 0049's moderator labels): a `games` section with the member's game
  profiles, season scores and competition entries, the linked Lichess account
  (username, when linked, ratings; never the token), their chess challenges and the
  games they played, with every move, their Keno tickets (round, numbers, hits,
  points, when), their Game Score per season and all time, and the competitions
  they were invited to, and the Lichess teams they linked to a community; and a
  `trivia` section with the rounds they played (their answers, points and place)
  and the rounds they hosted, with their poster and questions and each question's
  picture (each picture's address and description).
- No member foreign key in `games` cascades (ADR 0016). Erasing an account
  deletes the member's game profiles, season scores, competition entries and game
  events; competitions a moderator created stay, pointing at the tombstone. A
  linked Lichess account's token is revoked at Lichess before the erase, and the
  account, any linking under way, every challenge and every game the member was in
  are deleted (their notifications go with them). The Arbiter's threads and results
  stay, as posts that name the tombstone. Their Keno tickets are deleted; the shared
  rounds stay. Their Game Score totals and competition invitations are deleted. A Lichess team
  they linked stays linked to its community, with who linked it forgotten. Their
  Trivia answers and results are deleted; other players' places and points stay as
  published (a first they held names the tombstone). Rounds they host that are not
  over are cancelled, and every round they hosted keeps its rows with its title
  and questions blanked and no poster.

## Known limitations

- A game's status is code, so changing it needs a deploy.
- Hiding your games hides them from your profile only. Members you play, those in
  the opponent picker and anyone watching still see your Lichess name, and anyone
  can look up a Lichess account on lichess.org.
- Game slugs are not checked by the database; a typo in code would store rows
  for a game that does not exist.
- Spectator replies are hidden from both players until a game ends as a courtesy,
  not anti-cheat: anyone can watch the game on lichess.org.
- Keno competitions are made by site moderators and chess tournaments by
  community moderators who lead the Lichess team; entrants are not notified when
  one starts or ends.
- Whether a moderator still leads the Lichess team is checked when they link it
  and when they make a tournament, not afterwards; tournaments already made run to
  the end. Tournament games give no per-game XP, only places do.
- Signed-out visitors cannot see Games at all; whether `/games` should be public
  once it is launched is decided then.
- On staging every member sees Games unless a moderator limits the flag, by the
  flag policy. Connecting Lichess there needs `GAMES_TOKEN_KEY` in its `.env`.
- Long correspondence games keep a stream open for days, and every game being
  played holds one connection to Lichess from one API process; measure before
  growth.
- The board's move dots are drawn with a hard-stop circle; nothing else on the
  board uses a gradient.
- A challenge is not withdrawn when one member blocks the other; it is hidden from
  both and runs out.
- Trivia: a host writes the answers to their own round, so a
  host's own round is only as fair as the host. A bot answering within a fraction
  of a second is only hinted at to the host, not stopped. A long-poll wakes a few
  hundred milliseconds after a question appears or closes, not on the instant. A
  question appearing is not a new version, so pages send `has` (the open question
  they show) with `after`; without it, a request arriving just after a question
  appeared waited until it closed (seen on a phone, 16 November 2026).
  A request starts listening for the round's changes before it reads the round.
  It used to start after, so a question judged or opened elsewhere during the
  read sent its NOTIFY too early, and the page saw the answer only when the next
  question opened, or 25 seconds later after the last one (seen in a load test
  with 20 players, 4 December 2026).
- Trivia: in a round with many players, a question reaches some screens up to half
  a second after others, because wake-ups are spread out (see "What a waiting page
  reads"). With 500 players the spread is about 0.1 seconds. Answers are still timed
  from the moment the question opened, so a player woken late has that much less
  time. Before, every page was late by the time the whole pile of reads took: up to
  9.5 seconds with 2,000 players.
- Trivia: on patchy mobile data a long-poll's reply can be lost on the way while
  the client still thinks the request is open. On 22 November 2026 a player on 3G
  missed two whole questions that way: the server sent each reply on time, and the
  app waited out its 45-second limit. So the page and the app give up on a reply
  that is 2 seconds late for a question opening or closing, and ask again
  (`apps/web/lib/trivia-wait.ts`, the app's `TriviaWait.kt`): at least 4 seconds a
  request, doubled for each one given up on in a row; 10 seconds before the host
  starts the round; never past 30 seconds. While a round is on, a failed request
  is tried again within 2 seconds. The app sets its socket limit on purpose, since
  OkHttp's default of 10 seconds cut every Android wait short.
- Trivia's waiting room: a member who closes the app or loses signal shows as
  waiting for up to 40 seconds more. With more than 1,000 waiting, members blocked
  or muted by a viewer beyond the newest 1,000 still count in that viewer's
  number (never as faces). Changes reach pages up to 10 seconds late in a round
  with 2,000 waiting, by design (see "The waiting room").
- Keno: the operator could read a sealed seed before its draw (see Phase 4); the
  hash only proves the numbers were not changed afterwards. At every draw each open
  Keno page asks for it within a few seconds of the others.

## Rollback

Revert the code. Then, before any real game data exists:
`alter table notifications drop column challenge_id;`, put
`notification_opt_outs_kind_check` back without `chess_challenge` and
`chess_game_started` (after deleting those rows), `alter table notifications drop
column game_id;`, `drop schema games cascade;`, delete The Arbiter's posts and
membership, Chess Arena and The Arbiter's member row, and delete the
`0046_games_core`, `0047_chess_linking`, `0048_chess_play`, `0049_keno`, `0050_games_scoring`, `0051_games_teams` and `0055_trivia` entries from
`drizzle.__drizzle_migrations` (and `packages/db/drizzle/meta/_journal.json`).
Put `EXPORT_FORMAT` back only together with the code that reads the tables.
