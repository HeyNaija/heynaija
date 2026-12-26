# ADR 0058 — A link to a post on X is a card with its words, from X's embed service

**Date:** 26 December 2026 · **Status:** Proposed · **Roadmap:** `post-links` ·
**Related:** [ADR 0008](0008-link-previews.md) (how linked pages are read)

## Context

Members share posts from X, and the card said only "X". Checked on 26 December 2026: X
sends our link reader (`HeyNaijaBot … like Twitterbot`) a page titled "X" with no tags.
The owner wants a shared X post to be readable on HeyNaija for the most part.

## Decision

1. **The card shows the post's author, @handle, time and words**, line breaks kept, with
   X's logo and "View on X". The whole card is one link to the address the member shared.
   The member's own words stay above it, and replies are on HeyNaija.
2. **The words come from X's embed service**, `publish.x.com/oembed`: public, no key, no
   price. Our server asks it (`apps/api/src/links/x-post.ts`) by the post's number, with
   no script and with X's do-not-track option on. Readers' browsers never contact X, as
   for every card.
3. **No pictures or video yet.** The service only says that there are some, so the card
   says "See the picture or video on X".
4. **A post is asked for again every day** while a post here links to it, by an hourly job
   (`LinksService.checkXPosts`), because X wants posts that were deleted, edited or made
   private to be changed elsewhere too:
   - 404 or 410: the words are deleted here and the link stays. It is not asked for again
     unless someone links to it again.
   - 401 or 403 (a private post, or X turning us away): the words are deleted here, and it
     is asked for again the next day.
   - No answer, or a fault at X: the card stays and is tried again after three hours. A
     card X has not confirmed for a week goes.
   - At most 200 an hour, the longest-unchecked first. Above about 4,800 cards, each is
     checked less than daily.
5. **The flag `xPostCards` takes X's words down.** With it off, the hourly job empties every
   X card. That is an exception to "an off flag hides nothing" (docs/feature-flags.md): the
   words are X's and not a member's, the member's post and link stay, and the cards come
   back when it is on again.
6. **A page on X that says only "X" gets no card** (a profile, a Space, or a post while the
   flag is off).
7. **It is a new kind of card, `post`.** Apps released before it draw it as an article: the
   name, the first two lines and the @handle.

## Limits and risks

- **X's rules.** X prefers its own widget, and its policy asks sites that draw posts
  themselves to use its paid API. Its developer agreement also forbids using its material
  for a "substitute or similar service". That could be read to cover HeyNaija. We have not
  asked X. If X objects or blocks us, turn the flag off.
- **The card does not meet all of X's display rules**: there is no author photo (the
  service does not give one), and names, @mentions and links in the words do not open on
  their own.
- **A long post is cut by the service** at about 280 characters, with "…".
- **Links in the words are X's short ones** (`https://t.co/…`), including the one X adds
  for a quoted post.
- The words are not scanned or moderated on their own. A report is about the member's post.

## Alternatives

- **X's widget.** It shows pictures and video, but it loads X's script in the reader's
  browser, which tells X who is reading and needs the reader's consent.
- **X's API.** $0.005 a post, and perhaps $0.010 more for its author (read on 26 December
  2026). It should give pictures and video, and it is what X's policy asks for. The next
  step if cards need them.
- **Calling ourselves another site's bot** (Discord's gets full tags). It is not honest,
  and X can stop it at any time.
