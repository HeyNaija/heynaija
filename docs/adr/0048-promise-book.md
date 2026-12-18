# ADR 0048 — The Promise Book: leader pages from a data file, entries posted by @promisebook

**Date:** 17 December 2026 · **Status:** Proposed · **Roadmap:** `promise-book` ·
**Related:** [ADR 0024](0024-stories.md), [ADR 0030](0030-keke.md),
[ADR 0043](0043-visitors-pages-kept-30-seconds.md)

## Context

The election report ("Promise Book for past presidents", outside the repository)
proposes a record of what Nigeria's leaders promised, in their own words, with
sources, before the 2027 elections. HeyNaija quotes and cites; it never rates a
promise. The owner took the plan's recommendations on 17 December 2026
(`promise-book-plan.md`, outside the repository):

- The sitting President's page is held until INEC declares the presidential result.
- Entries are posted by a new shared account, @promisebook, from a section of `/mod`.
- The first pages are drafted from the research notes and checked by two people.

Stories with **Follow story** (ADR 0024) already carry what an entry needs: a first
post, dated updates, and followers told of each update in the app, by push and by
email. Two things were missing: an index of entries per leader (a post holds 1,000
characters, and a community has one pinned post), and a way for several people to
add updates to the same story, which only its author can do.

## Decision

- **Pages from a data file.** `apps/web/content/promise-book.json` holds every
  leader page and the military handover table, in one template (the report's
  "What a leader page contains"). `validatePromiseBook()` (`apps/web/lib/promise-book.ts`)
  checks it when it loads, so a missing field, a bad link, a first post over 1,000
  characters, a verdict word outside quotation marks ("kept", "broken" and the like)
  or a page for the sitting President stops the build and the web tests. Every
  change to a page is a pull request, whose review can be the second (neutrality)
  check.
- **Checked or not shown.** Each page has `checked`: the date two people last
  checked every link and quote, or null. Production shows only checked pages.
  Development and staging also show drafts, marked "Draft, not checked", so the
  checkers can read them. The web does not know its environment, so the API says
  which (`drafts` in `GET /v1/promise-book`).
- **One shared account.** @promisebook is made when the API starts, as Keke's is
  (`ensurePromiseBook`), with the official badge. Nobody signs in to it. Site
  moderators post as it from the Promise Book section of `/mod`: **New entry** (up
  to 1,000 characters, with a preview, optionally started from a checked draft in
  the data file), **Add update** (to one of its entries) and **Close replies** /
  **Open replies**. So an entry can always be updated, whoever posted it. Each
  action is in the moderation log under the moderator's name (`promise_book_*`;
  the action column is a text enum, so no migration).
- **The badge says who writes it.** The same `automated` badge kind, worded for
  this account as "Official: written by HeyNaija's moderators." on the web and in
  the apps, and "Official account" on its profile. Until the apps are updated they
  show the "Automated" wording.
- **Replies closed all at once.** Every entry and every update is a conversation
  of its own, so **Close replies** sets every live Promise Book post's reply
  audience to `mentioned`. Its posts mention nobody, so nobody can reply. A new
  entry or update made while every post is closed starts closed. **Open replies**
  sets them back to everyone. Replies already posted stay.
- **Linking an entry to its story.** The data file holds each entry's post ID once
  it is posted. The page shows "Not posted yet" until then, and the story's latest
  update date after. `GET /v1/promise-book` gives every entry story's dates in one
  request, the same for every visitor, so the pages can be kept by the proxy for
  30 seconds (ADR 0043).
- **Keke reads the method page only.** `/about/promises` joins Keke's pages behind
  the flag (`FLAGGED_PAGES`), as a page about HeyNaija, not a guide. The leader
  pages are never read: a summary of a leader's record could read as a verdict.
- **One flag, `promiseBook`.** Read for everyone by the pages and Keke, per member
  by `/mod`. A list of moderators lets them post the first entries while the pages
  stay hidden.
- **Hidden pages are a real 404.** The pages stream, so a page that finds it may
  not show has already sent a 200 with its shell. So `proxy.ts` asks the API first,
  as it does for Gists, and sends any Promise Book address that may not show (the
  flag off, a page not checked in production, the sitting President, any other
  address) to the not-found page with a 404. The pages check again themselves.

## Consequences

- An entry posted from `/mod` links from its page only after a pull request adds
  its post ID to the data file.
- Production post IDs are not on staging, so staging shows "Not posted yet" for
  entries posted in production.
- The freeze dates (13 January until INEC declares; 3 to 7 February 2027) are a
  rule for moderators, shown on `/mod` and the method page. The code does not
  refuse an entry or an update on those dates.
- Moderators could post something other than a promise as @promisebook. The log
  names who did, and the post can be removed like any other.
- A post is public once it is made, even while the pages are hidden. Its badge's
  **About this account** leads to the method page, which is not found until the flag
  is on for everyone. So the first entries are posted shortly before the pages open.

## Not in this version

Governors' pages, a Promise Book Trivia round or "Promise check" Gist, a form for
replies on the method page (it gives an email address), and rule 7 with the "False
election information" report reason (another pull request).
