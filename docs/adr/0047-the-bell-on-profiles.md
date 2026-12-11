# ADR 0047 — The bell on profiles: told about each new post of someone you follow

**Date:** 11 December 2026 · **Status:** Proposed · **Roadmap:** `profile-bell` ·
**Related:** [ADR 0009](0009-notification-emails.md), [ADR 0011](0011-push-notifications.md),
[ADR 0020](0020-under-18-accounts-and-adult-labels.md), [ADR 0023](0023-app-push.md),
[ADR 0024](0024-stories.md), [ADR 0029](0029-community-announcements.md)

## Context

The owner asked for notification subscriptions on people's profiles, as on X:
a bell beside **Following** that tells you about each new post of that member.
X's Help Center describes it ("About notifications on mobile devices"): the bell
shows only once you follow someone, it offers "All posts" or "Only posts with
live video", and nobody can see who has it on. The owner took every
recommendation in the plan (`profile-bell-plan.md`, outside the repository).

## Decision

- **Only for people you follow.** The bell shows beside **Following** on the
  profile of someone you follow, on the web and in both apps. `PUT` is refused
  with `not_following` otherwise. Unfollowing takes it away, and following
  again starts with it off. A block, either way, takes away both members'
  bells on each other.
- **Two choices: on or off.** X's "Only posts with live video" would be Gists
  going live, which are not posts. That can come later as a kind of its own.
- **Nobody sees it.** Not the member, not anyone else: no count, no list. The
  profile says only whether the viewer's own bell is on (`viewerBell`).
- **What rings.** A new post or a quote, anywhere: in a community too, and an
  update to the author's own story. Never a reply, a repost, a poll vote, a
  Gist or a game (Trivia rounds are The Arbiter's posts, so its bell rings for
  them). Someone already told about the post (a story they follow, a mention, a
  quote of theirs, an announcement) is told that, once.
- **At most 4 an hour.** A member's posts ring their bells at most 4 times in an
  hour (`LIMITS.bellRing`, counted in Redis with the rate limits). A post past
  that is saved as usual and rings nobody. Several waiting at once already fold
  into one push.
- **The Notifications tab and push only. Never email.** A digest full of one
  member's posts reads like bulk mail. The notification is written as settled
  for email, so no digest ever picks it up.
- **Turned off in one place.** Settings → Notifications has **Someone whose
  bell you turned on makes a new post** (`new_post`, one of the kinds a member
  may turn off), on until turned off.
- **Mute.** A muted member's posts ring nobody, and what rang before is hidden.
  The bell stays, and rings again after unmuting.
- **Minors (ADR 0020, amended).** On a minor's profile, only people the minor
  follows are offered the bell. A stranger who follows a minor sees none, and
  the bell stops ringing (and what rang is hidden) when the minor stops
  following them. A push each time a child posts is contact ADR 0020 keeps to
  their circle.

## How it works

- **The table** `profile_bells (author_id, member_id, created_at)`, keyed by
  author first so one statement finds everyone to tell about a post, with an
  index by member for the data export and erasure. Migration 0065, which also
  adds `new_post` to the kinds a member may turn off.
- **Routes.** `PUT` and `DELETE /v1/members/:handle/bell`, signed in, in the
  `action` budget. 404 for nobody (or a member who blocked you), 403 with
  `not_following` or `unavailable` (your own profile, or a minor who does not
  follow you). Both are idempotent.
- **The profile** has `viewerBell`: true or false when offered, null when not
  (signed out, your own profile, someone you do not follow, a minor stranger).
- **Ringing** happens after the post's transaction, without the request waiting
  for it: `PostsService.ringBells` checks whether anyone has the author's bell
  on, counts the hour's ring, then writes one `INSERT … SELECT` of `new_post`
  notifications. It checks again that each member follows the author, is
  active, blocks neither way, does not mute them, has not turned `new_post`
  off, is not one of HeyNaija's own accounts, and is in a minor author's circle.
  A stopping API process finishes the rings it started.
- **Reading** (`visible`): a `new_post` shows while its post is up, while the
  bell is still on, and, for a minor author, while the reader is still in their
  circle. Sensitive posts reach adults only, as for every notification.
- **Push words:** "@ada posted", with the start of the post, opening the post.
- **Export** (`heynaija-export/25`): `bells`, the profiles whose bell you turned
  on and since when. Erasing an account removes its bells both ways.

## Costs and limits

- Each ring writes one small row per member with the bell on. At HeyNaija's size
  that is nothing. A member with 50,000 bells would take a second or two per
  post, at most 4 times an hour, off the request. Past that, ringing moves to a
  job.
- Until members update the apps, older versions show a bell notification as
  "Something happened." in their Notifications tab. The push reads correctly,
  because the server writes its words.
- Not in this round: Gists going live, a list in Settings of every bell you have
  on, and turning a bell off from a push notification's own buttons.
