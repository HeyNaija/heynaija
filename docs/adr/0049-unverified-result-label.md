# ADR 0049 — "Unverified result: check INEC's IReV": a moderator's label that hides nothing

**Date:** 18 December 2026 · **Status:** Proposed · **Roadmap:** `unverified-result-label` ·
**Related:** [ADR 0014](0014-discover-and-top-replies.md), [ADR 0020](0020-under-18-accounts-and-adult-labels.md),
[ADR 0030](0030-keke.md), [ADR 0044](0044-link-previews-like-x.md)

## Context

The 2027 elections are on 16 January and 6 February. In 2023 the presidential
result came four days after the vote, and figures from polling units spread long
before it. The election research behind rule 7 asks for one moderator tool for
those days: a label, "Unverified result: check INEC's IReV", put on a post
instead of removing it. It follows the Ushahidi practice of marking credible but
unchecked reports as unverified. A figure from a polling unit is often true, and
a member who posts one breaks no rule if they say where it came from. Removing
it would be wrong; leaving it as if checked would be wrong too.

The only mark a post could carry was the sensitive mark (ADR 0020). It hides the
post from under-18s and covers its pictures, which is the wrong meaning. The
owner took every recommendation in the plan (`irev-label-plan.md`, outside the
repository) on 18 December 2026.

## Decision

- **A label, not a mark.** A labelled post stays up for everyone who could see it
  before, signed out too, minors too. Under its pictures, quote or link card, and
  above its buttons, it shows a box: "Unverified result: check INEC's IReV",
  "HeyNaija's moderators have not checked these figures. Only INEC declares
  results.", and a link, "Look up the result forms on IReV
  (inecelectionresults.ng)", to `https://inecelectionresults.ng/`. A quoted post
  shows the title alone, as its whole card is a link.
- **Never recommended.** Discover, Trending and the weekly highlights leave a
  labelled post out, as they do sensitive posts. It stays on Home for those who
  follow the author, on the profile, in its community, in search and at its own
  link. Its author still sees it above Discover in its first hour, as they see
  all their new posts there. Without this, labelling would bring a reported post back into Discover
  at once: deciding a report closes the post's open reports, which were what
  held it back.
- **Who adds it.** Any moderator who may decide a report about a post, from that
  report on the moderation page: **Label as unverified result**. That is site
  moderators anywhere, and community moderators for posts in their own
  communities, as for **Mark sensitive**. It is offered on every report about a
  post, whatever its reason: reporters often pick **Other** for a false result.
  The author's age does not matter, as the label hides nothing. A moderator who
  finds such a post with no report reports it, then decides the report.
- **Who takes it off.** Site moderators only, as for the sensitive mark: from the
  decision log entry, or from **Posts labelled Unverified result** on the
  moderation page, which lists every post that has the label now. The log shows
  only the latest 50 decisions, so on a polling day a morning's label would fall
  out of it by evening. The author cannot take it off. They can delete the post,
  or ask for it to be looked at again (rules, Appeals).
- **Who is told.** The author, in the Notifications tab, by push and in the email
  digest: "A moderator labelled your post as an unverified result. It stays up.
  Readers see a link to INEC's IReV to check the figures." The reporters get the
  usual "A moderator took action." Nobody is told when the label comes off, as
  for the sensitive mark.
- **The words come from the API.** Every post and quoted post carries
  `moderatorLabel`: its kind, title, sentence and link, or null. The website and
  the apps draw whatever the API sends, in one box. The wording can change, and
  another label (one for AI-made pictures, say) can be added, with no app build.
- **Link previews say so.** A labelled post's description starts with the
  label's title, and the picture drawn for its link (ADR 0044) gets a band with
  it. Results spread by links shared on WhatsApp and X, where the preview is all
  people see. The picture's address changes with the label, so new shares show it.
- **Keke** is told, in its question, when the post it is asked under (or the one
  that asks) carries the label, so it does not repeat the figures as fact.
- **No feature flag.** Nothing shows until a moderator adds a label.

## How it works

- **The column** `posts.moderator_label`: null, or `unverified_result`, checked
  by `posts_moderator_label_check`. One label at a time, separate from the
  sensitive mark. A partial index on labelled posts serves the moderation page's
  list. Migration 0069. Who added it, and when, is in `moderation_actions`.
- **Deciding:** the resolution `label_unverified` (refused for a report that is
  not about a post, and for a post that already has a label), logged as
  `label_unverified` with the post's author. Taking it off:
  `POST /v1/moderation/posts/:id/unlabel-unverified`, logged as
  `unlabel_unverified`. The list: `GET /v1/moderation/labelled`, site moderators
  only, newest label first.
- **Words:** `apps/api/src/moderation/moderator-labels.ts`. The notification kind
  is `post_unverified`; members cannot turn it off, like every moderation notice.
- **Never recommended:** the shared Discover ranking, the page of Discover read
  after it (so a post labelled since the minute's ranking is still left out),
  Trending's candidates and the Trending list as read, and the highlights'
  candidates all require `moderator_label is null`.
- **Export** (`heynaija-export/28`): each of the member's posts has
  `moderatorLabel`.

## Costs and limits

- Apps older than the build that draws the box show a labelled post with no
  label. Their Notifications tab shows the author's notice as "Something
  happened."; the push reads correctly, because the server writes its words. The
  apps send no version header, so the API cannot tell them apart. The label is
  most useful on and after 16 January 2027, so that build should be out before.
- A preview already saved by WhatsApp or X keeps its old picture.
- Only one kind of label exists. A post that needed two at once would need the
  column to become a list.
