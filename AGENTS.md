# Notes for coding agents

HeyNaija is a Nigeria-first social network being built toward community
ownership. Joining needs an invite while the `inviteOnly` flag is on (ADR 0033).
Read these before non-trivial work:

- [README.md](README.md): what HeyNaija is, architecture sketch, quick start.
- [docs/development.md](docs/development.md): full local setup, optional features
  (Gists, Games, Keke), checks.
- [PRODUCT.md](PRODUCT.md): users, terminology, brand rules. Its list of what is
  built is a summary; the roadmap below is the full inventory.
- [docs/FEATURE_ROADMAP.md](docs/FEATURE_ROADMAP.md): the canonical inventory of
  what is built, what is next and what is not planned.
- [PLAN.md](PLAN.md): product plan; §6 is the binding design system.
- [apps/web/DESIGN.md](apps/web/DESIGN.md): the full design system that PLAN.md §6
  points to.
- [docs/adr/](docs/adr/): decisions. Check for an ADR before changing auth,
  feeds, notifications, reposts, governance or age rules, and add one for a new
  decision of that size.

## Layout and boundaries

| Path | Owns |
| --- | --- |
| `apps/web` | Next.js app. Proxies `/kratos` to Kratos, and `/api/v1` to the API where no nginx does (development, CI; ADR 0034). |
| `apps/api` | NestJS + Fastify API, one folder per domain in `src/` (posts and feeds, members, communities, moderation, notifications, email, push, games, ...). Tests sit beside the code as `*.test.ts`. CLIs in `src/cli/`. |
| `packages/db` | Drizzle schema (`src/`), migrations (`drizzle/`), community seed data. |
| `infra/kratos` | Kratos config, identity schema, webhooks (`*.jsonnet`) and email templates (`courier-templates/`). |
| `infra/compose`, `infra/deploy` | Local stack and deployment. |
| `e2e`, `loadtest` | Playwright suite and load tests. |

- **Accounts belong to Ory Kratos** (passwordless: emailed code, Google, or Sign
  in with Apple for the iOS app, `infra/kratos/apple.jsonnet` and ADR 0026). Do
  not write auth, session or password code ourselves; the API asks Kratos who a
  session belongs to on every request. `members.id` is the Kratos identity ID.
- **Everything else belongs to the API.** The web app does not touch the database.
- **The browser talks to more than the web app:** pictures upload straight to
  storage with a signed URL (`apps/web/app/ui/use-image-drafts.ts`), GIF search
  calls GIPHY and KLIPY, and Gists connect to LiveKit.
- **The iOS and Android apps** (the `heynaija-mobile` repo) use the same API, so
  a change to an endpoint or its replies can break them.
- `apps/web` uses a Next.js version newer than your training data; read
  [apps/web/AGENTS.md](apps/web/AGENTS.md) and the bundled Next docs before
  writing web code.

## Working locally

The dev stack (Postgres, Redis, Kratos, Mailpit, MinIO) is shared with people and
other agents on this machine. Do not stop it, reset it or wipe
`infra/compose/.data/` unless asked.

- Setup and run: see [docs/development.md](docs/development.md). `pnpm dev:api`
  and `pnpm dev:web` may already be running from the main checkout. Reuse them
  only for work in that checkout: they serve its code, not a worktree's (see
  "Working in a worktree").
- Open the app at `http://127.0.0.1:3000`, never `localhost` (Kratos cookies are
  issued for `127.0.0.1`).
- Emails (sign-in codes, notifications) land in Mailpit at `http://127.0.0.1:8026`.
- Never edit `.env` by hand or print its secrets; `pnpm infra:env` writes it, in
  the main checkout only.
  New variables go in `.env.example` (and `infra/deploy/.env.example` if
  deployments need them).
- If the web app looks unstyled after a CSS change, restart `pnpm dev:web`; if
  that fails, delete `apps/web/.next`.

## Changing things

