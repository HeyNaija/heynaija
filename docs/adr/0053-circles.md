# ADR 0053 — Circles: a private place for each set and each school

**Date:** 20 December 2026 · **Status:** Proposed · **Roadmap:** `find-your-set` ·
**Related:** [ADR 0050](0050-find-your-set.md), [ADR 0051](0051-find-your-set-people.md),
[ADR 0052](0052-find-your-set-corrections.md), [ADR 0025](0025-private-sensitive-media.md),
[ADR 0020](0020-under-18-accounts-and-adult-labels.md), [ADR 0047](0047-the-bell-on-profiles.md)

## Context

Find your set shows members the people from their set and their school (ADR 0051),
but gives them nowhere to talk. The owner said on 19 December 2026 that finding
people you cannot talk to is a dead end, chose the name **Circles** for the private
places, and decided they ship with the launch: `findYourSet` stays off in
production until circles are in the apps. The owner also took four of the plan's
recommendations: someone who left a school early is in its all-years circle only;
you post into a circle only from inside it; a circle's posts show in your Following
feed, with a switch for each circle; and Keke does not answer in circles.

Until now every post on HeyNaija was public. A circle is the first place whose
posts are not, so the decision here is mostly about what never leaves one. This ADR
covers the API (the plan's step 5b). The web pages (5c) and the apps (5d) follow.
Gists in circles come in a later change of their own.

## Decision

- **Which circles.** Each school has a circle for each set (everyone in one set,
  "SDA Secondary School, Eleyi · 2009 set") and one for all years.
- **Who is in one.**
  - A set's circle: everyone in that set there (the year they finished, or the set
    they picked after leaving early or repeating a class: ADR 0051, picking your
    set) who chose **My years** or **Anyone from this school** under "Who can find
    you here". Someone in two sets there (ADR 0051) is in both sets' circles.
  - The all-years circle: everyone who chose **Anyone from this school**, left early
    or not.
  - Adults only, as everywhere in Find your set; less anyone who chose **Leave this
    circle** (until **Join again**).
  - Who is in a circle is never stored. It is worked out from the member's entry at
    the school each time, so adding a school, changing years or "Who can find you
    here", removing it, a merge and **This isn't my school** count at once.
  - Everyone in a circle sees everyone else in it on its **People** list, with who is
    who. Their own choices already let them see each other (ADR 0051).
- **A circle's posts.**
  - A new post goes into a circle only from inside it: only someone in the circle
    now can post there, reply or add to a story there.
  - Replies and a story's updates stay in their conversation's circle.
  - A post in a circle cannot also be in a community, cannot quote a post and
    cannot be quoted. Nobody can repost it or pin it to their profile.
  - A reply or a story's update goes where its conversation is. Asking for a circle
    the conversation is not in is refused, never posted somewhere else.
- **Who sees a circle's posts.** Only the people in the circle now, and the author,
  who always sees what they wrote (to delete it). Never anyone signed out. An author
  who is out of the circle sees their own post and its counts, but nothing anyone
  does there: not the replies, not who voted in its poll, and no notifications
  about it apart from moderators' decisions.
  - Where they show: the circle's page; the Following feed, marked with a lock and
    the circle's name ("why is this here": `reason` 'circle'), unless the member
    turned **Show in my Following feed** off for that circle; and, for its members,
    a post's page, its thread, bookmarks, search, hashtag pages and the author's
    profile.
  - Where they never show, to anyone: Latest, Discover (nor a member's own recent
    posts there, nor "replied" and "quoted" lines), trending posts and topics, weekly
    highlights, sign-up suggestions, the sitemap, signed-out pages and the pictures
    drawn for link previews. A profile's post count includes them only on your own
    profile.
  - Outside the circle not even a placeholder shows: a thread that runs through a
    circle is not there at all, as if it had never been written.
- **What members do with them.** Liking, voting in a poll, bookmarking, replying
  and reporting need the post to be shown to you. A mention, a reply or a story's
  update tells only the people in the circle; anyone else named is told nothing.
  A circle's post rings no bells on its author's profile (ADR 0047), and Keke does
  not answer one: its text would go to an outside AI model.
- **Pictures and video** of a circle's post are kept in the private place of ADR
  0025, reached only through signed links that expire, the same as a post marked
  sensitive.
- **Notifications.** One about a circle's post shows only while you are in the
  circle, your own post's included. Push and email never carry a circle post's words; they say who and where:
  "@ada replied to your post in SDA Secondary School, Eleyi · 2009 set". A moderation
  outcome stays listed without the post.
- **Moderation.** A report on a circle's post, made by someone who can see it, goes
  to site moderators like any other, and they see the post in the queue. Site
  moderators do not otherwise read circles.
