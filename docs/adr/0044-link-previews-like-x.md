# ADR 0044 — Link previews as good as X's

**Date:** 10 December 2026 · **Status:** Proposed · **Roadmap:** `link-previews` ·
**Related:** [ADR 0020](0020-under-18-accounts-and-adult-labels.md) (who sees what),
[ADR 0025](0025-private-sensitive-media.md) (signed media),
[ADR 0021](0021-video-hls-on-r2.md) (video on R2),
[ADR 0043](0043-visitors-pages-kept-30-seconds.md) (the proxy's kept pages)

## Context

A HeyNaija link pasted into WhatsApp, X, Facebook, Telegram, iMessage, LinkedIn,
Discord or Slack showed much less than a link to X does. Checked with each
fetcher's user agent on 10 December 2026:

- Every post showed the same stock photo, except a picture post, which showed its
  first picture as a 640px WebP. A video post never showed its video.
- Titles read "@kira on HeyNaija", without the member's name. A post that was only
  a link was described by its bare address.
- A community's title was "HeyNaija", and it had no picture. The rules, election
  and Games pages had no picture of their own.
- There was no robots.txt of ours, no sitemap and no structured data for search.

What X does, checked on real x.com posts the same day:

- The title is "Name (@handle) on X". The post's words are the description.
- One photo shows the photo. Several show a collage. A video shows its frame with
  a play button drawn on it. Nothing plays: x.com sends no `og:video` and no player card.
- A text post shows only the author's small photo.
- Facebook and LinkedIn get a 1200×630 picture X draws of the post.

What the platforms take: a JPEG or PNG of at least 1200×630 for the large card;
under about 300 KB for WhatsApp; `og:image:width` and `height` for Facebook; WebP
is unreliable on Facebook and LinkedIn. Discord shows at most 70 bytes of title
and 350 of description. A video plays inside a preview only on Discord, Telegram
and iMessage, and only from a plain MP4 file.

## Decision

1. **The web app draws every link's picture.** `/preview/p/<id>.jpg` (posts),
   `/preview/u/<handle>.jpg`, `/preview/c/<slug>.jpg` and
   `/preview/page/<name>.jpg` (the site's own pages). Each is 1200×630, drawn with
   `next/og` and turned into a JPEG under 280 KB with sharp
   (`apps/web/lib/preview-cards/`). The site's font and wordmark, the light theme's
   colours, no new colours.
   - A post with pictures fills the frame with them: one whole over a blurred copy
     of itself, 2 to 4 in the post's own grid. A video shows its frame with a play
     mark and its length. A GIPHY GIF shows its first frame.
   - Any other post is its words on a card, with the author's photo, name and date,
     and what it carries: a poll's bars, the post it quotes, its link card,
     "Replying to @x" or its place in a story.
   - A page's picture says only the fixed words in `PAGE_COPY`. Nothing from the
     address is ever drawn.
2. **Drawn from what a visitor sees.** The pictures ask the API with no cookie,
   whoever asks for them (`apps/web/lib/visitor-api.ts`). A post a visitor is not
   sent has no picture: deleted, removed, marked sensitive, a minor's, in a
   sensitive community, or by a suspended member. Its address answers 404, marked
   `no-store`.
3. **Kept for a minute.** A post, profile or community picture is marked
   `max-age=60`, a page's a day. The address carries a short hash of what the
   picture shows (`?v=`), so an edit, a new vote or a new photo gives a new address
   and the platforms fetch it again. `PREVIEW_DESIGN` changes every address when
   the design changes.
4. **Titles as X words them.** Previews: "Ada Obi (@ada) on HeyNaija", with the
   words as the description, the link card's own address left out. The tab and
   search results: `Ada Obi on HeyNaija: "words…"`. With no words, what the post
   carries: "3 photos", "Video (1:05)", "Poll · 12 votes".
5. **A post marked sensitive puts nothing of itself in its tags**, not even on a
   signed-in adult's page: no words, the site's picture, no structured data.
6. **No video plays in a preview.** X does not do it either. It would need an MP4
   copy of each video, which the video worker does not make; our videos are HLS
   on R2 only (ADR 0021, 0025). That is a change of its own.
7. **Search.** Posts carry schema.org `SocialMediaPosting` data (author, date,
   words, pictures, the video as a `VideoObject`, counts and the replies shown),
   profiles `ProfilePage`, and the home page `WebSite`. Pages name their canonical
   address and allow large image previews. `robots.txt` lets search engines in
   only on `https://heynaija.ng`, read from `WEB_PUBLIC_URL`; staging and local
   copies keep them out but let the preview fetchers in. The sitemap lists the
   site's pages, every community and each section of Keke's sources (ADR 0045
   adds posts and profiles).
8. **More fetchers read the tags in `<head>`.** Telegram, Bluesky, Mastodon,
   Pinterest, Embedly, Iframely and Snapchat join Next.js's own list
   (`HTML_LIMITED_BOTS`), and the proxy's `$heynaija_preview_bot` map stays equal
   to it (ADR 0043).

## Alternatives

- **The post's own picture as the preview**, as before. A 640px WebP is too small
  for the large card and unreliable on Facebook and LinkedIn, a post with several
  showed only the first, and posts with none had nothing of their own.
- **Drawing the pictures when a post is made**, in the API or a worker, and
  storing them. Each edit, vote and new photo would need a new one, and a hidden
  post's picture would have to be deleted. Drawing on request from what a visitor
  sees needs none of that.
- **X's player card for video.** X must approve each site, and x.com does not use
  one for its own videos.

## Consequences

- Each picture takes 50 to 800 ms of the web server's time. Cloudflare keeps it
  for the minute, and every platform keeps its own copy, so most shares cost one
  drawing. Sizes measured: 13 to 151 KB.
- Cloudflare hands its copies on with the zone's Browser Cache TTL (4 hours) in
  place of the minute. That matters little: once a post is hidden, its page no
  longer names the picture, so a new share never asks for it. A preview already
  posted on a platform stays as the platform keeps it, as it does for X's links.
- `sharp` is a dependency of the web app as well as the API.
- The fonts are read from `apps/web/app/fonts/` at run time;
  `outputFileTracingIncludes` puts them in the standalone build.
- Posts and profiles were not in the sitemap at first: that needed a list from the
  API. [ADR 0045](0045-sitemap-of-posts-and-profiles.md) adds them.
