# ADR 0043 — Visitors' pages kept for 30 seconds, in the proxy container

**Date:** 9 December 2026 · **Status:** Proposed · **Roadmap:** `deployment` ·
**Related:** [ADR 0041](0041-deploys-with-no-gap.md) (the proxy and the stand-in copy),
[ADR 0042](0042-infrastructure-page.md) (the proxy's counts),
[deployment/staging.md](../deployment/staging.md#visitors-pages-kept-for-30-seconds),
scaling plan (decision 4, stage 2, PR 7)

## Context

When a post goes round WhatsApp and X, most of the people who open it are not
signed in. Each of their visits is a full render by the web app. In the load test
on production-sized servers (4 December 2026), signed-out visits held at 50 a
second. At 100 a second nothing failed, but p95 was 3.2 s. At 250 a second
requests failed. Rendering was the limit: the web app used up to 5 of the 8 cores.

Nobody keeps these pages today:

- Next.js answers every page with `Cache-Control: private, no-cache, no-store`,
  because the pages read cookies. So Cloudflare keeps nothing.
- Cloudflare's Free plan cannot hold a page for less than 2 hours with a cache
  rule. That is too long for a social network.
- The server's nginx is shared with other sites on staging, and deploys cannot
  change it (ADR 0041).

Most pages a visitor sees are the same for every visitor. The question is which
requests and pages that holds for, and how to be sure.

### Who is signed in

- The web app knows a member only by the `hn_session` cookie (Kratos's session).
  With no such cookie, it draws the page for a visitor.
- The proxy is stricter than the web app. It treats a request as a visitor's only
  when it has no cookie at all, apart from Cloudflare's own (`__cf_bm`,
  `__cfruid`, `_cfuvid`, `cf_clearance`, `__cflb`), and no `Authorization`
  header. Someone half way through signing in has Kratos's CSRF cookie, so they
  pass as before.

### What a visitor's page carries

Checked page by page before choosing which pages to keep:

- **Nothing per request.** The web app sets no CSP nonce (its only CSP is on
  `/sw.js`). Kratos's CSRF tokens appear only on the sign-in, join and settings
  pages, which are never kept. A visitor's page has no member's data, because it
  is drawn with no session.
- **Two things change the page, and both go in the key:** the browser's
  `Save-Data` hint, and whether the request comes from a link-preview fetcher or a
  search robot. Next.js puts the title and preview in `<head>` for those, and
  streams them after it for everyone else.
- **Times** ("5 min ago") are drawn again in the browser, so a page up to 30
  seconds old shows the right time.
- **Media links** are the same for every visitor.

## Decision

1. **The pages are kept in the proxy container** (ADR 0041), with nginx's own
   cache. They are not kept in Cloudflare or in the server's nginx.
2. **Only a visitor's request may get a kept page.** That is a GET or HEAD with
   no cookie (Cloudflare's aside) and no `Authorization` header, outside
   `/kratos`, `/api`, `/_next` and `/media`. Every other request passes to the web
   app as before. Members always send the session cookie, so a member never gets a
   kept page.
3. **Only a page the web app marks is kept.** The web app adds
   `X-HeyNaija-Cacheable: signed-out` for a fixed list of public pages
   (`KEPT_PAGES` in `apps/web/lib/page-cache.ts`), and only when the request has no
   `hn_session` cookie. The proxy also needs a 200 with no `Set-Cookie`. It removes
   the mark before the answer leaves.
   - Never on the list: sign-in, join, settings, members-only pages, search, games
     and Gists. A new page is not kept until someone adds it.
   - A unit test checks that every entry on the list is a real page, and that none
     is on the never list.
4. **A page is kept for 30 seconds.** The proxy ignores the page's `Cache-Control`
   for this. The answer it gives out keeps that header unchanged, so browsers and
   Cloudflare still keep nothing.
5. **The key** holds:
   - the set of pages (decision 7);
   - the copy that drew the page (main or stand-in);
   - the host, and the path with its whole query, so Next.js's own page loads
     (`?_rsc=`) and every other query are kept apart;
   - `Save-Data`, and whether the request came from a link-preview fetcher.

   nginx also honours the page's `Vary` header. Next.js sends `rsc`,
   `next-router-state-tree`, `next-router-prefetch`,
   `next-router-segment-prefetch` and `Accept-Encoding`, and nginx keeps one page
   for each set of their values.
   - The fetcher list is Next.js's `htmlLimitedBots`, set in `next.config.ts` from
     the same list the proxy uses. A unit test checks that both match Next.js's own.
6. **One request draws an out-of-date page again.** The others get the old page
   until the new one has come (`proxy_cache_use_stale updating`). A page that is
   not kept at all is drawn for each request, as before. That happens on the first
   request after a deploy, too.
7. **A deploy starts a new set before each switch.** `deploy.sh` asks the proxy for
   a new set just before it switches between the main copy and the stand-in
   (`POST /pages/new-set` on the proxy's port 8080, which only the container itself
   reaches). The key also holds the copy that drew the page. So from each switch
   on, the proxy gives out only pages drawn by the copy now serving, which runs the
   new release. If the proxy does not start a new set within 10 seconds, the deploy
   stops before the switch, and the copy that served goes on serving.
8. **A page that failed while it was drawn is forgotten.** Next.js streams pages:
   a part that fails after the first byte still comes as a 200, with the error in
   the page. The web app's `onRequestError` (`apps/web/instrumentation.ts`) tells the
   proxy to forget that path, for visitors' pages only
   (`POST /pages/forget` on port 8081, set in `compose.yml` as
   `PAGE_CACHE_FORGET_URL`). The next visitor gets a page drawn again.
9. **A brake.** While the file `/run/heynaija-proxy/no-kept-pages` exists (in the
   proxy's volume), the proxy keeps nothing and gives out nothing, from the next
   request on. It survives a restart. No deploy touches it.
10. **Streaming stays.** The proxy passes each part of a page on as the web app
    writes it. Kept pages are written to disk as they come, at most 512 MB in the
    container's own files.

### The app links rule

A kept page never sends a visitor away. Its **Sign in** links are a fixed
`/login`. Members-only pages are never kept, so their sign-in redirect, with the
path to come back to, is unchanged. A redirect is never kept: only a 200 is.

### How long a page can be out of date

- Normally, 30 seconds plus the time one page takes to draw.
- While the web app fails (an error, or no answer), the request that asks it again
  gets the error. A request that comes meanwhile gets the last good page, however
  old.
- After a deploy's switch, no page drawn by the copy before it is given out
  (decision 7).

## Measured

On this Mac, 9 December 2026.

**`infra/deploy/page-cache.test.sh`** (CI runs it). The real proxy file, in front of
a stand-in for the web app that answers as Next.js does: it sends the same `Vary`
and `Cache-Control`, marks pages as `next.config.ts` does, and says in each page
who it was drawn for and how many pages it has drawn. It checks:

- A visitor's page is drawn once and given to the next visitors.
- A member never gets a kept page, also when Cloudflare's cookies come with the
  session's. A request with an `Authorization` header passes as before. A visitor
  with only Cloudflare's cookies gets kept pages.
- A visitor never gets a member's page, before or after a member asked.
- Next.js's own page loads: `?_rsc=` and the `RSC` header get their own page, and
  each of the four `Vary` headers gets its own copy.
- `Save-Data`, link-preview fetchers and the query each get their own copy.
- Never kept: unmarked pages, an answer that sets a cookie, 404, 500, redirects,
  `/kratos`, `/api`, `/_next`, POST.
- A streamed page still arrives part by part, for visitors and members.
- A page that failed while it was drawn goes to nobody else.
- The copy that serves, a new set and the brake each work as decided.
- After 30 seconds, of 20 requests at once, one draws the page again and 19 get
  the kept page meanwhile.

**The real web app** (production build, `next start`), behind the real proxy, with
the local API:

- A visitor's page: `MISS`, then `HIT`, the same page.
- A member who had signed in never got a kept page. The visitors after them got
  kept pages with nothing of the member's in them.
- In a browser, a visitor's page, its prefetches and its client-side page loads
  came from the proxy. A member's never did.
- WhatsApp's fetcher got the title in `<head>`, Facebook's got the same copy, and a
  browser got its own page.
- With the API failing part of a page, the failed page was forgotten: the next
  visitor got a page drawn again.
- A page drawn by the proxy took 6–15 ms to its first byte, against about 2 ms
  straight from the web app. A kept page took about 3 ms.

**Load** (`loadtest/k6/visitors.js`, 10 s climbs and 20 s holds, one web process,
everything on this Mac, details in
[loadtest.md](../loadtest.md#the-likely-first-bottlenecks), item 6):

| The proxy | Held: no failures, p95 under 300 ms | Above that |
| --- | --- | --- |
| As on `staging`, keeping nothing | 40 visits a second, p95 39 ms | 80: no failures, but p95 735 ms. 160: 47% failed |
| Keeping visitors' pages | 640 a second, p95 240 ms (the highest step run) | not reached |

At 160 a second, 94% of visits got a kept page. The local data has only 56 posts,
so visits share pages more than on the rented servers' data. Not measured there
yet.

**Deploys** (`infra/deploy/deploy-no-gap.test.sh`, the real `deploy.sh` and proxy
with stand-ins for the web app and the API): ten deploys in a row under requests.
87,816 requests, none failed. Of 17,627 visitors' pages, 17,471 came from the
proxy. Of 25,187 members' pages, none did. No page was drawn for someone else,
and no page came from an older copy after a newer one had answered. The same test
with the new set taken out of a copy of `deploy.sh` failed at the first deploy:
visitors still got the old release's home page from the proxy.

## Alternatives

- **Cloudflare's cache:** 2 hours at the least on the Free plan.
- **The server's nginx:** shared with other sites on staging, and deploys never
  change it.
- **Next.js's own caching** (`'use cache'`): every page would have to keep the
  parts that read the session apart from the rest. Each of the 4 web processes
  would keep its own copy, and a deploy would drop them all.
- **`Cache-Control: s-maxage` from the web app**, instead of a mark of our own:
  Next.js sets `Cache-Control` itself for these pages. And a cache that reads it
  (Cloudflare, if a rule ever says to respect the origin) would keep the page too.
  The mark means nothing to anyone but the proxy.
- **`proxy_cache_lock`**, so that the first visitors to a page wait for one
  drawing: a slow page would hold them all up. Without it, the first requests
  for a page each draw it, as today.

## Consequences

- **Signed-out visits a second go up** (Measured). Members' pages cost what they
  did.
- **Visitors may see a page up to 30 seconds old:** a new post, a like count or
  an edit reaches visitors up to 30 seconds later than members.
- **A deleted or hidden post** stays on visitors' kept copies of its page for up
  to 30 seconds. Members see the change at once. The brake (decision 9) or a new
  set stops that at once, for every page.
- **A new public page is not kept** until it is added to `KEPT_PAGES`.
- **The status page counts kept pages too.** They are requests to the web app's
  port, answered in about a millisecond, so the web app's times there look
  faster.
- **The first deploy with this change** reloads the proxy (no restart) and fails
  no request. Rolling back to a release from before it reloads the old file, and
  nothing is kept from then on.
- **A new proxy container** starts with no pages kept. A restart keeps them, but
  starts a new set.
