# ADR 0033 — Invite-only sign-up becomes a switch

**Date:** 3 December 2026 · **Status:** Proposed · **Roadmap:** `invite-signup` ·
**Related:** [ADR 0002](0002-conventional-stack-with-kratos.md) (Kratos and the invite webhooks),
[ADR 0020](0020-under-18-accounts-and-adult-labels.md) (the age asked at sign-up),
[ADR 0022](0022-app-sessions.md) (how the apps send the code and age),
[feature-flags.md](../feature-flags.md)

## Context

HeyNaija has been invite-only since the first beta. The code was checked in four places:
Kratos's registration webhook refused a signup without a usable code, the second webhook
spent it and only then kept the person's stated age, the session guard turned away any
account that had not spent one (`invite_required`), and `/join` and the apps' Join screen
asked for it first. There was no way to open sign-up without a release of the website, the
API and both apps.

The owner asked what it would take to stop asking for the code, and chose a switch that
can be turned off when the time comes, and on again if something goes wrong.

## Decision

**A feature flag, `inviteOnly`, on in every environment.** Off means anyone who passes the
age and handle checks can join without a code. A flag rather than a server setting, so an
admin can turn invite-only back on in seconds, without a restart, if sign-ups turn into
abuse. It is on by default everywhere, production included, so merging this changes
nothing anywhere; staging and the browser tests keep running invite-only, and the tests of
open sign-up turn it off for themselves (`e2e/tests/open-signup.spec.ts`).

It is read for everyone, not per member, through `invitesRequired`
(`apps/api/src/invites/invite-only.ts`). A list of members counts as on: a list makes no
sense for people who are not members yet, and this way it can never open sign-up by
accident. If the flags cannot be read, the production default (on) answers.

While it is off:

- **The registration webhook** does not check the code. The age check and the handle
  check run as before.
- **The second webhook** keeps the stated age for every new account, not only for one that
  spent an invite. A code that came with the signup is still spent if it has a use left, so
  an invite link's note still records where someone came from. The `invites` and
  `invite_redemptions` tables stay as they are.
- **The session guard** lets in an account that has not spent an invite. Every account
  Kratos saves has been through the webhooks, so it passed the same checks.
- **`GET /v1/signup/age`** says `needsInvite: false`. `/join` then shows no code field (a
  code from an invite link goes along in a hidden field, unchecked), the sign-up page no
  longer needs the invite cookie, and the apps leave out their code step.
- **`POST /v1/invites/check`** says any code is usable. App versions already on phones ask
  for a code before anything else and cannot be changed; with this they let people through
  whatever they type.

Wording that said joining needs an invite now says "Join HeyNaija" (sign-in pages, About,
home, Governance, the apps' buttons). Only `/join` and the apps' code step say an invite is
needed, and only while it is. Terms and Privacy no longer call the beta invite-only.

Turning it back on stops new joins without a code. Members who joined while it was off keep
their accounts: the guard only checks for an invite the first time it sees an account, and
by then the member exists.

## Before turning it off

These are not enforced by the code. Check them first:

1. **Email.** Each email sign-up sends a code, and so does each sign-in. A daily sending
   limit that is too small stops codes arriving for existing members too.
2. **Abuse.** The invite code was the only thing stopping scripted sign-ups. Confirm the
   sign-in rate limit is installed in production's nginx (`install-nginx.sh` is run by hand;
   deploys do not install it).
3. **New accounts posting video.** `VIDEO_MIN_ACCOUNT_AGE_DAYS` decides how long a new
   account waits before posting video (ADR 0019 §4.7). Check what production has.
4. **Moderators.** PLAN.md counts invite-only growth as the answer to a shortage of
   moderators; make sure enough are ready.
5. **App review notes.** The note in the mobile repository's `docs/release.md` says the app
   is invite-only. It must match production when an app is submitted.

## Limits

- A newcomer whose account is saved just before an admin turns invite-only back on, and who
  sends no request before it is, is turned away as "not created with an invite". The window
  is the moment between Kratos saving the account and the website or app asking `/v1/me`.
- The constitution text (`apps/web/lib/constitution.ts`) still says "the current invite-only
  beta". Changing it is a governance decision, not part of this.
- The local stack cannot try a full open sign-up against a branch's own API, because Kratos
  sends its webhooks to `:4000`; the browser test runs in CI.
