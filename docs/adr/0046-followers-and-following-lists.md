# ADR 0046 — Followers and following lists on profiles

**Date:** 11 December 2026 · **Status:** Proposed · **Roadmap:** `follow-lists` ·
**Related:** [ADR 0020](0020-under-18-accounts-and-adult-labels.md) (minors' profiles and discovery),
[ADR 0040](0040-plan-queries-once.md) (how the API's queries are planned)

## Context

Profiles have shown three counts since the start: posts, followers and following.
Nothing showed who the people were. The owner asked for the lists, the way X
shows them (11 December 2026).

On X, the Following and Followers counts sit under the bio, and tapping one opens
the list. The list has tabs: Followers you know, Verified Followers, Followers and
Following. Each row shows the picture, name, @handle, bio, "Follows you" and a
Follow button. The newest follow comes first, and more load as you scroll. A
signed-out visitor sees the counts, and tapping one asks them to log in. A
protected account's lists show only to the followers it approved.

ADR 0020 said a profile had no lists of followers or followings for anyone. It
was written when no profile had them, and it is amended with this decision.

## Decision

The owner took every recommendation in the plan (`followers-plan.md`, beside
the repositories, 11 December 2026).

1. **Three lists.** Followers, Following, and Followers you know: the member's
   followers whom the viewer follows too. Followers you know is offered only on
   someone else's profile. There is no Verified Followers: identity verification
   is switched off, and no badge here is a tick anyone earns.
2. **For members only, like X.** The API's routes need a session. A signed-out
   visitor sees the counts, and tapping one asks them to sign in, then opens the
   list. The list pages are never indexed and never in the sitemap.
3. **Rows.** Picture, name, badges, @handle, the bio, "Follows you" when they
   follow the viewer, and a Follow or Following button that works in place. The
   viewer's own row has no button.
4. **Order.** Followers and Following: the newest follow first. Followers you know:
   the people the viewer followed most recently first. 30 a page; the web and the
   apps load the next page as the reader nears the end.
5. **Who is left out of every list.** Suspended, deactivated and deleted accounts;
   anyone blocked either way with the viewer; and a minor, for anyone the minor
   does not follow (ADR 0020, "Discovery": the same rule as search and Discover).
   Muted members stay listed, because muting is about posts.
6. **Counts stay as they are.** They count every active member, so a list can be a
   little shorter than its count, because of minors and blocks. X's lists differ
   from their counts the same way. Counting per viewer would cost more on every
   profile.
7. **A minor's own lists show only to them.** Everyone else sees the counts, and
   opening a list says that only the member can see it. A minor is also missing
   from other people's lists for strangers (5). Because adults' lists always open,
   a hidden list can tell a careful stranger that the account may be a minor's.
   A setting that lets anyone hide their lists would take that away; it is not
   built.
8. **Behind a block.** Someone who blocked the viewer does not exist for them, so
   their lists are not found either. Someone the viewer blocked keeps their lists
   hidden from the viewer until they unblock, as their posts are.

## How it works

- **Routes.** `GET /v1/members/:handle/followers`, `/following` and
  `/followers/known`, each with `limit` (up to 100, default 30) and `cursor`.
  They answer `{ members, cursor }`. A row is `{ handle, displayName, avatar,
  founder, bio, identityBadge, automatedBadge, followsYou, viewerFollows, isSelf }`.
  401 signed out. 404 when the profile is not found for the viewer. 403
  `blocked` behind the viewer's own block, and 403 `lists_hidden` for a minor's
  lists (7). `MembersService.followList` in `apps/api/src/members/members.service.ts`.
- **A rate limit**, `followList`: 120 pages a minute and 1,500 an hour per member.
  Enough to scroll far through several lists; not enough to copy who follows whom
  across the site.
- **Indexes.** Migration 0065 adds `(followee_id, created_at, follower_id)` and
  `(follower_id, created_at, followee_id)` on `follows`, and drops the old index on
  `followee_id` alone, which the first one replaces. A page of followers or
  following walks one of them backwards from the cursor (the last row's time and
  member), so its cost does not depend on how long the list is. Followers you know
  walks the viewer's own following list the same way and keeps each person who
  follows the member, with one primary-key look-up each.
- **Measured** on a throwaway Postgres with production's settings, 200,000
  members and 2.15 million follows, for a member with 100,000 followers who
  follows 50,000 (11 December 2026):

  | Page | Before (old index) | After |
  |---|---|---|
  | First page of followers | 602 ms | 2–3 ms |
  | First page of following | 310 ms | 2 ms |
  | A page 90,000 followers in | (not run) | 1.4 ms |
  | Followers you know, viewer following 500 | 6 ms | 13–16 ms |

  Walking all 98,800 listed followers in pages of 100 took 4 ms a page.
  Followers you know is slower than before only because it now walks newest first
  to keep its order; it reads at most one look-up per person the viewer follows.
- **Web.** `/u/<handle>/followers`, `/u/<handle>/following` and
  `/u/<handle>/followers-you-know`, with X's titles ("People following Ada Obi
  (@ada)"). The profile's follower and following counts link to them. The pages
  are in the app-links table as `app`, so a phone opens them in the app.
- **Apps.** A screen with the same tabs, rows and buttons. The profile's counts
  open it, and links to the web pages open it too.

## Not done

- "Remove this follower", which X has on the web.
- "Follows you" beside the handle on a profile. It needs a new profile field,
  which ADR 0020's test asks to decide there first.
- "Followed by Ada, Bayo and 3 others you follow" on profiles.
- A setting to hide your own lists (see 7).
