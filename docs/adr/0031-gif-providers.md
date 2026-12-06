# ADR 0031 — GIFs name their provider, so the provider can change

**Date:** 27 November 2026 · **Status:** Proposed. Built: GIPHY (#194) and KLIPY
(#198), merged 29 November 2026, and the keys the apps read from the API (#209,
1 December 2026). Behind the `giphyGifs`, `gifSearchGiphy` and `gifSearchKlipy` flags,
off by default in production · **Roadmap:** `gif-search` ·
**Related:** [ADR 0016](0016-account-deletion.md) (erase and retention of the GIF fields),
[ADR 0008](0008-link-previews.md) (why link previews are fetched by our server and GIFs are not),
[deployment/gifs.md](../deployment/gifs.md), [safety/gifs.md](../safety/gifs.md)

## Context

The GIF search was built for GIPHY alone: a `posts.giphy_id` column, a `giphy` field in
the API, GIPHY's media address in every renderer. GIPHY's production key needs a price
agreed with them, so we may move. The likely next provider (KLIPY) has a free key, a REST
API called from the browser, CDN-direct media, and terms of its own: its placeholder and
attribution must show, its content may not be cached or stored, results may not be
reordered or filtered, providers may not be mixed in one result list, and access can be
withdrawn. Tenor's public API has shut down, so it is not an option. None of this had
shipped (migration 0057 was only on the branch), so the shape could still change freely.

## Decision

**A post's GIF is a provider's name and that provider's id: `gif: { provider, id }`.**
The media is never stored; readers' browsers load it from the provider, as before.
A new post sends `gif: { provider, id, description }` and posts read back as
`gif: { provider, id, alt } | null`. Any other key in a new post's `gif`, `alt` included,
is a 400 naming it, so a client that sends the read shape is told rather than losing the
description.

- **Database.** `posts.gif_provider`, `posts.gif_id` and `posts.gif_alt` (the author's
  description), under one check, `posts_gif_check`: provider and id both set or both null,
  a description only with a GIF, and every name and id inside one narrow shape
  (`GIF_PROVIDER_PATTERN`, `GIF_ID_PATTERN` in `packages/db/src/schema.ts`). The provider
  is plain text checked by the API, not a list in the database: adding a provider then
  needs no migration, and a provider dropped later leaves its rows valid.
- **API.** `apps/api/src/gifs/registry.ts` lists the providers a new post may name, each
  with its id rule (no wider than the database's) and its feature flag: a new post may
  name a provider only while its flag (`gifSearchGiphy`, `gifSearchKlipy`) is on for the
  member, and the `giphyGifs` flag still gates GIFs as a whole. A provider switched off for
  new posts keeps its GIFs: posts come back with their tag whatever the flags say. The API
  never calls a provider.
- **Web.** `apps/web/lib/gif/` has one file per provider (`giphy.ts`) implementing
  `GifProvider` (`types.ts`): its label, id rule, search placeholder, attribution and
  credit, its media addresses built from a well-formed id only, and its search, loaded
  when the picker opens. `GifPicker` is the one search box for every provider, keeping
  the placement, press, retry and boundary rules in one place. The same flags pick the
  composer's searches; with more than one on, it has a tab for each. Every renderer (posts, replies, quote
  pages, the report queue) draws by the post's own tag; a tag the app does not know shows
  "GIF unavailable" and fetches nothing.

Adding a provider is one adapter file in `apps/web/lib/gif/`, one line in its
`providers.ts` and its key's setting in `settings.ts`, and one entry in the API registry; the
id rule must be the same in both (`apps/web/tests/gif-providers.test.mjs` checks).

## KLIPY (added 29 November 2026)

KLIPY's integration requirements (docs.klipy.com) say its media URLs must be used as its
API returns them: never rebuilt, changed or stored. So, unlike GIPHY, a KLIPY GIF's address
cannot be built from its id. A provider now gives its media one of two ways:

- `media(id)`: the address built from the id (GIPHY).
- `lookup(apiKey)`: a function that asks the provider for the media of some ids. Readers'
  browsers call it (`lib/gif/lookup.ts` batches every GIF a page draws into one request and
  keeps the answers while the page is open), so requests still come from the end user's
  device, as KLIPY requires. An id missing from the answer is a GIF the provider no longer
  serves, and shows "GIF unavailable".

The stored id is KLIPY's slug, which its Items API takes. A slug from a search ends in a tag
for that search (`--k5qYOIzM7`); the post keeps it, and KLIPY's Items API takes it but answers
with the slug untagged, so answers are matched on the untagged slug. Its id rule is as wide as
the database's (`GIF_ID_PATTERN`), because KLIPY also asks that search results are not filtered
or reordered: a result whose slug could not be stored is shown disabled, not dropped. Slugs
are made from titles and have no published limit; 9 of 500 search results were over the 64
characters ids had, the longest 85, so migration 0058 raises the limit to 200. The picker no
longer drops any provider's results for that reason. The composer's preview of a picked KLIPY
GIF uses the media from the search result.

Showing KLIPY GIFs needs KLIPY's key on the web server whatever the composer searches.
With a testing key's 100 requests an hour, every reader's page now spends requests too;
production access removes the limit.

**Keys are read when the app runs, not built in** (29 November 2026). #194 made the provider
and its key `NEXT_PUBLIC_*` values, fixed into the bundle at build time from GitHub
repository variables. That put settings in GitHub that every other server setting keeps in
the server's `.env`, gave staging and production one shared key (they run the same image),
and needed a new image to change a key. Now the web container gets `GIPHY_API_KEY` and
`KLIPY_API_KEY` from the server's `.env`, and the main layout reads them on each request
(behind its own Suspense boundary, after `connection()`, so the shell stays prerendered) and
hands them to the browser (`lib/gif/settings.ts`, `app/ui/gif-settings.tsx`). The keys are
public by nature, so handing them to the browser this way gives away nothing the bundle did
not.

**Flags pick the searches** (29 November 2026). Which provider the post box searches was a
server setting (`GIF_SEARCH_PROVIDER`), and which providers new posts may name another
(`GIF_PROVIDERS`). Both gave way to a flag per provider, `gifSearchGiphy` and
`gifSearchKlipy`: an admin switches either at runtime, per environment, for everyone or an
allow-list, and the apps read the same flags from `me.features`. Each flag offers its
provider's search and lets new posts name it. With both on, the search has a tab for each,
which KLIPY's rules allow (its results in a tab of their own, never mixed with another
provider's). Flags are on or off, so there is one per provider rather than one naming a
provider.

**The apps get the keys from the API** (1 December 2026). The mobile apps do what browsers do,
from the member's phone, but have no page to be handed the keys with. Building the keys in
would keep them in two places (GitHub's secrets for Android, a file on whichever Mac archives
the iOS app, which GitHub cannot reach), give staging and production builds the same keys, and
need a release in both stores to change one. So the API reads the same two settings from the
server's `.env` and answers them at `GET /v1/gifs/settings`, to anyone, like the pages do.

## Not done

- **KLIPY's written answers** to the questions raised on #173 (whether storing only a slug
  fits its no-caching clause, removed GIFs, origin-restricted keys, a data-processing
  agreement, pricing or deprecation) are still outstanding. The design above follows its
  published requirements: only the slug is stored, media is looked up each time, and a
  removed GIF stops showing.
- **Ads, KLIPY's share trigger and its Report API are not used.** Ads need a Partner Panel
  switch and ad parameters this app never sends; the other two are optional.
- **The flag keeps its name** (`giphyGifs`): flag overrides are stored by name, and
  renaming it would silently drop any override set on staging or production.
- **Sizes are not stored.** GIFs are drawn in a fixed 4:3 box, as before.

## Security

The id is the only member-supplied part of a media address or lookup. It is checked three
times: the API (per-provider rule), the database (narrow shape), and the web (per-provider
rule before building any address or asking the provider). A KLIPY media address comes from
KLIPY's answer and is used only when it is `https` on a `klipy.com` host. A provider name is looked up as an own property, so
`constructor` or `__proto__` find nothing. An unknown provider is never resolved to a
default; it shows as unavailable.