- **Merges** (ADR 0052). Each circle at the school that goes counts as the same
  circle at the school that stays (`circles.merged_into`), so its posts are read by
  that circle's people. Posts are never moved, so undoing the merge gives them back.
  Choices made while the two were one come back too, so undoing a merge never lets
  back in someone who left. A wrong merge shows nothing new: anyone can already add a school and their years
  to it and so be in its circles (see the limits below).
- **Export and erasure.** The export (format 34) names the circle each of your
  posts is in, and has your choices about your circles. Erasing an account deletes
  those choices; their posts in circles go with their other posts.

## How it works

- Tables (migration 0076): `circles` (one row per school and set or all years, made
  the first time someone in it lists their circles; `merged_into` for merges),
  `circle_choices` (**Leave this circle**, **Show in my Following feed**) and
  `posts.circle_id`, which cannot be set together with a community, a Gist or a
  quote.
- `apps/api/src/circles/circle-access.ts` has the one test, `circleOpenTo`, part of
  `postAllowed` in `posts.service.ts`, which every query that shows posts already
  uses. It is also the gate where a post the viewer may not see would otherwise stand
  in as a placeholder. Lists that must never show a circle's posts to anyone (Latest,
  Discover, trending, topics, highlights, suggestions) leave them out in their own
  queries.
- `GET /v1/circles` lists your circles; `GET /v1/circles/:id`, `/posts` and
  `/people` show one; `POST /v1/circles/:id/leave` and `/join`, and
  `PUT /v1/circles/:id/following`, keep your choices. `POST /v1/posts` takes
  `circle`. All behind the `findYourSet` flag.
- A post carries `circle` (`{ id, name, school }`, or null), as does a
  notification's post.
- Refusals have codes the pages and apps tell apart: `not_in_circle` (the same for a
  circle that is not there), `left_circle`, `adults_only`, `circle_quote`,
  `circle_community`, `circle_repost` and `circle_mismatch`.

## On the web (5c, 20 Dec 2026)

- **Your circles** (`/circles`, in the account menu under **Find your set**) lists the
  circles you are in, newest post first, with how many people, the last post and
  whether they show in your Following feed; **Circles you left** has **Join again**.
- A circle's page (`/circles/<id>`) is headed by its short name ("2009 set",
  "All years") with the school under it, and says plainly who can see what is posted
  there and that HeyNaija does not check who went where. It has the post box ("This
  post stays in …"), the posts, **People** (`/circles/<id>/people`), **Show in my
  Following feed** and **Leave this circle**. Someone who left sees only **Join
  again**; someone not in it sees "You're not in this circle", never the posts.
- A circle's post carries a lock and the circle's name (in Following, "From your
  circle …"; in a thread, on the post in focus only). Its reply box says replies
  stay in the circle. It has no repost, quote, share or pin, and its quote page says
  it can't be quoted. Its own page has no title, description or structured data for
  link previews and search, and is never indexed.
- Notifications about a circle's post say "in" the circle. A school's page lists
  **Your circles here**, and **Your schools** links each school's circles.
- The circle pages are `browser` in the app-links list until the apps have them
  (5d).

## Costs and limits

- **Private means private to the people who say they were there.** Sign-up is open
  (ADR 0033) and anyone can add a school and their years, so anyone can get into a
  circle. A circle's page must say so plainly (5c). **I don't know this person** and
  reports stay the protections (ADR 0051).
- Leaving a circle, or changing your years or "Who can find you here", takes you out
  of it at once, and with it the posts there, replies to yours included. What you
  wrote there stays yours to see and delete.
- **This isn't my school** puts the school that went back on the list, and its
  circles with it: the posts written in them before the merge go back to that
  school's circles, for whoever is at it. Members who stayed at the school that
  stayed keep the merged circle, with the posts written there, and see their own
  posts from before.
- An API from before circles does not know `posts.circle_id`, and would show every
  circle post as public. Once a circle post exists on a server, its API must not be
  rolled back past this change (staging, where `findYourSet` is on, from the first
  circle post; production once the flag is on there).
- A circle post's pictures are public for the few seconds before they move to the
  private place, as a marked post's are (ADR 0025). Their addresses are not
  guessable, and the hourly sweep moves any the move missed. A signed link keeps
  working until it runs out (within the next hour), also for someone who left
  meanwhile.
- A link card in a circle post is drawn from the outside page as for any post, so
  its picture is kept in the public place: it is that page's own picture.
- Working out who is in a circle costs one more lookup for each circle post a query
  shows; the Following feed works out the viewer's circles once.
- A circle's member count leaves out people blocked either way, as its list does.
- The web's pages for circles are behind `findYourSet` like the API: with the flag
  off they are "not found", and signed out they send you to sign in.
- The iPhone and Android apps before 5d would show a circle's posts in Following
  without the lock. No circle posts exist in production until `findYourSet` is on
  there, which waits for 5d.
- Gists in circles are not built yet.