- **Database:** edit the schema in `packages/db/src`, then `pnpm db:generate` to
  write a migration. Do not hand-edit or rewrite existing migrations, and never
  `drizzle-kit push` or reset the shared database.
  Run `pnpm db:migrate` on the shared database only for migrations already in
  `staging`. Try a migration that is not merged yet on a copy (see "Working in
  a worktree"): once applied to the shared database it cannot be taken back, and
  if the branch is renumbered later the new number makes the same changes again.
  Migrations after the baseline (27) are additive: new columns nullable or
  defaulted, and a destructive statement needs `-- allow-breaking: <reason>` on
  the line before it (`scripts/migrations.mjs` enforces this; `CONCURRENTLY` and
  `VACUUM` are refused). After merging `staging` into a branch, renumber yours
  if another migration landed first, by regenerating rather than editing the journal.
- **Generated files:** `docs/FEATURE_ROADMAP.md` comes from
  `docs/feature-roadmap.json` (`pnpm roadmap:generate`, then `pnpm roadmap:check`).
  Governance public/CAC text is checked with `pnpm governance:check`. Edit the
  source, not the output. When a feature ships or changes, update the roadmap
  registry so `/progress` stays true.
- **Docs follow code.** If a change alters behaviour described in README,
  `docs/development.md`, `docs/operations.md`, PRODUCT.md, an ADR's limitations
  or `docs/e2e.md`, update that text in the same change.
- **Pages visitors see** are kept by the proxy for 30 seconds and shared between
  visitors, for the pages listed in `KEPT_PAGES` (`apps/web/lib/page-cache.ts`,
  ADR 0043). A page on that list must be the same for every visitor: nothing per
  request (a nonce or a token), and nothing read from a cookie or header apart
  from what the proxy's key holds. Add a new public page to the list only when
  that holds.
- **Design:** tokens and primitives are in `apps/web/app/globals.css`; icons
  come only from `apps/web/app/ui/icons.tsx`. Keep the palette, no gradients, no
  new colours (PLAN.md §6). Must work at 320px wide.
- **Shell scripts** get a `*.test.sh` beside them, run on Linux. They must never
  hang where Ctrl-C cannot stop them. Under `timeout`, a command runs in a process
  group of its own; if it reads the terminal (`docker compose exec` does), the
  system stops it for good. So every `timeout` gets `-k`, and its command gets no
  terminal: `exec < /dev/null` at the top of a script that asks a person nothing,
  or `< /dev/null` on the command. `pnpm shell:test` checks every script.
- **Governance switches** (`NIN_VERIFICATION_ENABLED`,
  `BINDING_GOVERNANCE_VOTING_ENABLED`, `UNDER_18_ACCOUNTS_ENABLED`) stay false;
  the API refuses to start otherwise. Do not build around turning them on.
- **Branches and commits:** branches are `feat|fix|docs|ci/<slug>`. Commits are
  Conventional Commits with a scope and a lowercase subject, e.g. `fix(api): ...`,
  `feat(web): ...`, `test(e2e): ...`. Commit only when asked. Pull requests go
  into `staging` (never `main`, which deploys to production) and are merged with
  a merge commit; bring `staging` into your branch by merging, not rebasing. Work
  in a git worktree, not the main checkout (see "Working in a worktree").

## Working in a worktree

- A new worktree has no `.env` (git ignores it). Link the main checkout's:
  `ln -s <main checkout>/.env .env`. Never run `pnpm infra:env`, `pnpm infra:up`
  or `pnpm infra:down` in a worktree. The compose project is always named
  `heynaija-dev` and its data folder is `./.data` beside that worktree's compose
  file, so they would restart the shared containers on an empty database with
  new passwords.
- The servers on `:3000` and `:4000` run the main checkout's code. To try yours,
  run the worktree's own API and web on spare ports (check they are free with
  `lsof -nP -iTCP:3100 -iTCP:4010 -sTCP:LISTEN`). After `pnpm install` and
  `pnpm --filter "@heynaija/api..." build` in the worktree:

  ```bash
  # in apps/api; <redis> is .env's REDIS_URL with a database number of its own, e.g. /5
  APP_ENV=development API_PORT=4010 WEB_PUBLIC_URL=http://127.0.0.1:3100 \
    DATABASE_URL=<copy> REDIS_URL=<redis> EMAIL_SWEEP_EVERY_S=3600 PUSH_SWEEP_EVERY_S=600 \
    node --env-file=../../.env dist/main.js
  # in apps/web
  API_INTERNAL_URL=http://127.0.0.1:4010 WEB_PUBLIC_URL=http://127.0.0.1:3100 \
    ./node_modules/.bin/next dev -H 127.0.0.1 -p 3100
  ```

  Then point the browser tests at them: `E2E_BASE_URL=http://127.0.0.1:3100`,
  `E2E_API_URL=http://127.0.0.1:4010` and `E2E_DATABASE_URL=<copy>`.
- **A copy of the database**, for a branch's migration or its own data:
  `docker exec heynaija-dev-postgres-1 sh -c 'createdb -U heynaija heynaija_<branch> && pg_dump -U heynaija --no-owner heynaija | psql -q -U heynaija heynaija_<branch>'`,
  then `DATABASE_URL=<copy> pnpm db:migrate`. `<copy>` is `.env`'s
  `DATABASE_URL` with `heynaija_<branch>` as the last part. Drop it when done.
