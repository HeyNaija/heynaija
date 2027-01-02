# Running HeyNaija locally

This guide runs the web app and the API on your own machine. The
[README's quick start](../README.md#run-it-locally) is the short version of steps 1
to 3.

Coding agents should also read [AGENTS.md](../AGENTS.md). It has the rules for
working beside other people and agents on a shared machine.

## What you need

- Node 24 or newer
- pnpm 10
- Docker

## 1. Set up the stack

```bash
pnpm install
pnpm infra:env          # writes or tops up .env with random local secrets
pnpm infra:up           # Postgres :5433, Redis :6380, Kratos :4533/:4534, Mailpit :8026, MinIO :9100/:9101
pnpm build
pnpm db:migrate
pnpm db:seed            # creates the launch communities (safe to re-run)
pnpm media:init         # creates the two storage buckets on the local MinIO
pnpm demo:seed          # optional: 14 demo members, threads, images, likes and follows (re-run to refresh)
```

## 2. Start the servers

Run each one in its own terminal:

```bash
pnpm dev:api
```

```bash
pnpm dev:web
```

`dev:api` recompiles and restarts itself when API code changes.

## 3. Join

Joining needs an invite while the `inviteOnly` flag is on, and it is on by default
([feature flags](feature-flags.md#inviteonly)). Create an invite:

```bash
pnpm invite:create --uses 5 --days 14 --note "first testers"
```

Then open `http://127.0.0.1:3000/join?code=<the code>`.

Use `127.0.0.1`, not `localhost`. Kratos issues its cookies for `127.0.0.1`.

Sign-up and sign-in codes come by email. Locally, every email lands in Mailpit at
<http://127.0.0.1:8026>. Kratos hands each code to the API on `:4000` to send
([ADR 0035](adr/0035-sign-in-codes-sent-by-the-api.md)), so signing in needs the API
running.

### Demo members

If you ran `pnpm demo:seed`, each demo member can sign in as
`<handle>@demo.heynaija.test` with the code Mailpit catches.

`pnpm demo:clean` removes the demo members and everything they did.

### Google sign-in

Google sign-in is off locally until you set it up. Follow
[google-sign-in.md](deployment/google-sign-in.md).

## Notification emails

The API emails a notification a few minutes after it happens. The wait is
`EMAIL_DIGEST_DELAY_S` (see `.env.example`). Set it to 10 to see one quickly.

A member gets these emails only if they have email on in Settings. Members who
joined before email existed start with it off.

If your stack is older than this feature, run `pnpm infra:env` and `pnpm infra:up`
again so the API can reach Mailpit's SMTP port.

## Optional features

### Gists

Gists are live audio rooms ([ADR 0017](adr/0017-calls-and-meetings.md)). They need a
media server, LiveKit, which `pnpm infra:up` does not start. To try them locally:

1. Run `pnpm infra:env`. It adds the `LIVEKIT_*` keys to `.env`.
2. Run `pnpm infra:livekit`. It starts LiveKit v1.13.11 on `127.0.0.1:7880` for
   signalling, with `:7881` TCP and `:7882` UDP for media.
3. Restart the API.

Without LiveKit, every `/v1/gists` route answers 404. With it, the `gists` feature
flag decides who has Gists. In development that is everyone
([feature flags](feature-flags.md)).

This setup works only on your own machine: its config in
`infra/compose/docker-compose.dev.yml` advertises `127.0.0.1` for media. For a
server, follow [livekit.md](deployment/livekit.md).

### Games

Games has its own guide, [GAMES.md](games/GAMES.md), and its decisions are in
[ADR 0028](adr/0028-games.md).

Games is behind the `games` feature flag ([feature flags](feature-flags.md)). It is
on in development and staging, and off in production until launch. A site moderator
can turn it on, turn it off, or turn it on for named members only, from
**Moderation**, **Feature flags**.

Its settings in `.env`:

| Setting | What it does |
|---|---|
| `GAMES_TOKEN_KEY` | Encrypts members' Lichess tokens. It is 64 hex characters, and `pnpm infra:env` adds it. Without it, the chess page says connecting is not available. |
| `LICHESS_URL` | Where the API connects chess accounts. Without it, connecting goes to the real lichess.org, locally too. |
| `KENO_DRAW_EVERY_MS` | How often Keno draws, in milliseconds. The default is every five minutes. |
| `KENO_DAILY_TOKENS` | How many free Keno tokens each member gets a day. The default is 20. |
| `CHESS_STANDINGS_EVERY_MS` | How often the standings of community chess tournaments are read from Lichess. The default is every two minutes. |

### Keke

Keke is the help bot ([ADR 0030](adr/0030-keke.md)). It answers members who mention
@keke, from the site's own pages. It stays off until it has a model key. To turn it
on:

1. Put one or both of these keys in `.env`:
   - `ANTHROPIC_API_KEY`, for Claude Haiku 5.5 directly at Anthropic.
   - `OPENROUTER_API_KEY`, for DeepSeek V4.1 Flash. It also serves Haiku when there
     is no Anthropic key.
2. Restart the API.

The `keke` and `kekeDeepSeek` flags then decide who Keke answers, and with which
model.

Keke reads the pages from `WEB_PUBLIC_URL`, so the web app must be running there.

`KEKE_MONTHLY_BUDGET_USD` caps Keke's spending each month. The default is 10.

Before turning Keke on anywhere, try both models on about 40 written questions. It
costs real money, about ten cents a model. Nothing is written to the database.

```bash
pnpm keke:try --site https://staging.heynaija.ng
```

The last line for Haiku says how many tokens came from Anthropic's cache. If it says
0, caching is not working, and the run can go over the limit a minute.

With the `kekeNews` flag on as well, Keke also writes a daily news roundup
(ADR 0030, "The daily news"):

- Every hour, it reads the news feeds of ten Nigerian outlets.
- At 05:30 Nigerian time, it drafts the day's stories for a site moderator to
  approve on `/mod`.
- At 08:00, it posts the approved stories in Naija Today.
- With the `kekeNewsAutoPost` flag on (as it is in development), a draft nobody
  approved or skipped is posted at 08:00 too, with a line saying AI can make
  mistakes. Off, that day is missed.

## Stop the stack

`pnpm infra:down` stops the stack. `pnpm infra:logs` follows its logs.

Local state lives in `infra/compose/.data/`.

## If the site looks unstyled

If the dev site suddenly looks unstyled after a CSS change, restart `pnpm dev:web`.
The dev server has served a stale stylesheet more than once.

If that is not enough, stop it, delete `apps/web/.next`, and start it again.

## Design

Tokens, primitives and the layout live in `apps/web/app/globals.css`.

The rules are in [PLAN.md §6](../PLAN.md#6-design-system): the palette, radius by
role, cards on a sage ground, and no gradients. The full design system is in
[apps/web/DESIGN.md](../apps/web/DESIGN.md).

Icons come only from `apps/web/app/ui/icons.tsx`.

## Checks

```bash
pnpm typecheck
```

```bash
pnpm test        # every package's tests, the web ones too; the API's run on a scratch Postgres database (needs `pnpm infra:up`)
```

```bash
pnpm e2e posting # browser tests for one area, with Playwright against the local stack
```

[e2e.md](e2e.md) explains the browser tests.

After editing the feature roadmap registry, `docs/feature-roadmap.json`:

```bash
pnpm roadmap:generate   # writes docs/FEATURE_ROADMAP.md
pnpm roadmap:check      # fails if the generated Markdown drifts (also in CI)
pnpm roadmap:test       # registry schema, evidence paths and generation integrity
```

After editing governance text:

```bash
pnpm governance:check
```

After changing `packages/db`:

```bash
pnpm migrations:check && pnpm migrations:test && pnpm db:check
```

After changing a shell script, run its own `*.test.sh` beside it, and:

```bash
pnpm shell:test   # every script can be stopped: each timeout has -k, and no terminal input
```

CI (`.github/workflows/ci.yml`) runs on every pull request. It runs the build,
typecheck, tests, the roadmap, governance and migration checks, a dependency audit,
and the browser tests against a production build ([e2e.md](e2e.md)).
