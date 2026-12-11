# Sign-in: emailed codes and Google

Members never have a password ([ADR 0003](../adr/0003-passwordless-sign-in.md)).
They sign up and sign in with a one-time code that Kratos emails them, or with
Google. Whether signing up needs an invite, either way, is the `inviteOnly` flag
([ADR 0033](../adr/0033-switchable-invite-only-signup.md)): on, it does; off, it
does not.

Emailed codes work as soon as email does. Google is **off** until you create an
OAuth client and switch it on, as below. The same switch lets the iOS app sign in
with Apple ([sign-in-with-apple.md](sign-in-with-apple.md)); the web does not offer
Apple.

## How it fits together

- `/login` shows **Continue with Google** above the email field. Kratos makes the
  code and the API sends it, through ZeptoMail in production (Mailpit locally;
  [ADR 0035](../adr/0035-sign-in-codes-sent-by-the-api.md)).
- `/join` asks for the age confirmation and, while `inviteOnly` is on, checks the
  invite and sets the `hn_invite` cookie. `/signup` then asks
  for email and handle and emails a code, or, below that, offers Google. Google
  does not provide a handle, so after Google, `/signup` says the member is
  signed in with Google as their address and asks for the handle alone, with
  one "Finish creating my account" button; it does not show the signup form
  again. Kratos keeps the verified Google result with that signup (a HeyNaija
  patch, `infra/kratos/policy`), so the button finishes the account without a
  second trip to Google.
- Either way, Kratos calls the API's registration webhooks, which check and then
  spend the invite. While `inviteOnly` is on, signup without one is refused; while
  it is off, they skip the check, and a code that came along is still spent.
- When an email-only member first chooses Google, Kratos verifies the Google
  email and finds the existing account before starting registration. The member
  confirms an email code within the same login flow. Kratos then links the
  original Google credential and signs them in automatically: no second Google
  authorization, Settings visit or additional invite.
- Later Google sign-ins go directly to that same account. The current Google
  email must still match the HeyNaija email.
- **Settings → Connected accounts** also connects or disconnects Google. A new
  connection requires a Google-verified email matching the signed-in account.
  Different emails are refused before saving the connection. Matching ignores
  case, but does not treat dots, plus-addresses or aliases as the same email.
- A member must disconnect Google before changing their HeyNaija email address.
  Settings disables the email field while Google is connected, with an explanation;
  handle changes remain available. Disconnecting Google unlocks email editing.
- For email-only accounts, saving a new email sends a confirmation code to that
  address. The original email remains the login address until the code is accepted.
  The member can resend or cancel in Settings; incorrect, expired or abandoned
  challenges leave the original email active. A sign-in older than 15 minutes
  requires reauthentication first. Successful confirmation updates the same
  identity and marks the new address verified.
- New Google members need the age confirmation, and an invite while `inviteOnly`
  is on. If Google
  does not supply the required public handle, the signup form asks for it.

These rules are enforced by the version-pinned authentication image described
in [the Google account policy](../../infra/kratos/policy/README.md). An unmodified
upstream Kratos image does not enforce them. No database migration is required.

## Set up Google (once)

In the [Google Cloud console](https://console.cloud.google.com/), signed in with
the account that should own HeyNaija's Google setup:

1. Create a project, for example **HeyNaija**.
2. **Google Auth Platform → Branding:** app name **HeyNaija**, your support email,
   and under **Authorized domains** `heynaija.ng`. **Audience:** External.
   **Data access:** only `openid` and `.../auth/userinfo.email` (no sensitive
   scopes, so Google does not need to review the app).
3. **Audience → Publish app**, so it is "In production". Until then, only the test
   users listed there can sign in.
4. **Clients → Create client → Web application**, named after the environment
   (one client for staging, one for production, so either can be revoked alone).
   **Authorized redirect URIs:**

   | Environment | Redirect URI |
   | --- | --- |
   | Staging | `https://staging.heynaija.ng/kratos/self-service/methods/oidc/callback/google` |
   | Production | `https://heynaija.ng/kratos/self-service/methods/oidc/callback/google` |
   | Local | `http://127.0.0.1:3000/kratos/self-service/methods/oidc/callback/google` |

   Leave **Authorized JavaScript origins** empty. Google may refuse the local
   address; if it does, try Google on staging instead.
5. Copy the client ID and secret. The secret is shown once; keep it in the
   password manager.

## The apps

The apps sign in with Google through their platforms' own sign-in and send the ID
token to Kratos's native flow (ADR 0022). Google issues it only to an app it knows,
so each app has a client of its own in the same Google Cloud project, under
**Clients → Create client**:

- **Android:** one client per signing certificate, with package `ng.heynaija.app`
  and the certificate's SHA-1 (the mobile repository's `docs/plan.md`). Its tokens
  are for the web client above, so Kratos needs nothing more.
- **iOS:** one client, type iOS, bundle ID `ng.heynaija.app`. The app signs in as
  this client (Google's page in iOS's sign-in sheet, with PKCE), so its tokens are
  for it: Kratos lists its ID in the Google provider's
  `additional_id_token_audiences`. HeyNaija's is
  `567185521629-68a94t7k7jomu81msugkias5ltprp80p.apps.googleusercontent.com`, the
  default in both compose files; `GOOGLE_IOS_CLIENT_ID` in `.env` replaces it. The
  ID is not secret: the app carries it.

## Switch it on

**Staging or production:** as `heynaija`, in `/srv/heynaija/infra/deploy/.env`:

```text
GOOGLE_SIGN_IN=true
GOOGLE_CLIENT_ID=<client ID>.apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=<client secret>
```

Then deploy again: **Actions → Deploy staging → Re-run all jobs** on the latest
run, or on the server:

```bash
/srv/heynaija/infra/deploy/deploy.sh
```

**Locally:** the same three lines in the repository's `.env`, then:

```bash
pnpm infra:up --build
```

The build also picks up authentication policy changes after pulling new code.

To switch it off, set `GOOGLE_SIGN_IN=false` and deploy again. Members who joined
with Google can still sign in with a code sent to the same email.

## Existing accounts

Accounts created while HeyNaija used passwords cannot receive a sign-in code until
Kratos adds the email-code credential to them. Run this **once on each server**,
after the first deploy without passwords:

```bash
cd /srv/heynaija/infra/deploy && docker compose exec -e KRATOS_ADMIN_URL=http://kratos:4434 api node dist/cli/enable-code-login.js
```

It re-saves every account unchanged and prints how many it updated. Running it
again is harmless. Locally:

```bash
pnpm --filter @heynaija/api build && node apps/api/dist/cli/enable-code-login.js
```

Old password credentials stay in Kratos's database, but nothing can use them:
password sign-in is switched off.
