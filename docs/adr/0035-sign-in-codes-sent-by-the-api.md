# ADR 0035 — Sign-in codes are sent by the API, with limits by email address

**Date:** 5 December 2026 · **Status:** Proposed. Built in PR #236, merged
5 December 2026 · **Roadmap:** `email-signin`, `rate-limits` ·
**Amends:** [ADR 0003](0003-passwordless-sign-in.md) (who sends the code) ·
**Related:** [ADR 0002](0002-conventional-stack-with-kratos.md),
[ADR 0012](0012-auth-service-boundary.md), [ADR 0034](0034-nginx-sends-the-api-its-requests.md),
[loadtest.md](../loadtest.md), [deployment/production.md](../deployment/production.md)

## Context

Every sign-in or sign-up by email needs one email with a code. Until now Kratos sent
it itself, over SMTP (ZeptoMail in production, through `KRATOS_SMTP_CONNECTION_URI`).
Three things go wrong when many people join at once:

- **Kratos sends one email at a time.** Its courier takes 10 messages, sends them in
  turn, waits a second and takes 10 more. Each email to ZeptoMail took about 1 to
  1.25 seconds in production, so Kratos sends about **45 to 55 codes a minute**. A
  code lasts 15 minutes, so if more than about 700 people ask within a few minutes,
  the last of them get a code that has already expired. Only one Kratos may send
  (a second would send every code twice), so more servers do not help.
- **The only limit is per visitor address.** nginx allows 10 posts a minute to
  Kratos's forms from one address, with 10 more at once. A sign-in takes at least two
  posts (ask for a code, enter it). Many people on Nigerian mobile networks share one
  address, so about 5 of them can sign in, and the rest see a bare nginx error page
  with "429 Too Many Requests".
- **Nothing limits codes to one email address.** Within the address limit, anyone can
  make us email codes to a stranger again and again.

`/join`'s invite check and age check have the address problem too: 20 a minute per
address (`apps/api/src/rate-limit.ts`).

## Decision

### Kratos hands every email to the API

Kratos's courier uses its `http` delivery strategy
(`courier.delivery_strategy: http`). For each email, it posts the recipient, subject,
plain-text body, HTML body and template type to the API's
`POST /internal/kratos/courier` (`infra/kratos/courier.jsonnet`). The request carries
the webhook secret, as Kratos's other webhooks do. The `/internal` paths are reached
only on Kratos's own network: nginx never sends them on, and neither does the web app.

Kratos still makes every code, renders every email from our templates
(`infra/kratos/courier-templates`) and checks every code. The API only delivers the
email. Accounts stay Kratos's (ADR 0002).

The API answers at once and sends later:

1. **Limits by email address** (below). An email over a limit is not sent. The API
   still answers 202, so Kratos does not try again.
2. **A queue of its own** (`sign-in-mail` in BullMQ), apart from notification emails,
   so a backlog of those never holds a code back.
3. **10 sent at a time**, over one pooled connection to the sign-in mail account.
4. **A site-wide ceiling**: at most `SIGN_IN_CODES_PER_MINUTE` emails a minute (600 by
   default). The rest wait in the queue. An email still waiting when its code expires
   is dropped, since it would be no use.

**The sign-in mail account** is `SIGN_IN_SMTP_CONNECTION_URI`. Compose fills it from
`KRATOS_SMTP_CONNECTION_URI`, so production keeps sending codes through ZeptoMail.
When the account fails, the API tries the main mail account (`SMTP_CONNECTION_URI`,
Resend) once. Before, a failure had no fallback.

**Kratos keeps a message it could not hand over** and tries again on its next round,
a second later, up to 120 times (`courier.message_retries`). So a code asked for while
the API restarts in a deploy goes out once the API is back. Kratos now takes up to 100
messages a round (`courier.worker.pull_count`), since each hand-over takes milliseconds.

### Limits by email address

Each email counts against two limits, both an hour long, in Redis:

- **5 to one email address from one visitor address.** The visitor address is the one
  nginx sets in `X-Real-IP`. Kratos passes it on because `X-Real-Ip` is added to its
  header allowlist (`clients.web_hook.header_allowlist`). A request with no address
  (development, tests, Kratos's own) counts as one shared address.
- **10 to one email address from anywhere.**

The pair limit is checked first, and an email it refuses counts nowhere else. So
someone asking from one address can use up only their own 5, not the owner's 10.
Someone with several addresses can still use up the 10 and stop codes to that inbox
for up to an hour. Signing in with Google needs no code and is not affected.

Kratos still shows "we sent you a code" for an email over a limit: the form has
already answered when the API sees the email. So the code page says how many codes
we send and that Google needs none.

### Wider limits per visitor address

- **nginx**: 60 posts a minute to Kratos's forms from one address, with 120 more at
  once (was 10 and 10). That lets about 60 people on one address sign in at once,
  then one more every two seconds.
- **`/join`**: the invite check and the age check allow 120 a minute per address (was 20).

When nginx refuses a post, a browser gets the page `/too-many-tries` with status 429.
It says to wait a minute and try again, and that Google needs no code. A request that
asks for JSON (the iOS and Android apps) gets a Kratos-style JSON error with status 429.

### A way back

`KRATOS_COURIER_DELIVERY=smtp` in the server's `.env`, then a deploy, puts Kratos back
to sending over SMTP itself. It keeps its SMTP settings for that. The limits by email
address and the queue do not apply then.

## Measured

On 5 December 2026, on a laptop, against a Kratos of its own with this config, this
branch's API, and a stand-in mail server that takes 1 second to accept each email (as
ZeptoMail did in production):

| | 60 sign-up codes asked for at once | Rate |
| --- | --- | --- |
| Kratos sending itself (before) | last one sent after 65 s | about 55 a minute |
| Kratos handing them to the API (now) | last one sent after 8 s | about 450 a minute |

- **The limits:** 6 codes asked for one inbox from one visitor address sent 5. Then 6
  more from a second address sent 5 more, and none after that: 10 in all.
- **A restart:** a code asked for while the API was stopped arrived 5 seconds after it
  started again, 25 seconds later.
- **The email** was the same as before: our template, with a text part and an HTML
  part, from `SMTP_FROM_ADDRESS`.
- **nginx** (`nginx:stable` in Docker, with the rendered template): 122 posts from one
  address went through. The next got status 429 with `/too-many-tries`, or JSON when
  asked for. A second address and page loads went through. Two seconds later posts
  went through again.

## Consequences

- **Codes depend on the API and Redis.** If the API is down for more than about two
  minutes, Kratos gives up on the codes asked for meanwhile. If Redis is down, the API
  answers 503 and Kratos tries again. The limits fall back to each process's memory,
  as other limits do.
- **Codes sit in Redis** while queued, for seconds normally. Finished jobs are removed
  at once, failed ones after 15 minutes. Codes and email bodies are never logged.
- **Development and CI** send codes the same way: Kratos posts to the API on `:4000`,
  which sends to Mailpit. Signing in locally now needs the API running.
- **Google first** was already the order on the sign-in page; the sign-up page keeps
  email first (Google asks for a handle after it).
- Not done here: a limit per visitor address in the API, since too many people share
  one, and a protection against a flood from many addresses (Cloudflare's rate
  limiting rules are the place for that).
