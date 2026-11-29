# Notes for coding agents

HeyNaija is a Nigeria-first, invite-only social network being built toward
community ownership. Read these before non-trivial work:

- [README.md](README.md): what works, local setup, architecture sketch.
- [PRODUCT.md](PRODUCT.md): users, terminology, what is and is not built, brand rules.
- [PLAN.md](PLAN.md): product plan; §6 is the binding design system.
- [docs/adr/](docs/adr/): decisions. Check for an ADR before changing auth,
  feeds, notifications, reposts, governance or age rules, and add one for a new
  decision of that size.

## Layout and boundaries

| Path | Owns |
| --- | --- |
| `apps/web` | Next.js app; the only thing the browser talks to. Proxies `/api/v1` to the API and `/kratos` to Kratos. |
| `apps/api` | NestJS + Fastify API, one folder per domain in `src/` (posts and feeds, members, communities, moderation, notifications, email, push, games, ...). Tests sit beside the code as `*.test.ts`. CLIs in `src/cli/`. |
| `packages/db` | Drizzle schema (`src/`), migrations (`drizzle/`), community seed data. |
| `infra/kratos` | Kratos config, identity schema, webhooks (`*.jsonnet`) and email templates (`courier-templates/`). |
| `infra/compose`, `infra/deploy` | Local stack and deployment. |
| `e2e`, `loadtest` | Playwright suite and load tests. |

- **Accounts belong to Ory Kratos** (passwordless: emailed code or Google). Do
  not write auth, session or password code ourselves; the API asks Kratos who a
  session belongs to on every request. `members.id` is the Kratos identity ID.
- **Everything else belongs to the API.** The web app does not touch the database.
- `apps/web` uses a Next.js version newer than your training data; read
  [apps/web/AGENTS.md](apps/web/AGENTS.md) and the bundled Next docs before
  writing web code.

## Working locally

The dev stack (Postgres, Redis, Kratos, Mailpit, MinIO) is shared with people and
other agents on this machine. Do not stop it, reset it or wipe
`infra/compose/.data/` unless asked.

- Setup and run: see README "Run it locally". `pnpm dev:api` and `pnpm dev:web`
  may already be running; reuse them rather than starting second copies.
- Open the app at `http://127.0.0.1:3000`, never `localhost` (Kratos cookies are
  issued for `127.0.0.1`).
- Emails (sign-in codes, notifications) land in Mailpit at `http://127.0.0.1:8026`.
- Never edit `.env` by hand or print its secrets; `pnpm infra:env` writes it.
  New variables go in `.env.example` (and `infra/deploy/.env.example` if
  deployments need them).
- If the web app looks unstyled after a CSS change, restart `pnpm dev:web`; if
  that fails, delete `apps/web/.next`.

## Changing things

- **Database:** edit the schema in `packages/db/src`, then `pnpm db:generate` to
  write a migration and `pnpm db:migrate`. Do not hand-edit or rewrite existing
  migrations, and never `drizzle-kit push` or reset the shared database.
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
  PRODUCT.md, an ADR's limitations or `docs/e2e.md`, update that text in the
  same change.
- **Design:** tokens and primitives are in `apps/web/app/globals.css`; icons
  come only from `apps/web/app/ui/icons.tsx`. Keep the palette, no gradients, no
  new colours (PLAN.md §6). Must work at 320px wide.
- **Governance switches** (`NIN_VERIFICATION_ENABLED`,
  `BINDING_GOVERNANCE_VOTING_ENABLED`, `UNDER_18_ACCOUNTS_ENABLED`) stay false;
  the API refuses to start otherwise. Do not build around turning them on.
- **Branches and commits:** branches are `feat|fix|docs|ci/<slug>`. Commits are
  Conventional Commits with a scope and a lowercase subject, e.g. `fix(api): ...`,
  `feat(web): ...`, `test(e2e): ...`. Commit only when asked. Pull requests go
  into `staging` (never `main`, which deploys to production) and are merged with
  a merge commit; bring `staging` into your branch by merging, not rebasing. Work
  in a git worktree, not the main checkout.

## Product rules that are easy to break

- Say "members", not users, and "sign in", never "log in". Other terms:
  communities, invite, moderator, decision log, appeal, Discover / Latest / Following.
- Never claim community ownership, voting, verification or a treasury is live.
  Never invent members, posts, counts, votes or testimonials in UI or seed copy.
- Every post is public; communities are public groupings. Do not imply privacy.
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
pnpm test                              # API tests on a scratch Postgres (needs pnpm infra:up)
pnpm --filter @heynaija/web test       # web unit tests
pnpm roadmap:check                     # if you touched the roadmap registry
pnpm governance:check                  # if you touched governance text
pnpm migrations:check && pnpm migrations:test && pnpm db:check   # if you touched packages/db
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
