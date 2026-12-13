# HeyNaija

A Nigeria-first social network being built toward community ownership. Members
post, reply and talk in communities, on the web and in the HeyNaija apps.

- [/about](https://heynaija.ng/about) says why HeyNaija exists and where it is going.
- [/progress](https://heynaija.ng/progress) shows what is built and what comes next.

This repository holds the web app, the API and everything behind them. The apps are
in [heynaija-mobile](https://github.com/HeyNaija/heynaija-mobile).

## Status

- Production is at https://heynaija.ng, and staging at https://staging.heynaija.ng.
- Production is not publicly launched until the conditions in
  [PLAN.md §11](PLAN.md#11-definition-of-done-for-the-first-public-beta) are met.
- Whether joining needs an invite is the `inviteOnly` flag
  ([ADR 0033](docs/adr/0033-switchable-invite-only-signup.md)), which an admin turns on
  or off without a deploy. It is on by default; the owner turned it off in production
  on 4 December 2026, for now, so joining there needs no invite.
- Community ownership is the aim, not yet the fact. Identity verification, voting
  and the treasury are not live. No incorporation or legal community ownership is
  claimed. The draft constitution, and what it needs before adoption, are in
  [docs/governance/](docs/governance/README.md).

## How it fits together

```text
Browser ──> Next.js web app (127.0.0.1:3000)
              ├── /api/v1/*  ──> NestJS API ──> Postgres (members, posts, invites)
              │                      └──> Redis (BullMQ: image processing jobs)
              ├── /media/*   ──> object storage (public bucket of processed images)
              └── /kratos/*  ──> Ory Kratos ──> Postgres (identities, sessions)
                                     │  └──> Mailpit (dev email inbox)
                                     └── webhooks ──> API (invite check on signup)
```

- **Ory Kratos** owns accounts: email, handle, sign-in by emailed code or Google,
  and sessions. There are no passwords (ADR 0003). We write none of that ourselves.
- **The API** owns everything else. It asks Kratos who a session cookie belongs to
  on every request.
- **The web app** is the only thing the browser talks to, and it proxies the other
  two. In a deployment, nginx sends `/api/v1` straight to the API instead
  ([ADR 0034](docs/adr/0034-nginx-sends-the-api-its-requests.md)).

[ADR 0002](docs/adr/0002-conventional-stack-with-kratos.md) explains the
architecture and lists every known limitation.

| Path | What |
|---|---|
| `apps/web` | Next.js web app: feeds, threads, profiles, communities, moderation, and the account pages rendered from Kratos flows |
| `apps/api` | NestJS + Fastify API: session guard, invites, posts, communities, feeds, search, moderation, rate limits |
| `packages/db` | Drizzle schema, migrations and community seed data for the app database |
| `infra/kratos` | Kratos configuration and identity schema |
| `infra/compose` | Local stack: Postgres, Redis, Kratos, Mailpit, MinIO |
| `infra/deploy` | Deploying staging and production |

## Run it locally

You need Node 24 or newer, pnpm 10 and Docker.

```bash
pnpm install
pnpm infra:env          # writes .env with random local secrets
pnpm infra:up           # starts Postgres, Redis, Kratos, Mailpit and MinIO
pnpm build
pnpm db:migrate
pnpm db:seed            # creates the launch communities
pnpm media:init         # creates the storage buckets
```

Then start the API and the web app, each in its own terminal:

```bash
pnpm dev:api
```

```bash
pnpm dev:web
```

Create an invite:

```bash
pnpm invite:create --uses 5 --days 14 --note "first testers"
```

Open `http://127.0.0.1:3000/join?code=<the code>`. Use `127.0.0.1`, not `localhost`.

Sign-in codes land in Mailpit at <http://127.0.0.1:8026>.

The full guide is [docs/development.md](docs/development.md). It covers demo members,
emails, Gists, Games, Keke, the checks to run, and what to do when something looks
wrong.

## Documentation

| Document | For |
|---|---|
| [docs/development.md](docs/development.md) | Running it locally, optional features, checks |
| [docs/operations.md](docs/operations.md) | Moderators, the Founder badge, media storage, privacy requests |
| [docs/deployment/](docs/deployment/staging.md) | Deploying staging and production, and setting up the services they use |
| [docs/FEATURE_ROADMAP.md](docs/FEATURE_ROADMAP.md) | What is built, what is next and what is not planned |
| [PLAN.md](PLAN.md) | The product plan and the design system (§6) |
| [docs/adr/](docs/adr/) | Decisions, and why |
| [docs/e2e.md](docs/e2e.md) | The browser tests |
| [docs/governance/](docs/governance/README.md) | The draft constitution and governance framework |
| [AGENTS.md](AGENTS.md) | Notes for coding agents |

## Licence

HeyNaija is free software under the [GNU Affero General Public License v3](LICENSE).
