# Load testing: what one server handles

This kit measures how much one HeyNaija server handles before it gets slow, and
shows which part gives out first. It gives four numbers ([the four runs](#the-four-runs)):
signed-in requests a second, signed-out visits a second, sign-ins a minute, and
Trivia players in one round. Everything is in [`loadtest/`](../loadtest):

| File | What it does |
| --- | --- |
| [`seed.mjs`](../loadtest/seed.mjs) | Fills a throwaway database with members, posts, follows, likes and notifications in realistic proportions. Run it with up to 1,000,000 members. |
| [`sessions.mjs`](../loadtest/sessions.mjs) | Signs load-test users in with an emailed code, the way a browser does, and saves their session cookies for k6. |
| [`k6/journeys.js`](../loadtest/k6/journeys.js) | Simulates signed-in members using the site: home feed, opening posts, profiles, notifications, likes and new posts. Profiles: `smoke` and `ramp`. |
| [`k6/visitors.js`](../loadtest/k6/visitors.js) | People who are not signed in: a shared post, its link preview, the home page, profiles, communities and Discover. Profiles: `smoke` and `ramp`. |
| [`k6/signins.js`](../loadtest/k6/signins.js) | A wave of people signing in with an emailed code, start to finish, reading the codes from Mailpit. Profiles: `smoke` and `ramp`, in sign-ins a minute. |
| [`k6/trivia.js`](../loadtest/k6/trivia.js) | One Trivia round with `PLAYERS` players, each keeping a request open as the page does and answering. Profiles: `smoke` and `round`. |
| [`trivia-host.mjs`](../loadtest/trivia-host.mjs) | Makes one load-test member a Trivia host (a moderator with an age of 18 or over) and saves their session for `k6/trivia.js`. |
| [`k6/lib.js`](../loadtest/k6/lib.js) | What the k6 runs share: the ramp, the verdict per step, and what counts as a request that worked. |
| [`clean.mjs`](../loadtest/clean.mjs) | Removes everything the seed script and k6 created, including the Kratos identities. Use it on a dev database. |
| [`compose.loadtest.yml`](../loadtest/compose.loadtest.yml) | Overlay on `infra/deploy/compose.yml` that turns a rented server into a throwaway test copy of the stack. |
| [`thread-fixtures.mjs`](../loadtest/thread-fixtures.mjs), [`k6/threads.js`](../loadtest/k6/threads.js) | Optional wide, deep, filtered and deleted thread fixtures, focused reading journeys and hot-parent writes. See [thread benchmarks](loadtest-threads.md). |

**Tested** on a laptop (14 October 2026) against the dev stack: the seed script
with 10,000 members (27 s), cleanup back to the exact row counts from before,
200 sessions minted through Mailpit (21 s), the smoke run against `next dev` on
:3000 (every journey passing, 0% errors), and short ramps against a production
build of the web app. The full-scale run on rented servers was done on
4 December 2026: see [Results of the full-scale run](#results-of-the-full-scale-run).

**The visitors, sign-in and Trivia runs** were added on 4 December 2026 (scaling
plan, stage 0). Each was smoke-tested on a laptop (4 December 2026, 5,000-member
seed, 300 identities, `next dev`): 61 signed-in requests and 61 signed-out visits
with no errors; 30 of 30 sign-ins through the browser's own path, each code found
at the first look; and a Trivia round of 20 players and 3 questions with every
answer taken and every question shown within 0.1 s of appearing. `clean` then
removed everything, the Trivia rounds and The Arbiter's posts for them included.
The new redirect check caught the sign-in page's own redirect (`/login` sends a
visitor on to start a flow), which is why the sign-in run follows it as a
browser does.

The Trivia smoke also found a fault in the API: a player could see a question's
answer late, about 11 s (until the next question opens) or 25 s after the last
question. While a player's request waits, the round's version and its questions
are read in separate queries. A judging that committed between the two reads gave
a view that looked unchanged, and its wake-up signal had gone before the request
started to wait. The request now starts listening before it reads the round, so
the signal wakes it. `trivia_reveal_late` shows how late answers are.

## Never point this at staging or production

- **Staging** shares the Contabo server with Koinovera. Loading it would slow
  Koinovera down too, and the results would measure two apps fighting over one
  machine. Staging also sits behind Cloudflare, which would rate-limit or block the
  test and would add its own latency. The numbers would mean nothing.
- **Production** has real members.

The scripts refuse to run on anything else. [`lib/target.mjs`](../loadtest/lib/target.mjs)
accepts a database only if it is one of these two:

- **local**: reached on a loopback address, with at most 500 members that the
  load test did not create (a dev box), or
- **named as throwaway**: its Postgres runs with `cluster_name=heynaija-loadtest`
  (which `compose.loadtest.yml` sets) *and* you name it in
  `LOADTEST_THROWAWAY_DB=<host>/<database>`.

It also refuses any host or database name containing `prod`, `staging` or `live`,
and any run with `NODE_ENV=production`. The Kratos admin API must be on loopback
or on the named host.

## The four runs

| Run | The number it gives | What it hits first |
| --- | --- | --- |
| `k6/journeys.js` | Signed-in requests a second | Page rendering and Postgres |
| `k6/visitors.js` | Signed-out visits a second | Page rendering, for the visits the proxy does not answer from a kept page: it keeps each visitor's page for 30 seconds ([ADR 0043](adr/0043-visitors-pages-kept-30-seconds.md)) |
| `k6/signins.js` | Sign-ins a minute | Kratos (its flows, codes and sessions live in the same Postgres) and its email sender, which sends one email at a time |
| `k6/trivia.js` | Players in one Trivia round | The API and Postgres: every waiting player is woken at once, several times per question, and each wake reads the whole round |

**What counts as working.** A request works when it answers 2xx, or 429 from our
own rate limits (counted as `rate_limited`). A redirect fails: it means a session
ran out, a member was sent to `/welcome`, or a post went away, and the page asked
for was never shown. That covers both kinds of redirect: a 3xx, and the one a
page makes after it has started streaming, which arrives as a 200 with a
`__next-page-redirect` tag in the page. Each redirect is counted in `redirected`.
Before 4 December 2026 a redirect counted as working.

## What "requests per second" means here

Each k6 iteration is **one request to the web app**: a server-rendered page, or
a call through its `/api` proxy, as a browser makes. So the rate in the k6 summary
is the rate at the front door. Behind each request there is more work:

- **A page view** (`/`, `/p/:id`, `/u/:handle`, `/notifications`) is one Next.js
  render that makes 3–5 API calls: `/v1/me`, `/v1/communities` and `/v1/trending`
  for the shell, plus the page's own data.
- **Every signed-in API call** reads the member's row in the session guard, and
  asks Kratos `whoami` unless the answer for that cookie is cached (30 s). It
  writes `last_seen_at` at most every 5 minutes.

So 500 page views per second becomes about 2,000 API requests and 2,000
`members` reads per second, but only as many Kratos lookups as there are active
sessions every 30 seconds.

**What target to aim for.** With 1M registered members, assume 10–20% are active
on a given day (100–200k). Each active member makes about 100 requests a day,
which gives 10–20M requests a day, or 120–230 req/s on average. Evening peaks
run at 2–3× the average, so **300–600 req/s at peak** is the realistic target. The
ramp runs to 1,000 req/s to show how much headroom is left above that.

### The request mix

Reads dominate, as on any social site. Weights in `ACTIONS` in `journeys.js`
(since 28 October 2026 the home page opens on Discover, and 3 more Discover
API reads are taken from scrolling Latest; runs before then are not directly
comparable):

| % | Request | Kind |
| --: | --- | --- |
| 22 | `GET /` (home page: Discover, ranked afresh) | page |
| 5 | `GET /?feed=following` | page |
| 3 | `GET /?feed=latest` | page |
| 15 | `GET /p/:id` (open a post) | page |
| 5 | `GET /u/:handle` | page |
| 7 | `GET /notifications` | page |
| 9 | `GET /api/v1/feed` (scroll, with a cursor 70% of the time) | api-read |
| 8 | `GET /api/v1/feed/following` | api-read |
| 3 | `GET /api/v1/feed/discover` (first page, ranked afresh) | api-read |
| 8 | `GET /api/v1/me` | api-read |
| 2 | `GET /api/v1/notifications` | api-read |
| 2 | `GET /api/v1/trending` | api-read |
| 8 | `PUT`/`DELETE /api/v1/posts/:id/like` (80% like, 20% unlike) | api-write |
| 3 | `POST /api/v1/posts` (30% replies) | api-write |

In the real app, likes and new posts are Next.js server actions. Their IDs change
with every build, so k6 can't call them. Instead, k6 sends the same API calls
through the web app's `/api` proxy. The API work is the same, but the server
action's re-render is not counted. The extra page views in the mix roughly make
up for it.

A 429 from the app's own rate limits (10 posts a minute and 120 likes a minute
per member) means the app is working as designed. k6 does not count it as a
failure; it counts it under `rate_limited` instead. If that number is large, mint
more sessions.

### The seeded data

Defaults per member, with `--members=1000000`:

| Table | Per member | At 1M members | How it's spread |
| --- | --: | --: | --- |
| members | — | 1,000,000 | 60% have a display name, 30% a bio |
| community_memberships | 0.4 | ~400k | 30% join one community, 10% a second |
| posts | 3 | 3,000,000 | over the last 90 days. 4 in 5 are top-level, 1 in 5 replies, mostly to recent posts. Authors follow a power law. 25% are in a community, 1% are deleted. |
| follows | 12 | ~12M | everyone follows a few accounts. Who gets followed follows a power law: at 1M members, the top account has about 100k followers. |
| likes | 10 | ~10M | active members like more, and recent posts get most of the likes |
| notifications | ~22 | ~22M | one per like, follow and reply by someone else, as the app writes them. Anything older than 2 days is read. |

Change the proportions with `--posts-per-member`, `--follows-per-member` and
`--likes-per-member`. Popularity goes through a fixed shuffle, so the most-followed
accounts are not the first accounts, which are the ones k6 signs in as.

### Signing in without reading a million emails

Sign-in is passwordless (ADR 0003), so there is no password k6 could type. Here is
how load-test users get sessions:

1. `seed.mjs` creates **Kratos identities** for the first `--kratos` members
   (2,000 by default), in batches through the Kratos admin API. Each member's ID
   is their Kratos identity ID, as with a real signup. The rest of the members
   exist only in the app database. That is all the feed, profile and notification
   queries read.
2. `sessions.mjs` signs those users in **through the web app's `/kratos` proxy
   with an emailed code**, exactly like a browser. It reads the code from
   **Mailpit**: the throwaway stack sends its email there, never to Resend. It
   saves the `hn_session` cookies to `loadtest/.sessions.json` (gitignored).
   Sessions last 14 days, so you do this once per stack.
3. k6 picks a random saved session for each request.

Kratos finds a session by its token, using an index, so `whoami` takes about the
same time whether Kratos holds 2,000 identities or 1M. To give every member a real
identity anyway, pass `--kratos=1000000`. That adds about 10–20 minutes of batch
imports (2,000 took 1.4 s on a laptop).

## Running it locally (functional check)

This needs the dev stack (`pnpm infra:up`), the API (`pnpm dev:api`, or its
build) and the web app on :3000. It writes into your **dev** database, and
`clean` takes everything out again.

```bash
pnpm db:seed
```

```bash
pnpm --filter @heynaija/loadtest seed --members=10000
```

```bash
pnpm --filter @heynaija/loadtest sessions --count=200
```

```bash
pnpm --filter @heynaija/loadtest smoke
```

```bash
pnpm --filter @heynaija/loadtest visitors
```

```bash
pnpm --filter @heynaija/loadtest signins
```

```bash
pnpm --filter @heynaija/loadtest trivia-host
```

```bash
pnpm --filter @heynaija/loadtest trivia
```

```bash
pnpm --filter @heynaija/loadtest clean
```

The other smoke runs, each a check that the run works, not a measurement:

- `visitors` sends 2 signed-out visits a second for 30 s.
- `signins` signs 30 people in over a minute. It reads their codes from Mailpit
  at `MAILPIT_URL` (the dev stack's is `http://127.0.0.1:8026`, the default).
- `trivia-host` makes the last seeded member with a Kratos identity a Trivia
  host. Then `trivia` plays one round of 3 questions with 20 players, in about
  two minutes. The round is a real one: The Arbiter posts its thread in Game
  Night, and `clean` removes it with everything else.

`smoke` sends 2 req/s for 30 s and checks that every journey works (checks above
99%, errors below 1%). It does **not** apply the 300 ms latency target by
default, because `next dev` renders pages one at a time without optimisation:
one page takes about a second, and ten at once took 13 s on a laptop. For real
latency numbers, use a production build:

```bash
pnpm --filter @heynaija/web build
```

```bash
cd apps/web && node_modules/.bin/next start -H 127.0.0.1 -p 3002
```

```bash
k6 run -e PROFILE=smoke -e RATE=10 -e P95_MS=300 -e BASE_URL=http://127.0.0.1:3002 -e ORIGIN=http://127.0.0.1:3000 loadtest/k6/journeys.js
```

`ORIGIN` must match the API's `WEB_PUBLIC_URL`, or the API's CSRF check rejects
writes with a 403. You can also try a short ramp on a laptop:
`-e PROFILE=ramp -e RAMP=5,15,30 -e CLIMB_S=10 -e HOLD_S=20`.

Install k6 with `brew install k6` (or see grafana.com/docs/k6).

## The full-scale run, on rented throwaway servers

Rent two Hetzner Cloud **CCX33** machines (8 dedicated cores, 32 GB) for one
day, in the same location and on one private network. Delete both the same day.
The day costs about 9 euros plus VAT. They are not netcup's machines, so treat
the numbers as close to production's, not exact.

- **The server under test** has production's 8 dedicated cores. It also has
  32 GB, twice production's memory, and the extra memory would let Postgres read
  the disk less than production does. So step 2 starts it with 16 GB only.
- **The load generator** runs k6 and nothing else. Never run k6 on the server
  under test, because k6 would take CPU from the app. At 1,000 req/s the replies
  come to roughly 300 Mbit/s, so k6 uses the private network.

### 1. Rent the two machines

In the Hetzner Cloud console:

1. Create a network, for example `loadtest` with the range 10.0.0.0/16.
2. Create two servers, `lt-app` and `lt-k6`: type **CCX33**, image **Ubuntu
   26.04** (production's), both in the same location in Germany (production is in
   Germany), both in that network, with your SSH key.
3. Create a firewall that keeps only Hetzner's default inbound rules (SSH and
   ICMP), and apply it to both servers. Only keys can sign in, so SSH may stay
   open to any address; tying it to yours locks you out if your address changes
   during the day. Hetzner's firewalls cover the public addresses; the private
   network stays open between the two servers.

Each server's private address (10.0.0.x) is on its page in the console, and
`ip -4 -br addr` on the server shows it as a second interface (`enp7s0`). If
the server has only `eth0`, it is not in the network: open the server's
**Networking** tab and use **Attach to Network**. No restart is needed.

### 2. Set up the server under test

On both servers, as root, run `setup-server.sh` with `--worker`: no nginx, and
only SSH let in. It installs Docker and makes the `heynaija` user, and from then
on root cannot sign in over SSH:

```bash
bash setup-server.sh --worker "<your SSH public key>"
```

Then, as `heynaija` on both, stop the automatic updates, so that an upgrade
does not take CPU in the middle of a run:

```bash
sudo systemctl disable --now apt-daily.timer apt-daily-upgrade.timer unattended-upgrades
```

On `lt-app`, limit the memory to production's 16 GB and restart. Hetzner's
machines leave a 2 GB hole below 4 GB, so `mem=18G` is what gives the 15.6 GiB
that a 16 GB server shows (`mem=16G` gives only 13.6 GiB):

```bash
echo 'GRUB_CMDLINE_LINUX_DEFAULT="$GRUB_CMDLINE_LINUX_DEFAULT mem=18G"' | sudo tee /etc/default/grub.d/99-loadtest-memory.cfg && sudo update-grub && sudo reboot
```

After the restart, `grep MemTotal /proc/meminfo` should show about 16,365,000 kB.

Then set the app up as in production.md, up to the point where it runs, but
without nginx, Cloudflare or a domain:

```bash
cd /srv/heynaija && git clone -b staging https://github.com/HeyNaija/heynaija.git . && cd infra/deploy && ./gen-env.sh
```

Then edit `infra/deploy/.env`. Delete the lines `POSTGRES_SHARED_BUFFERS`,
`POSTGRES_EFFECTIVE_CACHE_SIZE`, `POSTGRES_WORK_MEM`,
`POSTGRES_MAINTENANCE_WORK_MEM` and `DATABASE_POOL_MAX`, as production does
([deployment/production.md](deployment/production.md) step 5), so that
`compose.yml`'s production values apply. Then set:

```ini
COMPOSE_PROJECT_NAME=heynaija-loadtest
# This server's private address. nginx (3100) and Mailpit (8025) answer on it
# only, for the load generator.
LOADTEST_BIND=<lt-app private IP>
# The address the load generator uses. Plain http: there is no TLS in this test.
SITE_URL=http://<lt-app private IP>:3100
SMTP_CONNECTION_URI=smtp://mailpit:1025/?disable_starttls=true
SMTP_FROM_ADDRESS=no-reply@loadtest.test
# Media isn't exercised; any values do.
S3_ENDPOINT=http://127.0.0.1:9
S3_ACCESS_KEY_ID=unused
S3_SECRET_ACCESS_KEY=unused
S3_UPLOADS_BUCKET=unused
S3_MEDIA_BUCKET=unused
# As production: one web server process per core it can spare.
WEB_WORKERS=4
# Images are built on the server, not pulled.
IMAGE_PREFIX=heynaija
# Web push off. With push keys set and an http SITE_URL the API refuses to start
# without PUSH_CONTACT, which compose.yml does not pass on. The test members
# have no push subscriptions, so this changes nothing in the load.
PUSH_VAPID_PUBLIC_KEY=
PUSH_VAPID_PRIVATE_KEY=
```

Build and start the stack with the load-test overlay (from the repository root):

```bash
docker compose --env-file infra/deploy/.env -f infra/deploy/compose.yml -f loadtest/compose.loadtest.yml up -d --build --wait
```

The overlay names the Postgres cluster `heynaija-loadtest`, loads
`pg_stat_statements`, logs statements slower than 250 ms, and adds Mailpit. It
publishes Postgres (:5432), the Kratos admin API (:4434) and Mailpit (:8025) on
loopback for the scripts, and Mailpit (:8025) on `LOADTEST_BIND` for the load
generator. Docker's published ports skip `ufw`, so binding them to the private
address is what keeps them off the internet.

It also runs nginx in front of the stack, as production does
([ADR 0034](adr/0034-nginx-sends-the-api-its-requests.md)): on `LOADTEST_BIND:3100`
it sends `/api/v1/` to the API (`127.0.0.1:3101`) and everything else to the web app
(`127.0.0.1:3100`), both through the proxy container as on production
([ADR 0041](adr/0041-deploys-with-no-gap.md)), with production's proxy settings (`loadtest/nginx/`) and the
limits of Ubuntu 26.04's default `nginx.conf`: one worker process per core, 768
connections each. To try other limits, set `NGINX_WORKER_CONNECTIONS` and
`NGINX_WORKER_RLIMIT_NOFILE` in `.env` and run the `up` command again. nginx runs
on the host's network, like production's, so `ufw` does apply to it: let the load
generator in, on the private interface only:

```bash
sudo ufw allow in on <private interface> from <lt-k6 private IP> to <lt-app private IP> port 3100 proto tcp
```

The first build takes about 10 minutes. Then turn on the query statistics once:

```bash
docker exec heynaija-loadtest-postgres-1 psql -U heynaija -c "create extension if not exists pg_stat_statements"
```

### 3. Seed it (on the server)

The scripts need Node 22, which Ubuntu 26.04 has, and their one package:

```bash
sudo apt-get install -y nodejs npm && cd /srv/heynaija/loadtest && npm install
```

Create the launch communities with the API image's seed script:

```bash
docker compose --env-file infra/deploy/.env -f infra/deploy/compose.yml -f loadtest/compose.loadtest.yml run --rm migrate node node_modules/@heynaija/db/dist/seed.js
```

Point the scripts at the throwaway stack. Run these in the shell, not in a file.
If the password has characters such as `/` or `+`, URL-encode it first:

```bash
set -a; source infra/deploy/.env; set +a
export LOADTEST_DATABASE_URL="postgres://heynaija:${POSTGRES_PASSWORD}@127.0.0.1:5432/heynaija"
export LOADTEST_THROWAWAY_DB=127.0.0.1/heynaija
export KRATOS_ADMIN_URL=http://127.0.0.1:4434 MAILPIT_URL=http://127.0.0.1:8025 BASE_URL=http://<lt-app private IP>:3100
```

Run the long steps in `tmux`, so that they carry on if your connection drops.

Then seed 1M members, 2,100 of them with Kratos identities:

```bash
cd loadtest && node seed.mjs --members=1000000 --kratos=2100
```

Mint 2,000 sessions, for the signed-in run and up to 2,000 Trivia players:

```bash
node sessions.mjs --count=2000 --concurrency=20
```

Make the Trivia host. It is the last member with an identity (`lt_2099`), so it
is never one of the players. On this stack it also turns the `games` and
`trivia` flags on for everyone:

```bash
node trivia-host.mjs
```

On 4 December 2026 the seed took **97 minutes** at 1M members. Members, posts,
follows and likes took about 30 minutes. The notifications took the rest: 19
minutes for the 10M about likes and about 45 for the 12M about follows. Minting
2,000 sessions took 213 s.

**Let the email job catch up before testing.** The seed leaves every
notification without an email decision (`email_settled_at` empty), while on
production only the last day's are. The API's email job settles the old ones
in one big update, which took about 10 minutes on 22M rows, with up to three
copies of it queued behind each other. Wait until no
`update notifications n set email_settled_at` is running
(`pg_stat_activity`), then clean up after it:

```bash
docker exec heynaija-loadtest-postgres-1 psql -U heynaija -c "vacuum (analyze) notifications"
```

About 2.5M notifications from the last day stay waiting, as they would on
production with this much activity.

**Then take a snapshot**, so you can reset the database between runs instead of
re-seeding. Copying the stopped volume took 14 s for 19 GB:

```bash
C="docker compose --env-file infra/deploy/.env -f infra/deploy/compose.yml -f loadtest/compose.loadtest.yml"
$C stop && sudo cp -a /var/lib/docker/volumes/heynaija-loadtest_postgres-data/_data /var/lib/pg-snapshot && $C up -d --wait
```

To reset: `$C stop`, replace `_data` with a copy of `/var/lib/pg-snapshot`
(`sudo rm -rf` it, then `sudo cp -a`), and `$C up -d --wait`.

### 4. Run the four runs (on the load generator)

On `lt-k6`, clone the repository the same way, and copy `.sessions.json` and
`.trivia-host.json` from `lt-app`'s `loadtest/` to its `loadtest/`. From your
own computer, which can reach both:

```bash
scp -3 heynaija@<lt-app>:/srv/heynaija/loadtest/.sessions.json heynaija@<lt-app>:/srv/heynaija/loadtest/.trivia-host.json heynaija@<lt-k6>:/srv/heynaija/loadtest/
```

k6 runs from its Docker image, so there is nothing to install. Make `k6` stand
for it, from `/srv/heynaija/loadtest` (`mkdir -p results` first):

```bash
k6() { docker run --rm --network host --ulimit nofile=65536:65536 -u "$(id -u):$(id -g)" -v "$PWD:/work" -w /work grafana/k6:2.3.0 "$@"; }
```

Then run these one after another, in `tmux`. Each writes its results to
`results/`; add `.gz` to an `--out json=` name to compress it.

Signed-in requests a second, about 20 minutes:

```bash
k6 run -e PROFILE=ramp -e BASE_URL=http://<lt-app private IP>:3100 --out json=results/ramp.json k6/journeys.js
```

Signed-out visits a second, about 20 minutes:

```bash
k6 run -e PROFILE=ramp -e BASE_URL=http://<lt-app private IP>:3100 --out json=results/visitors.json k6/visitors.js
```

Sign-ins a minute, about 20 minutes, from 60 to 1,200 a minute:

```bash
k6 run -e PROFILE=ramp -e BASE_URL=http://<lt-app private IP>:3100 -e MAILPIT_URL=http://<lt-app private IP>:8025 --out json=results/signins.json k6/signins.js
```

Trivia players in one round: one round per run, with more players each time.
Each run takes about 6 minutes (10 questions of 20 seconds). A host may make 10
rounds a day.

```bash
k6 run -e PROFILE=round -e PLAYERS=250 -e BASE_URL=http://<lt-app private IP>:3100 --out json=results/trivia-250.json k6/trivia.js
```

Then the same with `PLAYERS=500`, `1000` and `2000`.

The signed-in and signed-out ramps climb for a minute and then hold for three
minutes at each of **50 → 100 → 250 → 500 → 1,000 req/s**, about 20 minutes in
total. The targets are **p95 under 300 ms** and **errors under 1%**, checked
overall and separately for each step. The run stops early only if more than 25%
of requests fail, which means the stack has fallen over. The sign-in ramp climbs
the same way through **60 → 120 → 300 → 600 → 1,200 sign-ins a minute**, and
stops early if more than a quarter of people cannot get in. To watch it live, add `K6_WEB_DASHBOARD=true`
(dashboard on :5665) and `K6_WEB_DASHBOARD_EXPORT=results/ramp.html` for a report.

To find the knee more precisely, run again with steps around it, for example
`-e RAMP=300,350,400,450`. To check the stack holds steady at your target, use
`-e RAMP=500 -e HOLD_S=1800`.

## Reading the results

### The k6 summary

The summary lists one verdict per step under THRESHOLDS:

```text
http_req_duration{stage:250}  ✓ 'p(95)<300' p(95)=212ms
http_req_duration{stage:500}  ✗ 'p(95)<300' p(95)=1.9s
http_req_failed{stage:500}    ✗ 'rate<0.01' rate=4.2%
```

**Capacity is the last step that passes both targets** (250 req/s in this
example). `{kind:page}`, `{kind:api-read}` and `{kind:api-write}` show which kind
of request slows down first. For a per-route breakdown, group
`results/ramp.json` by the `name` tag (`GET /p/:id`, `PUT /api/v1/posts/:id/like`, …).
A climbing `dropped_iterations` count or a `vus` count near `maxVUs` also means
the server has stopped keeping up. Latency grows, so k6 needs more and more
virtual users to hold the rate.

### On the server while it runs

Which container is using the CPU and memory? Four cores is 400%:

```bash
docker stats
```

If Postgres sits near 400% while `web` and `api` are low, the database is the
limit. If `api` or `web` sits at about 100%, that Node process is the limit:
each runs on one core.

Which queries take the time? `pg_stat_statements` collects for the whole
cluster, including Kratos's queries in the `kratos` database. To read it, create
the extension once, then reset the counters before each run and read them after:

```bash
docker exec heynaija-loadtest-postgres-1 psql -U heynaija -c "create extension if not exists pg_stat_statements"
```

```bash
docker exec heynaija-loadtest-postgres-1 psql -U heynaija -c "select pg_stat_statements_reset()"
```

```bash
docker exec heynaija-loadtest-postgres-1 psql -U heynaija -c "select d.datname, s.calls, round(s.total_exec_time) as total_ms, round(s.mean_exec_time::numeric, 1) as mean_ms, left(regexp_replace(s.query, '\s+', ' ', 'g'), 120) as query from pg_stat_statements s join pg_database d on d.oid = s.dbid order by s.total_exec_time desc limit 15"
```

The query at the top of `total_ms` is the one to fix first.

Are connections waiting?

```bash
docker exec heynaija-loadtest-postgres-1 psql -U heynaija -c "select datname, state, wait_event_type, count(*) from pg_stat_activity group by 1,2,3 order by 4 desc"
```

Slow statements (over 250 ms), Kratos and the API:

```bash
docker logs --since 10m heynaija-loadtest-postgres-1 2>&1 | grep duration
```

```bash
docker logs --since 10m heynaija-loadtest-kratos-1 2>&1 | grep -iE "error|warn" | tail -50
```

```bash
docker logs --since 10m heynaija-loadtest-api-1 2>&1 | grep -iE "error|warn|timeout|503" | tail -50
```

A `503 identity service unreachable` or `identity service error` from the API
means its `whoami` call to Kratos timed out (after 5 s) or failed.

Test one change at a time. Fix the top item, restore the database snapshot, and
run the ramp again.

### Sign-ins

- `signin_ok` is the share of people who got in, and `code_wait` how long their
  code took to arrive, to within `POLL_S` (3 s). Both are given for each step.
  **Capacity is the last step where more than 99% got in and `code_wait` p95 is
  under 60 s.**
- Mailpit takes each email at once. ZeptoMail and Resend take about a second
  each. Until [ADR 0035](adr/0035-sign-in-codes-sent-by-the-api.md), Kratos sent one
  email at a time, so in production codes left at about 45 to 55 a minute whatever
  this run showed (scaling plan, section 2). Now Kratos hands each email to the API,
  which sends 10 at a time, up to `SIGN_IN_CODES_PER_MINUTE` (600) a minute. This
  run shows whether Kratos, the API, the web app and Postgres keep up.
- How long each email waited before Kratos sent it, minute by minute, on the server:

```bash
docker exec heynaija-loadtest-postgres-1 psql -U heynaija -d kratos -c "select date_trunc('minute', m.created_at) as minute, count(*) as emails, round(avg(extract(epoch from d.created_at - m.created_at))::numeric, 1) as avg_wait_s, round(max(extract(epoch from d.created_at - m.created_at))::numeric, 1) as max_wait_s from courier_messages m join courier_message_dispatches d on d.message_id = m.id and d.status = 'success' group by 1 order by 1"
```

- Kratos keeps its flows, codes and sessions in the same Postgres, so
  `pg_stat_statements` shows them under the `kratos` database.
- Waiting people look for their code every 3 s, so Mailpit answers a few hundred
  searches a second at the top of the ramp. Watch its share in `docker stats`.

### Trivia

- `trivia_question_late`: how long after a question appeared the server showed it
  to a player (its clock at the reply, minus the moment the question appears).
- `trivia_reveal_late`: how long after a question closed its answer was shown.
- `trivia_answer_ok`: the share of answers taken. A refused answer (409) came
  after the close, usually because the question showed late.
  `trivia_questions_missed` counts questions a player saw too late to answer.
- `trivia_results_publish`: how long publishing the results took. It writes 3
  rows per player.
- **Capacity is the most players for which `trivia_question_late` p95 stays
  under 1 s and more than 99% of answers are taken.**
- On the server: if `api` sits at about 100% in `docker stats`, the one API
  process is the limit (scaling plan, PR 5). If Postgres is high, it is the reads
  each wake makes (PR 4); the standings query will be near the top of
  `pg_stat_statements`.

## Results of the full-scale run

**4 December 2026**, `staging` at `532f426`, which includes the Trivia and
Chess wake-up fixes. Two Hetzner CCX33 in Nuremberg on Ubuntu 26.04.1, with
`lt-app` limited to 15.6 GiB. The data: 1M members, 3M posts, 12M follows, 10M
likes and 22M notifications, with about 29,000 posts a day and 396,000
community memberships (4 in 10 members).

**At 1 million members, today's code falls over at a few requests a second,
signed in or not.** Two queries cause it: the communities list and the signed-in
Discover feed. With Postgres at all 8 cores, the web app and the API stayed at
4–32% CPU. Signing in itself and Trivia held up much better.

The ramps were run with lower steps than planned (`CLIMB_S=30 HOLD_S=120`),
because the first signed-in ramp stopped itself after 21 s:

| Run | Capacity | What gave out first |
| --- | --- | --- |
| Signed-in requests a second | **under 5** (`RAMP=5,10,20,40`): 27% of requests timed out within 40 s at 5 a second | Postgres at 8 cores: the communities list and signed-in Discover |
| Signed-out visits a second | **under 10** (`RAMP=10,25,50,100,200`): 66% timed out within 30 s at 10 a second | Postgres at 8 cores: the communities list |
| Sign-ins a minute | **30** (`RAMP=30,60,120,300,600`): every sign-in at 30 a minute, 79% at 60 | the home page each person lands on (the same two queries). The sign-in steps themselves never failed: p95 32 ms, and every code found at the first look (3 s) |
| Trivia players in one round | **500**, with questions p95 1.09 s late, just over the 1 s target | the reads every waiting player makes after each change, in the one API process and in Postgres |

The queries, by Postgres time (`pg_stat_statements`):

| Query | Called from | Time alone | Time under load | Why |
| --- | --- | --: | --: | --- |
| `CommunitiesService.list` | the shell on every page, and the home page again for a signed-in member: about 1.2 calls per page view | 2.9 s | 3.0–3.5 s | `memberCount` counts every membership, joined to `members`, for each community: about 400,000 rows a call |
| `PostsService.rankDiscover`, signed in | the home page (Discover) and `/api/v1/feed/discover` | 5.5 s | 15–17 s | ranks every post from the last 72 hours (about 87,000) for each viewer |
| `EmailNotificationsService.sweep`, its settle update | the email job, every minute | 4–20 s | | scans all 2.5M notifications waiting for an email decision |

Signed-out Discover is fine: it is worked out once a minute for everyone
(`visitorRefreshSeconds`) and answered in 14 ms.

Trivia, one round of 10 questions of 20 s each:

| Players | Question shown late, avg / p95 | Answer shown late, avg / max | Answers taken | Results published in | API CPU, avg / max | Postgres CPU, avg / max |
| --: | --: | --: | --: | --: | --: | --: |
| 250 | 0.35 / 0.43 s | 0.97 / 1.48 s | 100% | 0.46 s | 12 / 95% | 33 / 209% |
| 500 | 0.85 / 1.09 s | 1.78 / 3.27 s | 100% | 0.85 s | 28 / 143% | 79 / 362% |
| 1,000 | 2.37 / 2.86 s | 4.63 / 7.38 s | 99.99% | 1.87 s | 57 / 169% | 140 / 563% |
| 2,000 | 4.57 / 9.51 s | 6.36 / 20.3 s | 66.4% | 3.49 s | 112 / 187% | 349 / 577% |

The lateness grows by about 2.4 ms per player. After each change, every waiting
player's request runs `judgeDue` and reads the whole round again, so 1,000
players means 1,000 reads one after another. At 2,000 players, a fifth of the
answers timed out after 10 s. Before the wake-up fix, answers could show 25 s
late; now the worst at 250 players was 1.5 s.

**What to fix, in order**, then run again on a snapshot:

1. **The communities list's member counts.** Keep a count on the community's
   row, kept by triggers as `posts.like_count` is, or cache the list for a
   minute. Every page pays about 3 s of Postgres time for it today.
   **Done in #230.**
2. **Signed-in Discover.** Rank the part that is the same for everyone once a
   minute, as for visitors, and add each viewer's own points on top, or narrow
   the posts it ranks. [ADR 0014](adr/0014-discover-and-top-replies.md) sets the
   rules, so a change amends it. **Done in #233** (the amendment of 4 December 2026).
3. **Trivia's wake-up.** Work out the round's view once per change and share it
   among the waiting players, adding each player's own part, and run
   `judgeDue` once per change rather than once per player. More than one API
   process (item 7 below) would also help. **Done in #231.** It then showed
   a fourth limit: the web app's `/api/v1` proxy held at most 256 requests per
   process. nginx now sends `/api/v1` straight to the API
   ([ADR 0034](adr/0034-nginx-sends-the-api-its-requests.md), #232).
4. **The email job's settle update.** It scans every waiting notification every
   minute, and copies of it queue up behind a slow one. Settle in batches.
5. **The seed.** Give old notifications an email decision, as production has,
   so that the catch-up in step 3 is not needed.

### Run again with the fixes

**4 December 2026**, `staging` at `e61b621` (#229–#233 merged), the same
servers and a fresh copy of the same data, with the default steps this time
(50 → 100 → 250 → 500 → 1,000 a second):

| Run | Before the fixes | After | What gave out first |
| --- | --- | --- | --- |
| Signed-in requests a second | under 5 | **50**: p95 209 ms, no errors. At 100, 87% failed | the server's 8 cores (load 25): Postgres about 4 cores, page rendering in the web app 2–3, the API one |
| Signed-out visits a second | under 10 | **50**: p95 89 ms. At 100, no errors but p95 3.2 s; at 250, 90% failed | the same, with page rendering up to 5 cores |
| Sign-ins a minute | 30 | **600**: every sign-in, codes found within 12 s at p95. At 1,200 every sign-in still worked, but codes took 1.5 min at p95 | Kratos sends codes one at a time (here to Mailpit; real mail is slower) |
| Trivia players in one round | 500 | **2,000**: questions p95 0.60 s late, answers at most 2.2 s late, every answer taken, no failed request | not reached |

The queries that gave out are now cheap: the communities list answered in 5 ms,
and the feeds' busiest statement averaged 4 ms. The email job's settle update
(item 4) is still there, 2.3 s a run.

**A new limit: the web app's memory.** Nothing limited it. Its 4 processes grew
from 235 MB to 7 GB in all during the two ramps, about 1.8 GB each, and kept it.
Partway into the Trivia run the server ran out of memory and the kernel stopped
a Postgres process: Postgres dropped every connection to recover, the round lost
a tenth of its answers, and the sign-in run, started while the server was still
struggling, could not begin. The sign-in and Trivia rows above are from a second
run after restarting the web app and the API, when the web app stayed near 1 GB.
`compose.yml` now gives each web process a 768 MB heap, limits the web container
to 4 GB, and makes Postgres the last process the kernel stops
([production.md](deployment/production.md#1-the-server)). The same two ramps run
again with those limits, on a fresh copy of the data: the web app peaked at
2.8 GB in the signed-in ramp and 3.8 GB in the signed-out one (where it had gone
on to 7 GB), no web process was stopped or restarted, and the kernel stopped
nothing. The capacity was the same: 50 a second each, with p95 263 ms signed in
and 86 ms signed out. Why the processes grew was found on 8 December 2026: they
kept the pages they had rendered, which Node.js 24 stops ([item 10](#the-likely-first-bottlenecks)).

The raw results (k6 logs, `docker stats` every 10 s, the top queries and the
app's errors for each run) are not in the repository: they stay with whoever
ran the test.

## The likely first bottlenecks

These are in the order to check them. The first one is measured: on the
10,000-member seed, a laptop's Postgres hit 390% CPU at 20–30 req/s, while
Next.js and the API each stayed near 10%.

1. **The trending sidebar on every page.** `PostsService.trending` scores *every*
   top-level post from the last 7 days with two `count(*)` subqueries each, then
   sorts them, and the shell calls it on every page render. With 10k members
   (1,885 posts in the window) it took 160 ms of Postgres time per call. At 1M
   members there are about 190k posts in the window, so expect seconds per call.
   Fix: cache the result for a minute (it is the same for everyone apart from
   blocks and mutes, which can be filtered after), or keep like and reply counts
   on the post row.
2. **Like and reply counts computed per post on every read.** Every post shown
   (30 per feed page) runs `count(*)` over its likes and replies, joined to
   `members` to drop inactive accounts. A popular post with 100k likes costs 100k
   rows every time someone scrolls past it. Fix: counter columns updated on
   like, unlike and reply, or a periodically refreshed count.
   **Done** (migration `0011_post_counters`): `posts.like_count` and
   `posts.reply_count`, kept by triggers. On the 10k seed, a 10→30 req/s ramp
   went from about 33 s to 27 s of Postgres CPU in the app database. The 30
   most-liked posts now read in 0.08 ms instead of 63 ms, and the trending
   ranking takes 2 ms instead of 24 ms.
3. **Kratos `whoami` and a `members` UPDATE on every API call.** *Done
   (14 October 2026).* The session guard used to ask Kratos about the cookie on
   every request (Kratos queries its own tables in the same Postgres) and then
   write `last_seen_at`: 3–5 Kratos round trips and 3–5 row writes per page view.
   Now `KratosService` reuses a valid `whoami` answer for `WHOAMI_CACHE_TTL_S`
   (30 s) in Redis, keyed by a SHA-256 of the cookie, and the guard writes
   `last_seen_at` at most every 5 minutes. `members.active` is still read on
   every request, so suspensions apply at once, and the web app's `/logout`
   drops the cached entry before Kratos ends the session. Still to do: have
   Next.js fetch the shell's `/v1/me` once per render (it already uses React
   `cache`).
4. **Postgres connections and settings.** *Done (14 October 2026).* The API's
   `pg.Pool` now keeps **20 connections** (`DATABASE_POOL_MAX`; pg's default was
   10), and `infra/deploy/compose.yml` runs Postgres with `shared_buffers=4GB`,
   `effective_cache_size=10GB`, `work_mem=16MB` and `maintenance_work_mem=512MB`
   for the 16 GB production server (2GB / 5GB / 256MB when it was planned at
   8 GB). Staging sets smaller values in its `.env`
   ([deployment/staging.md](deployment/staging.md)). Check the
   `pg_stat_activity` query above to see whether 20 is still the right number.

   **Measured on a laptop** (10k-member seed, production web build, 200
   sessions, `-e PROFILE=ramp -e RAMP=20,40,60 -e CLIMB_S=10 -e HOLD_S=30`):

   | | Before | After |
   | --- | --: | --: |
   | Kratos `whoami` calls | 14,070 | 1,714 (−88%) |
   | p95, all requests | 66 ms | 52 ms |
   | p95 at 60 req/s | 72 ms | 48 ms |
   | errors | 0% | 0% |

   With a harder ramp (`RAMP=60,90,120`, 60 s climbs) both versions fail from
   90 req/s: pages time out at about the same rate, while API calls are faster
   after (p95 2.75 s before, 1.85 s after). Past that point the limit is the page
   renders (items 1 and 6), not the session guard.
5. **Indexes for the feed queries.** The Following feed filters on
   `author_id in (followed)` or `community_id in (joined)` and sorts by
   `created_at`. For a member who follows many busy accounts, Postgres may walk
   `posts_created_idx` backwards through a lot of rows. Check the plan with
   `explain (analyze, buffers)` for a heavy follower. `notifications` has no index
   on `actor_id` or `post_id`, so deleting a post or member scans the whole table
   (`clean.mjs` shows this). *Fixed:* migration `0010` adds
   `notifications_actor_idx` and `notifications_post_idx`.

   **Following with reposts: done (17 October 2026).** With reposts (ADR 0007)
   the Following query asked for "the viewer, or anyone in (their follows)". Postgres
   estimated that the same for every viewer, so it read every repost on the site on
   every Following page, and for someone following a dozen quiet accounts it still
   walked `posts_created_idx` through most of the posts. `PostsService.entries`
   now reads the visible members and joined communities first and passes them as
   arrays, so the plan fits the viewer, and migration `0016` adds
   `reposts_created_idx` (newest reposts site-wide) and
   `reposts_post_created_idx` (a post's reposts in time order, replacing
   `reposts_post_idx`). Pages are identical before and after: 3,029 pages for 504
   viewers and 230 profiles, with mutes, blocks and suspended members, compared
   entry by entry.

   **Measured** on a 200k-member seed with 1.5M reposts, against Postgres limited
   to 4 vCPU / 8 GB with the production settings, calling `PostsService` directly
   (page 1, 30 posts, p50; the heavy viewers follow the 200, 1,000 or 5,000
   most-followed accounts, or the 1,000 members who repost most):

   | Following | Before | After |
   | --- | --: | --: |
   | follows 10–15 accounts | 128 ms | 16 ms |
   | the same, page 5 | 299 ms | 14 ms |
   | follows 200 / 1,000 / 5,000 popular accounts | 151 / 138 / 270 ms | 29 / 42 / 100 ms |
   | follows the 1,000 busiest reposters | 153 ms | 40 ms |
   | pages per second, 20 at once, light / 1,000-follow viewers | 18 / 15 | 214 / 106 |

   The profile Posts tab is unchanged at about 10 ms. Through the web app (20k
   members, 30k reposts, production build) a Following-heavy k6 mix at 30 req/s
   took Postgres from 122% to 69% CPU. Before reposts existed, the 1,000-follow
   viewer took 7 ms: most of what is left for very large follow lists is planning
   the arrays (about 1 ms per 1,000 members each time one appears).
6. **Next.js SSR CPU.** One `next start` process renders on one core. When the
   database is no longer the limit, expect `web` to sit at about 100% in
   `docker stats`. Fixes: run two or more web replicas (or Node cluster) behind
   nginx, cache the parts of pages that are the same for everyone, and keep the
   number of API calls per render down.
   **Workers: done (17 October 2026).** The web image runs `WEB_WORKERS` copies
   of the server on one port with Node's cluster module (`apps/web/workers.mjs`;
   4 in production, 1 on staging). On a 4-core machine running everything
   (Postgres, Kratos, the API, the web app and k6; 20k-member seed, `journeys.js`):

   | Web processes | Most req/s sustained | p95 at 30 req/s | What gave out |
   | --- | --: | --: | --- |
   | 1 | ~35 | 573 ms | the web process, at 100% of one core |
   | 4 | ~53 | 226 ms | the whole machine, at 100% |

   At the limit, page rendering used about 45% of the machine's CPU, Postgres
   about 40%, Kratos 8% and the API 7%. Fewer API calls per render is still to do.

   **Visitors' pages kept: done (9 December 2026).** The proxy container keeps
   each page drawn for a visitor for 30 seconds, and gives it to the next visitors
   ([ADR 0043](adr/0043-visitors-pages-kept-30-seconds.md)). Members' pages are
   drawn as before. Measured on a Mac with `visitors.js` (10 s climbs, 20 s
   holds): the production web build with one web process, the API, the proxy
   and k6 all on the Mac, with the local database (56 posts, 22 people and 9
   communities in the mix).

   | The proxy | Held: no failures, p95 under 300 ms | Above that |
   | --- | --- | --- |
   | As on `staging`, keeping nothing | 40 a second, p95 39 ms | 80: no failures, but p95 735 ms. 160: 47% failed |
   | Keeping visitors' pages | 640 a second, p95 240 ms (the highest step run) | not reached |

   At 160 a second, 94% of visits got a kept page. The local data has few pages,
   so most visits share one. The full-scale run's 500 posts spread visits more
   thinly, so fewer would get a kept page there. That is not measured yet: run
   `visitors.js` again on the rented servers, through port 3100 as before.
7. **One API process.** The same applies to NestJS. The rate limits are counted
   in Redis (17 October 2026), so more than one API process is now possible.
   **Built and measured (6 December 2026).** The API image runs `API_WORKERS`
   copies of the API on one port (`apps/api/src/workers.ts`), with Postgres
   allowed 200 connections ([ADR 0039](adr/0039-several-api-processes.md#on-a-server-of-productions-size)).
   On these servers, 4 processes against 1: Trivia questions were about a
   quarter less late (4,000 players: p95 0.90 s against 1.17 s), with the API
   using up to 3 cores. Signed-in pages at first got slower (at 50 a second,
   p95 607 ms against 223 ms), because each process worked out Discover's
   ranking itself. Now one process works out each minute and the others read it
   from Redis ([ADR 0014](adr/0014-discover-and-top-replies.md#amendment-6-december-2026-one-api-process-works-out-each-minute)).
   After that change, p95 at 50 a second was 250 ms with 4 processes and
   219 ms with 1. At 70 a second, both failed: the server's 8 cores are the
   limit there, with Postgres using about 4 of them.
8. **The communities list's member counts.** *Done (4 December 2026).* The
   shell asks for the communities list on every page, and each call counted
   every community's memberships, joined to `members` to keep active members
   only: 2.9 s of Postgres time a call at 1M members. Migration `0062` keeps
   `communities.member_count` by triggers, as `posts.like_count` is (item 2):
   joining, leaving, suspending and reinstating move it in the same transaction.
   On a 200,000-member seed (79,000 memberships), with Postgres limited to
   4 cores with production settings:

   | `GET /v1/communities` | Before | After |
   | --- | --: | --: |
   | the query, alone | 200 ms | 0.06 ms |
   | one call at a time, median | 233 ms | 19 ms |
   | 10 at once: calls a second | 10 | 534 |
   | 10 at once: p95 | 1.55 s | 40 ms |

   Every join or leave now writes its community's row, so joins to one
   community wait for each other: 129 joins a second into one community from
   10 connections at once on that seed, against about 925 a second spread over
   six.
9. **Postgres planning the same queries again and again.** *Done (7 December
   2026).* At 50 signed-in requests a second, Postgres used 3.35 cores, and most of
   that was planning queries, not running them: 2.25 s of planning a second against
   0.51 s of running. Loading a list of posts took 21 ms to plan and 3 ms to run, on
   every call. Kratos also opened 57 new Postgres connections a second. Now the API
   has Postgres plan each query it keeps sending once on each connection
   ([ADR 0040](adr/0040-plan-queries-once.md)), and Kratos keeps its connections
   open (#260). On these servers, from the same copy of the database, with 4 API
   and 4 web processes:

   | Signed-in pages | Before | After |
   | --- | --: | --: |
   | At 50 a second: p95 | 232 ms | 87 ms |
   | At 50 a second: Postgres's CPU | 3.35 cores | 0.76 cores |
   | At 50 a second: the whole server's CPU | 6.20 cores | 3.48 cores |
   | At 50 a second: Postgres planning, a second | 2.25 s | 0.10 s |
   | The ramp of 50, 70, 90 a second | 26% failed | none failed, p95 95 ms |
   | The ramp of 110, 130, 150 a second | | 1 of about 13,000 failed at 110; past it at 130 |

   At 110 a second the web app's 4 processes used about 3.4 cores, nearly all
   they can, and the server's 8 cores were nearly full: Postgres 1.5, the API 1.2,
   Kratos 0.5. The web app is now the limit (item 6).

10. **Web processes keeping the pages they rendered.** *Fixed (8 December 2026)
    by moving to Node.js 24.* Under heavy load on Node.js 22, a web process kept
    every page it had finished, and grew until it ran out of its 768 MB heap. It is
    most likely also why the processes grew to about 1.8 GB each in the full-scale
    run above. The cause is upstream, in two parts:
    - React's server renderer, inside Next.js, ends every page by aborting an
      `AbortController` with a new `Error` ("This render completed successfully").
      That `Error` keeps the frames of its stack until something reads `stack`, and
      one frame holds the `setImmediate` callback the page finished in
      ([react/react#37289](https://github.com/react/react/pull/37289), not merged).
    - On Node.js 22, a `setImmediate` callback that has run still holds its
      AsyncLocalStorage store, which is that page's state. It also stays linked to
      the other callbacks of the same tick, each with another page's state
      ([nodejs/node#66129](https://github.com/nodejs/node/issues/66129)). Node.js
      24.20.0 fixed this ([nodejs/node#53443](https://github.com/nodejs/node/pull/53443));
      22.x did not get the fix.

    On a busy process every tick runs callbacks of several pages, so each finished
    page keeps the pages that were in progress with it, and those keep the next
    ones. A connection to the API opened during one page keeps that page, so it
    keeps the whole chain after it for as long as the connection is open. Heap
    snapshots of a growing process showed about 900 finished requests kept this
    way, with their API responses.

    The images and CI now run Node.js 24.23. React's `Error` still keeps one
    callback, but on Node.js 24 that callback no longer holds a page, so nothing
    builds up. On Node.js 22, reading the `stack` of each abort reason once also
    broke the chain, in the same test.

    Measured on a laptop with the production images (4 web processes, 768 MB heap
    each) behind the proxy container (nginx 1.30.8), 10 minutes of about 280 to
    380 signed-out requests a second: pages (`/`, `/p/<id>`, `/u/<handle>`,
    `/c/<slug>`), API reads, and a POST every fourth page. "Heap" is the heap
    still in use after a full garbage collection.

    | Proxy to the web app | Node.js 22 | Node.js 24 |
    | --- | --- | --- |
    | As on `staging`: up to 1,000 requests a connection | One process at a time grew by about 5 MB a second, to its heap limit in about 4 minutes. The other three stayed at 60–90 MB. | 54–83 MB from the first minute to the last. The busiest process took 46% more requests than the least busy, at 93% of its event loop on average. |
    | As in #266: up to 100 requests a connection | All 4 grew without levelling off: 60–80 MB at 1 minute, 278–436 MB at 10 minutes | 51–84 MB from the first minute to the last. All 4 took about the same number of requests, at 91–92% of their event loops on average. |
    | Pages, with 100 a connection: p50 / p90 / p99 | 121 / 282 / 546 ms, 284 requests a second | 82 / 214 / 546 ms, 336 requests a second |

    **Why the proxy's setting changed which process grew.** On Node.js 22 a process
    grew only while its event loop was busy all the time: then every tick mixed
    several pages. With up to 1,000 requests a connection, the proxy opens new
    connections less often, and Node.js's cluster spreads only new connections over
    the processes. So the load stays uneven. In the run that measured it, the
    process that grew was at 100% of its event loop, while the others were at
    85–94%. Its growth made garbage collection take more of its time, which kept it
    at 100%, until it ran out of heap. With 100 requests a connection, new
    connections spread the load evenly. All 4 processes were near 95%, and all
    grew, more slowly.

    Run this load again before the web image moves to another Node.js major
    version or a new major version of Next.js.

## Cleaning up

- **Rented servers:** delete both, with the network and the firewall. To run
  again later without seeding for an hour and a half, first stop the stack on
  `lt-app` and take a snapshot of it in the console (the server's **Snapshots**
  tab). A new server made from it has the seeded database and the built
  images; check its private address and change `LOADTEST_BIND` and `SITE_URL`
  if it differs.
- **Dev database:** `pnpm --filter @heynaija/loadtest clean`. It deletes the
  Kratos identities, then every row that belongs to a load-test member or post,
  including anything you did to them while browsing, the Trivia rounds the host
  ran with The Arbiter's posts for them, and the host's age record. It removes
  `.sessions.json` and `.trivia-host.json`.
  On 10k members it takes about two minutes, mostly in foreign-key checks on
  `notifications`.