- Limits: Kratos knows only `:3000` and `:4000`. Its pages (sign-in, Settings)
  send the browser back to `:3000`, and its sign-up webhooks go to the API on
  `:4000`, which checks invites in the shared database. A test that signs up a
  member against a database copy fails there; leave such tests to CI.

## Product rules that are easy to break

- Say "members", not users, and "sign in", never "log in". Other terms:
  communities, invite, moderator, decision log, appeal, Discover / Latest / Following.
- Never claim community ownership, voting, verification or a treasury is live.
  Never invent members, posts, counts, votes or testimonials in UI or seed copy.
- Every post is public, apart from a circle's (docs/adr/0053), which only the
  people in that circle see; communities are public groupings. Do not imply privacy
  anywhere else, and never more for a circle than that ADR gives: it is private to
  the people who say they were there, and anyone can add a school.
- Feeds and moderation explain themselves ("why is this here"); keep that when
  changing them.
- Build for low-end Android on slow connections and for WCAG 2.2 AA: alt text on
  images, keyboard and focus handling, no layout shift while loading.
- Moderation notices never name the moderator or reveal their private note;
  reported members are not told who reported them.

## Checks

Run what covers your change before saying it is done:

```bash
pnpm typecheck
pnpm test                              # every package's tests, the web ones too (needs the dev stack)
pnpm --filter @heynaija/api test       # API tests alone, on a scratch Postgres
pnpm --filter @heynaija/web test       # web unit tests alone
pnpm roadmap:check                     # if you touched the roadmap registry
pnpm governance:check                  # if you touched governance text
pnpm migrations:check && pnpm migrations:test && pnpm db:check   # if you touched packages/db
pnpm shell:test                        # if you touched a shell script
pnpm e2e <area>                        # browser tests for what you changed, see below
```

There is no lint step; `pnpm typecheck` and `pnpm build` are the static checks.
CI (`.github/workflows/ci.yml`) runs build, typecheck, tests, the roadmap,
governance and migration checks, `pnpm audit --prod --audit-level high` and the
full e2e suite on every pull request.

## End-to-end tests

The Playwright suite ([docs/e2e.md](docs/e2e.md)) drives real browsers against
the dev stack on this machine, shared with the people and other agents working
here, and the whole of it keeps every core busy for many minutes. So:

- Run the tests for what you changed: `pnpm e2e posting` (a file),
  `pnpm e2e -g "bookmark"` (titles), `pnpm e2e --last-failed`. `pnpm e2e` with
  nothing named refuses outside CI. The Google sign-in tests restart Kratos and
  run on their own: `pnpm e2e:google`.
- A new test that needs members uses `newMember` (or `signUpOverHttp`) from
  `e2e/lib/members.ts`, which skips the sign-up pages; only a test of signing up
  itself goes through them (`signUp`).
- A test that reloads Settings uses `reloadSettings` from `e2e/lib/settings.ts`,
  not `page.reload()`. A reload there goes on to a fresh sign-in form, one more
  navigation after the reload itself, and a test that leaves the page or fills in
  a form before it lands fails now and then (`net::ERR_ABORTED`, or it finds
  itself back on Settings). The one exception is while an email change waits for
  its code, when a reload keeps its form.
- A test that opens the account menu uses `accountMenu` from `e2e/lib/members.ts`,
  which finds only the visible one. Right after a page loads, React can still hold
  streamed parts of the page in hidden `<div id="S:…">` containers for a moment,
  after their places are filled. `getByLabel` and `getByText` match hidden
  elements too, so a plain locator can find two and fail its strict check.
  `getByRole` leaves hidden elements out.
- Leave the whole suite to CI, which runs it on every pull request. For a branch
  with no pull request: `gh workflow run CI --ref <branch>`, then `gh run watch`.
  Run it here (`E2E_ALL=1 pnpm e2e`) only when asked to.
- Runs take turns. If `pnpm e2e` says it is waiting for another run, let it wait
  (up to 30 minutes); do not stop the other run or work around the lock. A run in
  the background still holds it, so do not start a second one meanwhile.
- `no-js.spec.ts` is marked as expected failures; a known limitation, not your bug.
- Add new spec files to the table in `docs/e2e.md`.

## Games module

Before working on anything under `apps/api/src/games`, `apps/web/app/(main)/games`,
or the `games` database schema, read [docs/games/GAMES.md](docs/games/GAMES.md)
and follow it, along with the `AGENTS.md` in each of those folders. If a change
conflicts with it, stop and ask rather than working around it.
