# ADR 0045 — Posts and profiles in the sitemap

**Date:** 10 December 2026 · **Status:** Proposed · **Roadmap:** `link-previews` ·
**Related:** [ADR 0044](0044-link-previews-like-x.md) (the first sitemap),
[ADR 0020](0020-under-18-accounts-and-adult-labels.md) (who sees what),
[ADR 0039](0039-several-api-processes.md) (work shared between API processes)

## Context

ADR 0044 gave the site a sitemap of its own pages, its communities and Keke's
sources. Posts and profiles were left out, because listing them needs the API.
Search engines found them only through links on other pages.

A sitemap holds at most 50,000 addresses. A larger site lists its sitemaps in a
sitemap index.

The sitemap is public. It must list nothing a signed-out visitor cannot open, and
it must not let anyone make the database work hard by asking for it often.

## Decision

1. **`/sitemap.xml` is a sitemap index.** It names `/sitemap/pages.xml` (the site's
   own pages, as before), then `/sitemap/posts-1.xml`, `/sitemap/posts-2.xml` and so
   on, then `/sitemap/profiles-1.xml` and so on. Each holds at most 50,000
   addresses. robots.txt still names `/sitemap.xml`, and only on heynaija.ng
   (`apps/web/lib/search.ts`). Staging serves the files, but no search engine is
   pointed to them, and robots.txt keeps search engines out there.
2. **Which posts.** A post at the top of its conversation that a signed-out visitor
   may open: `openToVisitors` in `apps/api/src/posts/posts.service.ts`, the rule the
   post page uses with no viewer.
   - It is live: not deleted, not taken down, not hidden by a Gist's host, not in a Gist.
   - Its author is active, so no suspended member's posts.
   - It is not marked sensitive. A sensitive community's posts all carry its mark,
     so nothing in a sensitive community is listed.
   - It is not a minor's.
   - Replies are left out. Search engines find them on their post's page.

   Its date is when it was posted, or last edited (ADR 0059).
3. **Which profiles.** A member a visitor finds in search (`MembersService.search`
   with no viewer): active and not a minor. They must also have at least one post a
   visitor sees, because the profile page marks any other profile `noindex`. Its date
   is when that newest post was posted. It is never `last_seen_at`, which would tell
   anyone when a member was last on HeyNaija.
4. **Pages by key, oldest first.** A new post or member lands on the last page, so
   older pages rarely change.
   - One pass in key order (time, then id) keeps the key of every 50,000th row.
     That says where each page ends.
   - Each page is read between the two keys around it. Never `OFFSET`.
   - Both are kept for an hour in Redis, shared by the API's processes (ADR 0039).
     `SITEMAP_KEPT_MS` changes the hour; CI's end-to-end run makes it 2 seconds.
   - Only those pages exist. Any other page answers 404. So however often anyone
     asks, the database works each page out at most once an hour.
5. **An index for it.** `posts_sitemap_idx` holds `(created_at, id)` of the top-level,
   live, unmarked posts only. With it, reading a page reads that page's rows in
   order and nothing else, however many posts and members there are.
6. **Two route handlers in the web app.** `app/sitemap.xml/route.ts` draws the index
   and `app/sitemap/[file]/route.ts` draws each sitemap. Next.js's `generateSitemaps`
   was tried first:
   - Next.js 16.4 serves its files at `/sitemap/<id>.xml` but draws no index.
   - It refuses a route at `/sitemap.xml` beside `app/sitemap.ts` ("Conflicting route
     and metadata at /sitemap.xml"), even when `generateSitemaps` moves that file.
   - It calls `generateSitemaps` while the site is built, when there is no API to
     ask, and Cache Components needs at least one id then.
7. **Phones.** `/sitemap.xml` and `/sitemap/*` are website-only in the app-links
   files, so a phone never gives them to the app.

## Measured

On a throwaway Postgres 17 with 2 CPUs, 1,000,000 posts (400,000 at the top of their
conversation) and 100,000 members:

- Where the pages of posts end: 1.5 s. Profiles: 0.8 s.
- A page of 50,000 posts: 0.23 s with the index. Without it, 0.39 s, and Postgres
  looked up every member's posts one by one (99,500 lookups), which grows with the
  number of members.
- A page of 50,000 profiles: 0.4 s.
- The index: 15 MB, built in 0.3 s.

So the sitemap costs about 5 seconds of database time an hour at that size,
whatever crawlers do.

A first version also checked each post's community for the sensitive mark.
Postgres then expected almost no rows and chose to scan every member for every
post: 85 s for one page. The post's own mark already covers it, as on the post
page, so the check was dropped.

## Alternatives

- **`OFFSET` pages.** Page 20 would read the 950,000 rows before it.
- **A page per calendar month.** A busy month can pass 50,000.
- **Pages by ranges of ids.** Post ids are random, so every new post would change
  every page.
- **Listing replies too.** Search engines find them on their post's page, and
  each one would be another row to read.
- **Keeping the lists in the web app.** Each web process would work them out
  itself. The API already shares such work through Redis.

## Consequences

- Every new top-level post adds an index entry. Deleting, hiding or marking one
  now changes an indexed column, so that update is no longer a HOT update. These
  are rare.
- Redis holds about 4 MB for each full page of posts read in the hour.
- A new post reaches the sitemap within the hour. A post hidden since stays listed
  for up to the hour, but its page already says `noindex` and shows nothing of it.
- When the API cannot answer, `/sitemap.xml` and the sitemaps of posts and profiles
  answer 500, and search engines try again later. `/sitemap/pages.xml`
  still answers, without the communities or Keke's sources.
- `/api/v1/sitemap` and its pages are public, like the rest of the API. They list
  only what `/p/<id>` and `/u/<handle>` already show anyone.
