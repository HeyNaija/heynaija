# ADR 0059 — A post's words can be edited for 60 minutes, in the open

**Date:** 28 December 2026 · **Status:** Proposed · **Roadmap:** `edit-posts` ·
**Related:** [ADR 0007](0007-reposts-and-quotes.md) (quotes), [ADR 0045](0045-sitemap-of-posts-and-profiles.md) (sitemap)

## Context

A member who spots a typo can only delete the post and write it again, losing its likes
and replies. The owner asked for 60 minutes to make edits, "like X".

X's rules, read on 28 December 2026 on
[its help page](https://help.x.com/en/using-x/edit-post): up to five edits within one hour of
posting; original posts and quotes only, not replies, threads, polls or pinned posts; the
label shows everyone that the post was edited and opens its earlier versions; likes and
replies stay.

The risk of editing is a post that people liked, quoted or answered turning into something
else. X's answer is a short time and an open history, and it is ours.

## Decision

1. **Its author can change a post's words for 60 minutes after posting it, up to 5 times.**
   An edit does not start the hour again. Saving with nothing changed uses no edit.
2. **Only the words change**, with the links behind them. Pictures, video, a GIF, the quoted
   post, the community or circle and who can reply stay. X also lets pictures and video
   change. We do not yet: every picture and video is checked before others see it, and the
   earlier ones would have to be kept and shown too.
3. **Posts, quotes and story updates can be edited; replies, Gist comments, polls and ideas
   cannot.** People have voted on what a poll or an idea says.
4. **Everyone can see it.** The post says **Edited** beside its time, for as long as it is
   up, and so does a quote of it. The mark opens **Edit history**: what it says now and what
   it said before each edit, for anyone who can read the post. The composer says so before
   the author saves.
5. **Earlier versions are kept as long as the post** (`post_versions`). They go when its
   words go: when a deleted post is cleared after 90 days, and when an account is erased.
   They are in the author's data export.
6. **Likes, reposts, replies, bookmarks and pins stay**, and the post keeps its place in
   every feed.
7. **A member named for the first time is told once.** Editing notifies nobody who was
   already told about the post, and at most 10 members per post over all its edits, the
   limit for a new post. It rings no profile bell, sends no community announcement and
   does not ask Keke.
8. **Moderators see both.** A report keeps what the post said when it was reported. If it
   has been edited since, `/mod` shows that beside what it says now.
9. **Editing counts towards the limit on posting**, so it is no way round it.
10. **The `postEdits` flag** turns it on. It is off in production until the apps that can
    edit are out. Off, nothing new can be edited, and posts already edited keep their mark
    and history.

## Consequences

- The API: `PUT /v1/posts/:id/text` and `GET /v1/posts/:id/versions`. A post carries
  `editedAt`, and `viewerEdit` (until when, and how many edits are left) for its author.
- Migration 0081 adds `posts.edited_at` and `post_versions`.
- The data export is `heynaija-export/36`: `editedAt` and `earlierVersions` on each post.
- A signed-out visitor may read the old words for up to 30 seconds (ADR 0043).
- Emails and push notifications already sent keep the old words.
- A picture made for a link to the post (ADR 0044) shows the new words once the site that
  shared it asks for it again; we cannot change a card another site has kept.
- An app older than this shows the new words without the mark.

## Alternatives

- **No history, only the mark.** Simpler, but readers could not tell a typo from a changed
  claim.
- **Editing with no time limit.** Better for old mistakes, worse for trust: a post could
  change long after people shared it. Its author can still add an update to it (ADR 0024).
- **Editing replies.** X does not. A reply is quick to delete and write again.
