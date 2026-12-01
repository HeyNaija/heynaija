# GIFs from a provider (GIPHY or KLIPY)

Members can search a GIF provider from the post box and attach one GIF. Their browsers
talk to the provider directly (GIPHY and KLIPY both ask that calls and media are not
proxied), with a client key. The API never contacts a provider and stores only the
provider's name and the GIF's id there (`posts.gif_provider`, `posts.gif_id`). Why it is
built this way, and how a provider is added: [ADR 0031](../adr/0031-gif-providers.md).

The two providers differ in one way that matters here:

- **GIPHY** documents its media address, so a posted GIF is drawn from an address built
  from its id. Readers' browsers contact GIPHY only to load the GIF.
- **KLIPY** asks that its media addresses are used exactly as its API gives them, never
  rebuilt. So each reader's browser asks KLIPY's API for a posted GIF by its slug, then
  loads the GIF from the address KLIPY gives. Showing KLIPY GIFs therefore needs KLIPY's
  key on the web server, even when the post box searches GIPHY.

The Android and iOS apps (HeyNaija/heynaija-mobile) do the same from the member's phone, and
"browser" below means the apps too, unless it says otherwise. They get their keys from the
API instead of the page ([The apps' keys](#the-apps-keys)).

## Which searches: the flags

Which provider's search the post box offers is up to feature flags, changed at runtime from
the admin flags page, per environment, with no restart (docs/feature-flags.md):

| Flag | What it does |
|---|---|
| `giphyGifs` | The master switch: GIFs from any provider in new posts. |
| `gifSearchGiphy` | GIPHY's search, and new posts naming GIPHY. |
| `gifSearchKlipy` | KLIPY's search, and new posts naming KLIPY. |

With both search flags on, the search has a tab for each (GIPHY's first); KLIPY's results are
never mixed with GIPHY's. An allow-list on a search flag offers that provider to some members
only, to try it first. The API refuses a new post's GIF from a provider whose flag is off for
that member (`feature_unavailable`). GIFs already posted are drawn by the provider named on
each post, whatever the flags say (a KLIPY GIF as long as the web server has KLIPY's key). A
post naming a provider the web app does not know shows "GIF unavailable" and asks nothing of
anyone.

## The settings

Two keys, ordinary settings in each server's `.env`, read when the app runs. Nothing about
GIFs is stored in GitHub or fixed into an image, so staging and production keep their own keys
(KLIPY's testing key on staging, its production key on production), and a change needs only a
restart.

| Setting | Where | Empty or unset | What it does |
|---|---|---|---|
| `GIPHY_API_KEY` | web, API | no GIPHY search, whatever its flag says | GIPHY's **client** key. Not needed to show GIPHY GIFs. |
| `KLIPY_API_KEY` | web, API | no KLIPY search, and KLIPY GIFs show "GIF unavailable" | KLIPY's key. Used for the search and, in every reader's browser, to look up posted KLIPY GIFs. |

## Switching to KLIPY

1. In each server's `.env` (next to `infra/deploy/compose.yml`), add `KLIPY_API_KEY`. Then
   deploy the release the server already runs, which restarts the web and the API with it
   (the next deploy does it too):

   ```bash
   cd /srv/heynaija/infra/deploy && ./deploy.sh "$(git rev-parse HEAD)"
   ```

   It uses the images already on the server and restarts only what the change touches.
   Don't run `docker compose up` there yourself: only `deploy.sh` names the release's
   images, so compose looks for a `latest` image that doesn't exist and starts building
   one on the server.
2. On the admin flags page, turn `gifSearchKlipy` on (for everyone, or for an allow-list
   first).
3. To offer KLIPY alone, turn `gifSearchGiphy` off. GIPHY GIFs already posted keep showing.

## The keys

The keys are public by nature: members' browsers send them to the provider (KLIPY's sits in
the request's path). So they are not secrets, but they are still kept out of the repository
and its settings, like every other server setting. The path:

1. The server's `.env` (next to `infra/deploy/compose.yml`).
2. `infra/deploy/compose.yml` passes `GIPHY_API_KEY` and `KLIPY_API_KEY` to the web
   container, and to the API's for the apps.
3. On each request the main layout (`apps/web/app/(main)/layout.tsx`) reads them with
   `gifSettingsFrom` (`apps/web/lib/gif/settings.ts`) and hands them to the browser.
4. In the browser, `useGifSettings` (`apps/web/app/ui/gif-settings.tsx`) gives them to the
   post box, which offers each provider whose search flag is on for the member and whose
   key is there, and to posted GIFs. They arrive a moment after the page is drawn: until then
   the GIF button adds a GIF file and KLIPY GIFs wait.

For `pnpm dev:web`, put them in `apps/web/.env.local`; for `pnpm dev:api`, in `.env`. CI's e2e
job sets stand-ins for both keys (`.github/workflows/ci.yml`).

**With no key for any provider whose flag is on, there is no GIF search** (no request to a
provider), and the "Add a GIF" button keeps adding a GIF file. A wrong key shows "Could not
load GIFs from GIPHY" (or KLIPY) in the picker, and for KLIPY, "Could not load this GIF from
KLIPY" on posted GIFs.

### The apps' keys

The apps ask `GET /v1/gifs/settings`, which answers `{ "keys": { "giphy": …, "klipy": … } }`
with each key this server has, and an empty `keys` when it has none. It needs no sign-in,
since posts show to readers who have not signed in, and gives nothing the web's pages do not
already give every reader. Nothing about GIFs is built into the apps, so both stores' versions
use the server's current keys, and a key is changed in `.env` with a restart, not a new
release. An app asks again each time it is opened.

## GIPHY: limits and launch

A GIPHY beta key allows 100 requests an hour and 1,000 a day for the whole site, shared by
every member (every time the picker opens it fetches the trending GIFs, one request, then
each search and each "More GIFs" is one more; searching waits for Enter to save them. The
picker sends the SDK's per-session pingback id with each of them). A production key needs a
price agreed with GIPHY.

## KLIPY: limits, rules and launch

A KLIPY key starts in testing mode: 100 requests an hour for the whole site. Production
access, requested in KLIPY's Partner Panel (partner.klipy.com), lifts the limit. With
KLIPY, readers spend requests too: each page that shows KLIPY GIFs asks for all of them in
one request (24 slugs at most per request), and keeps the answers while the page is open.
A testing key runs out quickly on a busy feed, so test with few readers.

KLIPY's integration requirements (docs.klipy.com, "Integration Requirements" and
"Attribution"), and how this follows them:

- **Media URLs used as given, loaded directly, never stored.** The post keeps only the slug;
  each reader's browser asks KLIPY for the addresses and uses them unchanged. Only `https`
  addresses on `klipy.com` hosts are used, so members' browsers contact no one else.
- **Requests from the end user's device.** The search and the lookups run in the browser;
  our servers never call KLIPY.
- **Results shown as given.** Search and trending results keep KLIPY's order and number.
  A result whose slug the database cannot hold would be shown disabled, not removed. KLIPY
  gives no limit for its slugs, which are made from the GIF's title and, from a search, end
  in an 11-character tag for that search (`--k5qYOIzM7`). The longest of 500 search results
  was 85 characters; ids may be up to 200 (migration 0058; 64 before, which refused 9 of the
  500). Content filtering is KLIPY's (`content_filter=high`, its
  strictest, plus anything set in the Partner Panel), not ours.
- **No mixing.** The composer searches one provider at a time.
- **Attribution.** The search box reads "Search KLIPY" (required); "Powered by KLIPY" is
  under the results and the picked GIF, and "GIF via KLIPY" under a posted one (optional).
- **No member ids and no ads.** KLIPY's `customer_id` is optional (it personalises) and is
  never sent. Ads come only when switched on for the key in the Partner Panel and asked for
  with ad parameters; keep them off, as the picker shows only GIFs.
- **Share and report calls** (`/gifs/share/{slug}`, the Report API) are optional and not used.

## Before production

The `giphyGifs` flag stays off in production, where it is off by default
([feature-flags.md](../feature-flags.md)), until a provider is settled and its production
key is on the server. The privacy page (`/privacy`, "Who helps us run it", since 29 November
2026) names GIPHY and KLIPY as sites members' browsers contact directly (their IP address,
what they search for and which GIFs they see), and under Cookies GIPHY's per-session
pingback id (`giphyPingbackId`). A new provider is added there before it goes live.

Safety and privacy notes are in [../safety/gifs.md](../safety/gifs.md).
