---
name: HeyNaija
description: A Nigeria-first, community-owned social network. White cards on a sage-grey ground, one forest-green voice.
colors:
  forest-green: "#258153"
  forest-green-deep: "#176541"
  sage-wash: "#eaf4ee"
  on-green: "#ffffff"
  pine-ink: "#123b30"
  sage-ground: "#f1f4f2"
  card-white: "#ffffff"
  inset-sage: "#f3f6f4"
  ink: "#10212b"
  slate-muted: "#5c6b76"
  slate-faint: "#8a96a0"
  hairline: "#e3e9e5"
  hairline-strong: "#d3dcd7"
  alarm-red: "#b3261e"
  alarm-wash: "#fbedec"
  ember: "#e8590c"
  ground-dark: "#000000"
  card-dark: "#171b19"
  inset-dark: "#212624"
  floating-dark: "#212624"
  floating-inset-dark: "#2c322f"
  ink-dark: "#f1f4f2"
  muted-dark: "#a3ada8"
  hairline-dark: "#262c29"
  green-dark: "#3fae79"
  green-bright-dark: "#7dd9aa"
typography:
  headline:
    fontFamily: "Plus Jakarta Sans, system-ui, -apple-system, Segoe UI, Roboto, Noto Sans, sans-serif"
    fontSize: "28px"
    fontWeight: 700
    lineHeight: 1.25
    letterSpacing: "-0.045em"
  title:
    fontFamily: "Plus Jakarta Sans, system-ui, sans-serif"
    fontSize: "15px"
    fontWeight: 700
    letterSpacing: "-0.01em"
  body:
    fontFamily: "Plus Jakarta Sans, system-ui, sans-serif"
    fontSize: "15px"
    fontWeight: 400
    lineHeight: 1.6
  body-small:
    fontFamily: "Plus Jakarta Sans, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1.5
  label:
    fontFamily: "Plus Jakarta Sans, system-ui, sans-serif"
    fontSize: "12px"
    fontWeight: 600
    lineHeight: 1.5
rounded:
  chip: "6px"
  control: "8px"
  card: "12px"
  avatar: "9999px"
spacing:
  card-gap: "14px"
  column-gap: "24px"
  card-padding: "22px"
  card-padding-mobile: "18px"
  gutter-mobile: "12px"
  reply-padding: "12px 14px 4px"
  reply-gap: "8px"
  feed-padding: "28px 0 48px"
components:
  button-primary:
    backgroundColor: "{colors.forest-green}"
    textColor: "{colors.on-green}"
    rounded: "{rounded.control}"
    padding: "8px 16px"
    height: "40px"
  button-primary-hover:
    backgroundColor: "{colors.forest-green-deep}"
  button-secondary:
    backgroundColor: "{colors.card-white}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    padding: "8px 16px"
    height: "40px"
  button-secondary-hover:
    backgroundColor: "{colors.sage-wash}"
    textColor: "{colors.forest-green-deep}"
  card:
    backgroundColor: "{colors.card-white}"
    rounded: "{rounded.card}"
    padding: "{spacing.card-padding}"
  chip:
    backgroundColor: "{colors.sage-wash}"
    textColor: "{colors.forest-green-deep}"
    typography: "{typography.label}"
    rounded: "{rounded.chip}"
    padding: "2px 8px"
  field:
    backgroundColor: "{colors.card-white}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    padding: "10px 14px"
    height: "46px"
  nav-item-active:
    backgroundColor: "{colors.sage-wash}"
    textColor: "{colors.forest-green-deep}"
    rounded: "{rounded.control}"
    padding: "11px 13px"
    height: "46px"
---

# Design System: HeyNaija

## Overview

**Creative North Star: "The Town Square Noticeboard"**

HeyNaija is a calm sage wall with clean white notices pinned to it. Every post, notification, form, profile header and side-rail section is its own card. You read it, act on it and move to the next one. The ground stays quiet and the cards stay crisp. One decisive forest green marks everything you can do. The result should feel fresh, tidy and confident: organised and modern, never cold.

The one loud element is the approved bubbly green wordmark. Everything around it is disciplined: one typeface, one accent, one card. Density comes from rhythm (feed cards 14px apart, a 12px gutter on small phones) rather than from cramming. The system is built to stay fast on low-end Android, so depth is a border alone, not shadows, blur or heavy imagery.

The look was redesigned on 14 October 2026 from ruled rows inside a white framed sheet to cards on a tinted ground, using the owner's other project, Koinovera, as the polish reference. The palette, the wordmark and the no-gradients rule were kept from before.

A subsequent UI overhaul on the same date refined the shell proportions, type hierarchy, composer, discovery and account pages. It adds more breathing room and clearer actions while retaining those brand commitments. `app/globals.css` is the source of truth for implemented tokens, shared components and responsive values; this document describes that system.

**Key Characteristics:**
- Flat white cards (12px corners, 1px hairline border, no shadow) on a sage-grey ground, with no framing sheet.
- A single forest-green accent for actions, the current place and links.
- Plus Jakarta Sans throughout, with weight rather than size doing most of the hierarchy work.
- Light, dark and system themes; dark keeps the same structure on a black page, each layer lighter than the one under it.
- Small phones get the same cards with 12px gutters and a fixed bottom bar.

## Colors

A restrained palette: tinted neutrals from the sage family plus one forest-green accent, with red reserved for danger.

### Primary

- **Forest Green** (forest-green): primary buttons, the "+" new-post button, the active feed-tab underline, the focus ring and the unread badge. White text on it passes 4.8:1.
- **Deep Forest** (forest-green-deep): the hover for primary buttons; text on sage wash (chips, the active nav pill, "View all" and other text links).
- **Sage Wash** (sage-wash): fills for chips, unread notifications, secondary-button hover and the Treasury symbol.
- **Pine Ink** (pine-ink): headings on sage panels and notice text.

### Neutral

- **Sage Ground** (sage-ground): the page itself. One step under white, so a card reads without a heavy edge. Sticky bars use the same ground so they belong to the layout, not to the cards.
- **Card White** (card-white): every card, field and button-secondary surface.
- **Inset Sage** (inset-sage): quiet fills inside a card, such as community rules, hovered menu items and image placeholders.
- **Ink** (ink): all primary text.
- **Slate Muted** (slate-muted): metadata, helper text and timestamps; 5.5:1 on white, safe for small text.
- **Slate Faint** (slate-faint): decorative only (icons, empty-state glyphs, placeholders in fields). Never for text that has to be read.
- **Hairline** (hairline) and **Hairline Strong** (hairline-strong): card borders; the strong one for field borders and card hover.
- **Alarm Red / Alarm Wash** (alarm-red, alarm-wash): destructive actions and errors only.
- **Ember** (ember): the flame on Trending, and nowhere else.

### Dark theme
Same roles, set on `:root[data-theme="dark"]`: ground-dark for the ground, card-dark for cards, inset-dark for inset fills, ink-dark and muted-dark for text, hairline-dark for borders, green-dark as the accent, and green-bright-dark for text links and the focus ring.

**The Lighter Layer Rule.** The page is black, and each layer is lighter than the one under it: page, card, inset. Menus and dialogs step up once more (floating-dark, with floating-inset-dark for what is inset in them), because a shadow does not show on black. Nothing is darker than what it sits on. Apple's and Google's own apps and Threads work this way. A card stands further from the page in dark (9 points of lightness) than in light (4), or it looks flat.

**The Quiet Grey Rule.** Dark greys carry only a trace of green, as the light ones do, so forest green stays the only colour.

**The One Green Rule.** Forest green is the only accent. It means "you can act here" or "you are here". No second brand colour, no gradients, and no colours borrowed from AI-tool branding.

**The No Grey Text on Colour Rule.** Text on sage wash uses Deep Forest or Pine Ink, never slate.

## Typography

**Body Font:** Plus Jakarta Sans (self-hosted from `app/fonts` by next/font/local, weights 400–700), falling back to system-ui.

**Character:** One friendly geometric sans for everything. Rounded enough to sit beside the bubbly wordmark, and plain enough to read at 13px on a cheap phone.

### Hierarchy

- **Headline** (700, 28px, 1.25, -0.045em): page titles, profile and community names; 26px below 1024px and 25px below 420px. Governance uses 30px, the public feed welcome uses 28–38px, and the desktop account welcome uses 42px.
- **Title** (700, 15px, -0.01em): card and section headings. Rail card headings use 13px, under an 18px discovery heading.
- **Body** (400, 15px, 1.6): feed and reply text at every width. Bios use 15px, while focused thread text and fields use 16px. Fields retain 16px to avoid iOS zoom. Post metadata uses 12px.
- **Body small** (400, 13px): helper text and supporting copy. Metadata and rail details use restrained 10–12px steps, usually in Slate Muted.
- **Label** (600, 12px): chips and counters. Page eyebrows use 10px uppercase with 0.12em tracking, and bottom tabs use 11px.

**The Weight Not Size Rule.** Hierarchy steps through 400, 500, 600 and 700 before it reaches for a bigger size. Author names are 600 at 14px; metadata sits beneath them so the post remains easy to scan.

## Layout

- **Desktop (1024px and up):** an open shell inside a 1320px container with 32px side padding, with no frame or sheet.
  - **Left sidebar (210px, sticky, as tall as the window):** approved wordmark, navigation, a 44px "Create a post" action and the existing community illustration card. The links are Home, Communities, Notifications (members only), About HeyNaija, Progress, Governance, Ideas board, Bookmarks and Settings, the same for every member except Games, which only members on its list see, drawn last so only the compose button moves when it appears (on phones it is in the account menu); Moderation is in the account menu, so a moderator's sidebar does not shift when it loads. A 28px margin separates it from the content. It never scrolls: as the window gets shorter the card gives way first (its picture shrinks to 56px, then goes, then the card goes), and after that the least needed links move into a **More** menu that opens above its button, a few at a time. More is marked as the current page when that page's link is inside it. The choice is made in CSS from the window's height, so it holds on the first paint and without JavaScript.
  - **Centre feed:** fluid width, with 28px top and 48px bottom padding. The gap between feed and discovery rail is 24px.
  - **Right rail (282px, from 1200px up):** a calmer discovery heading and a stack of cards 16px apart, sticky beneath the header with independent scrolling when needed.
- **Desktop header:** an 80px sticky bar with a search field up to 480px wide and a compact account menu. A hairline separates it from the content. The sidebar post action focuses the composer on the feed or takes the member there from another page.
- **Feed tabs:** sticky at 80px on desktop and 64px on mobile, with Discover (the default), Latest and, for members, Following, and a small label: "Ranked by published rules" on Discover, linking to /about/discover, and "Newest first, not ranked" on Latest and Following. Tab names never wrap; on a narrow phone the label folds onto two lines instead. Visitors who are not signed in get the same tabs under the welcome.
- **Cards:** posts stack 14px apart; the home page uses a 16px rhythm, while shared discovery, profile and settings pages use 20px between sections.
- **Conversations:** compact reply cards stack 8px apart. Connectors are 2px Hairline Strong lines that run in the gutter between cards and never across one. Under a reply, the line starts at the bottom edge of its card, on its avatar's axis, runs down beside its answers, and a short elbow at each answer's avatar height meets that answer's card at its edge; answers in a "Your reply" run below the dashed marker get their elbows too. Reply text, pictures and actions use the card's full width. Replies open in place five levels deep, and every level indents: 44px on desktop, so the line runs under the parent's avatar, and 12px on phones, where the line starts a gap below the card to clear its rounded corner. Above the post in focus, the earlier conversation is open (nearest 12 posts, older ones folded into one disclosure) as compact reply cards with full-width text. A short line in each gap joins the bottom edge of one card to the top edge of the next, on the avatar axis, and the parent's line runs on past "Replying to @handle" (set beside it) to the top edge of the focused post's card. The lines are decoration and carry nothing alone. The reading rail reduces to three community suggestions and the footer on thread pages.
- **Narrower desktops:** the sidebar remains 210px; the rail is hidden between 1024px and 1199px.
- **Phones and small tablets (under 1024px):**
  - Only the centre column shows, inside a shell up to 720px wide.
  - The 64px top bar shows the wordmark, governance, search and account.
  - Feed gutters are 20px, reducing to 12px below 420px. Page cards use 20px padding, reducing to 18px on small phones; posts and the composer have their own tighter padding.
  - A fixed bottom bar holds Home, Explore, a green "+" (new post), Alerts and Profile for members. Its accessible name is "Alerts (Notifications)", retaining the visible label for voice navigation. Tabs are at least 62px tall and labels stay on one line; the centre action is 44px square. Visitors get the available account actions instead of a post button.
  - The feed reserves 100px plus the device safe area at the bottom, reducing to 96px below 420px. The community directory uses two columns from 640px to 1023px, and one column elsewhere.

**The No Sheet Rule.** Nothing frames the columns. Structure comes from the cards; there are no rules between columns.

## Elevation & Depth

Flush. Cards sit flat on the ground with no shadow; the 1px border alone outlines them (changed 15 October 2026 from a hairline shadow). Only menus and popovers float.

### Shadow Vocabulary

- **Card** (`none`): the `--shadow-card` token is kept so cards share one switch, but it is set to none in both themes.
- **Pop** (`0 12px 32px rgb(16 33 43 / 12%), 0 2px 6px rgb(16 33 43 / 6%)`): menus and dropdown panels only.

**The Border First Rule.** Never add depth with a bigger shadow. If a card needs more presence, its border goes to Hairline Strong (as on hover).

## Shapes

Radius follows role, not habit:
- **Chips:** 6px.
- **Controls** (buttons, fields, image drafts): 8px. Menu items use the 6px small radius.
- **Cards:** 12px.
- **Avatars:** fully round. Nothing else is round.

Image drafts use the control radius; published post galleries use the 12px card radius.

## Components

### Buttons

- **Shape:** gently rounded (8px), 40px tall; 32px in the small size, 48px in the large.
- **Primary:** Forest Green with white 600-weight text; Deep Forest on hover; presses in to 0.97 scale.
- **Secondary:** a white surface with a Hairline Strong border. On hover the border turns green and the fill goes to Sage Wash.
- **Ghost:** muted text that gains an Inset Sage fill on hover. **Danger:** red text and a red-tinted border on white.
- **Disabled:** 50% opacity.

### Chips

- **Style:** Sage Wash fill, Deep Forest 12px/600 text, 6px corners. Used for "Coming soon" and community labels. A chip that links underlines on hover.

### Cards / Containers

- **Corner Style:** 12px.
- **Background:** Card White (card-dark in dark).
- **Border:** 1px Hairline. Feed cards go to Hairline Strong on hover.
- **Behavior:** a post card opens its conversation from anywhere on the card (a reply opens its own conversation). Avatars, names, timestamps, community links, images, menus and actions keep their own targets, and post text stays selectable by dragging. The focused post on its own page is not a link.
- **Shadow Strategy:** none; cards are flush (see Elevation & Depth).
- **Internal Padding:** feed posts use 20px 20px 10px; below 1024px they use 18px 16px 8px, and below 420px, 16px 14px 6px. Compact replies use 12px 14px 4px at every width, with their 44px action row 6px under the text. Rail sections use 20px, shared content panels 22px and profile/community headers 24px. Shared page cards reduce to 20px on mobile and 18px on small phones. Focused thread posts use 24px 24px 12px on desktop.
- **Applies to:** posts, notifications (unread ones take Sage Wash with a green-tinted border), the new-post composer, profile and community headers, forms and moderation cases, and each right-rail section, Public Treasury included. Reply composers use an inline field instead of a card.
- **Long posts:** a post may be 1,000 characters. In a list (feeds, profiles, communities, search, the replies under a thread) a post longer than 400 characters or 10 lines shows its start, about 300 characters and at most 8 lines, ending at a space or line break with an ellipsis, then "Show more" (14px, 600, Sage Strong, a 44px target). Show more shows the rest in the same card, as X does: the reader stays where they are in the list, the button goes, and focus moves to the post's text. There is no "Show less". A post opened this way stays whole for the rest of the visit (scrolled away and back, or after Back), kept in the tab's memory only (`apps/web/lib/shown-in-full.ts`). The text keeps the card's link, so a tap on it still opens the post. Without JavaScript, and until the page's scripts run, Show more is a link to the post's own page, which shows all of it. Mentions, hashtags and links are kept whole or left out, never cut. Nothing within the old 300-character limit is ever shortened (`apps/web/lib/post-length.ts`). Keke's daily news in Naija Today is never shortened either: the API marks it `wholeInLists`, and its five headlines show in full wherever it is listed.
- **A post on X** ([ADR 0058](../../docs/adr/0058-posts-on-x-as-cards.md)): a link card with no picture, 14px 16px inside. The author's name (14px, 700, one line) with X's logo (16px, in Ink) at the right; the @handle and time in Slate Muted at 13px; the words at 14px in Ink with their line breaks, at most 14 lines; then "View on X", or "See the picture or video on X", 13px 600 in Sage Strong. The whole card is one link.
- **Moderator's label** ([ADR 0049](../../docs/adr/0049-unverified-result-label.md)): under a post's pictures, quote or link card and above its actions, 12px below them, an Inset Sage box with a 1px Hairline Strong border and an 8px radius. Inside: the Shield icon (16px) and the label's title in Ink 700, its sentence in Slate Muted, and its link drawn as a link behind words in a post, with the site after it ("Look up the result forms on IReV (inecelectionresults.ng)"), on a 44px row. Body small throughout. Not red and not a warning: the post is not removed and nothing is hidden. It sits above the card-wide link, like a poll. A quoted post shows only the Shield (14px) and the title, in Ink 600 at 12px, as its last line; so does a report about a labelled post in the moderation queue, after "Labelled:". The words are the API's.
- **Content alignment:** avatars stay in the header row. Post text, images and actions, and notification excerpts and destination links, use the full card width beneath the header without an empty avatar column.

### Inputs / Fields

- **Style:** a white field with a 1px Hairline Strong border, 8px corners and 16px text.
- **Focus:** the border turns Forest Green with a soft 3px green halo. Keyboard focus anywhere else is a solid 2px Forest Green outline (bright green in dark), offset 2px.

### Navigation

- **Sidebar:** 46px items with an icon and a 13px/500 label. Hover lifts onto a white fill. The current page uses a Sage Wash fill with a subtle green-tinted border (accent mixed 22% into Hairline) and Deep Forest 700 text.
- **Feed tabs:** 13px labels; the active tab is bold Deep Forest with a 2px Forest Green underline.
- **Bottom bar (phones):** 62px tabs at 11px. The active tab is Deep Forest and bold. The centre "+" is a 44px Forest Green tile; on the home feed it focuses the composer in the same tap.

### Confirmations and toasts

**Confirmation dialog** (`app/ui/confirm-dialog.tsx`). The app never uses the browser's `confirm()`. Anything that cannot be taken back (delete a post, block someone, suspend an account, end a Gist, cancel a competition, resign a chess game) asks in the same sheet the Gist room uses: the native `<dialog>`, a bottom sheet on phones and a centred card up to 420px wide from 640px, with the Pop shadow and the modal scrim. It has a 17px/700 title that is the question ("Delete this post?"), an optional 14px Slate Muted line saying what follows, and two 44px buttons: Cancel (Secondary; "Keep it" where the action is itself a cancellation) and the action named by its own verb in Danger ("Delete post", "Block @handle", "Resign"), never "OK" or "Yes". A long label takes a row of its own. Focus starts on Cancel, Tab stays inside, Esc and a tap on the scrim cancel, and focus returns to the control that asked (to the menu's own button when the menu has closed). It is an `alertdialog` named by its title and described by its message. `SubmitButton`'s `confirmMessage` opens it and sends its form only on confirm; until the page's JavaScript has loaded the form is sent without asking, as it was with `confirm()`. The Trivia host console and the Gist host controls keep their inline "tap again" confirmation.

**Toasts** (`app/ui/toasts.tsx`, one `ToastProvider` in the root layout). A short line that something happened: a card with a 1px Hairline Strong border, 12px corners and the Pop shadow, a check in Deep Forest (or an alert circle in Alarm Red with a red-tinted border for a failure), 14px Ink text and a 44px Dismiss button. At most three show; a fourth pushes out the oldest, and the same message again restarts its time instead of stacking. A success stays 5 seconds and a failure 8, paused while the pointer or keyboard focus is on the stack. On phones and tablets the stack sits under the 64px top bar, clear of the bottom tabs, the reply bar and the Gist dock; from 1024px it is bottom right. The words are also written to two visually hidden live regions that are always in the page, `role="status"` for successes and `role="alert"` for failures. The only motion is the 0.12s menu fade, which reduced motion removes.

- `useToast().show({ kind, message })` from a client component. From a server action, `flash(key)` (`lib/flash-server.ts`) sets the `hn_flash` cookie (httpOnly, SameSite=Lax, 30 seconds) and the next page shows it once, then `POST /flash` clears it. The cookie holds only the name of a message in `lib/flash.ts` and a random id, so nothing personal travels in it and a toast never names a member.
- Used for: post deleted, blocked, pinned to or unpinned from your profile or a community, link copied (the share popup closes), and "That did not work" when one of those actions fails.
- Not used for: anything whose result already shows on the control (like, repost, bookmark, follow, join, unblock), mute (the posts go quietly), or a form's own errors and "Saved" lines, which stay beside the form (`role="alert"` or `role="status"`). A toast is never the only place an error is told when there is a form to show it in.
- A toast cannot show over an open modal dialog (the dialog makes the rest of the page inert), so feedback inside a dialog stays inside it, as the share popup's copy failure and the Gist Connection sheet's "Copied." do.

### Composer
The first card beneath the feed tabs. An avatar sits beside a quiet one-line field, "Start a conversation…"; choosing a community changes the prompt to name it. Focusing expands the writing area to three lines (two for replies). Photo, audience and Post actions remain visible in a full-width toolbar below a hairline, and the public-post note stays visible. The remaining character count appears while writing and says "left" or "over" explicitly. Compact labels below 420px keep the controls together down to 320px.

**Links.** The toolbar's **Link** button opens a panel under the field, like Poll's: **Words** (filled in from the text selected in the field) and **Link**, with Add (Primary, small). With words, they become the link, drawn as any link in a post, with the site it opens after them in Slate Muted ("this article (medium.com)"), so a reader sees where it goes before tapping; the full address shows on hover, as the link's title. Words that read as an address ("paypal.com") are refused, so a link cannot pass itself off as another site, and so are words that include a mention or a hashtag, which are links of their own. Without words the address goes into the text as written. The first link in a post, written out or behind words, gets a **link card** a few seconds after it is pasted or added, under the field as in the post: once the card shows, a written-out address is drawn short in the field ("static.wikia.nocookie.net/marve…", tinted Sage Wash behind, as are words with a link) and posted in full. Each card is drawn for what the link leads to, by the page's own account (Open Graph type, schema.org JSON-LD, microdata), with its title (700), a line about it, the one fact it puts forward in Forest Green 700 (a price, a date, an @handle, a running time) and the site. **Beside a picture on the right** (88–168px square, cropped to its middle): an article; a product (its photo whole on white, price under the title, then brand and "Out of stock"); a place (a Sage Wash tile with a pin; Google Maps places are read from the address); a document, a link straight to a file such as a PDF (a tile with its kind, "PDF · 1.9 MB"; its name without the extension). **Small on the left:** music and podcasts (96px square cover art; artist or show, and running time or date), a book (72px 2:3 cover; author and year), a profile (64px round avatar; @handle in Slate Muted under the name, then the bio). **On top**, cropped from the top between 1:1 and 2:1: a video ("channel · length") and an event (its start, in the event's own time zone, above the title, then venue and town). A **picture** linked straight to is shown whole, never cropped, at most 480px (70% of the window) tall, and the card is as wide as the picture so a tall one has no empty bands, with its name under it. On a post marked sensitive, a card with a picture is covered like the post's own pictures, and the composer offers **Mark as sensitive** once such a card shows. A shop that turns us away is named from its address ("Amani 32 HD LED TV"), and Amazon books are looked up by ISBN.

In a thread, the reply composer is the "Post your reply" bar, directly under the post in focus and above the replies: a 32px avatar, a one-line field and a Reply button that stays visible (disabled until there are words). Focusing the field reveals the recipient, attachment controls, audience, count and public-reply note. An empty editor collapses when focus moves away; written text and attachments keep it expanded. Choosing a reply's bubble moves the editor under that reply on desktop widths; on a phone the editor never leaves the fixed bar, which gains a "Replying to @handle" line above the field whenever the reply is to another reply, so the bar neither disappears nor jumps and the recipient is always in view (answering the post in focus shows the line only while the field is open, as before). On phones the bar is fixed above the bottom tabs (a 1px Hairline above it, on the ground, as wide as the 720px shell, below open menus) and the page keeps 76px beneath for it, so the replies scroll under it wherever the reader is. Open, it stops below the 64px top bar and scrolls inside itself (its field is capped at 40% of the window height, and the public-reply note is dropped in a window under 520px tall); it is left out of print. The page ends beneath the last reply by room for an open bar (the same whether it is open or not, so opening it never moves the page under a tap), and scrolling something into view stops short of the bar, so links at the end of a list are never left under it. It relies on the same `env(safe-area-inset-bottom)` as the tabs, which is 0 until the page opts into `viewport-fit=cover`. Without JavaScript the Reply button is enabled so the form can be sent; with it, the button waits for words. A signed-out visitor sees "Sign in to reply" in the same place, a link to sign in. The field uses Inset Sage, an 8px radius, and a green border and halo on focus. The editor has no post-card frame. Image drafts stay below the field, and text remains 16px on phones.

### Conversation replies

**Reply context in lists.** A reply shown in the feed, a profile's Replies, search or a community says whom it answers, as X does: a compact preview of the parent sits above it (a 24px avatar, name, @handle and a one-line excerpt of at most 80 characters, in Slate Muted), a 2px Hairline Strong line runs from the preview's avatar to the reply's own (they share the 42px avatar column, so one centre), and under the reply's header "Replying to @handle" links to the parent post. When the reader cannot see the parent (deleted, taken down, by someone they blocked, were blocked by or muted, or by a member who has left) there is no preview, no line, no name and no excerpt, only "Replying to a post that is no longer available". The API supplies this, with the same eligibility as quoted posts; thread pages do not repeat it, since the conversation is on screen.

Published replies have their own compact card variant: a 32px avatar, name and time in a wrapping header, 8px content gaps, and the same divided, left-aligned action row as feed posts. Body text remains full width. The visible conversation root's author receives an "Author" label on every post of theirs: earlier posts above the focus, the focused post, and replies, including expanded branches and new replies. A hidden, deleted or truncated root never assigns that label to another person. Community context is shown on the focused post rather than repeated on every reply.

The Replies heading has one options menu containing Newest first, Oldest first, and the complete author-first ordering explanation. These controls stay hidden until requested. Branches still load only on demand, preserve their visibility checks, and keep the existing indentation limits. Repeated same-author recipient labels are omitted, while changed and unavailable parents retain their context links.

Post actions use 44px targets in a left-aligned row beneath a hairline divider. Gaps and control widths adapt to the available space, with sharing at the far edge. Compact replies keep bookmarking in Post options; standalone feed and focused cards retain its toolbar button. Long counts truncate visually while accessible labels retain the full count. The spacing and reading roles are tokens in `globals.css` (`--post-text-size`, `--post-text-leading`, `--post-meta-size`, `--reply-padding`, `--reply-gap`, `--touch-target`).

Returning members get the town-square introduction above the feed tabs: the "Made for us" eyebrow, the title and its one-line description. The public introduction keeps the welcome message and invitation.

### Calls and meetings (spec stub, not built)

Proposed in [ADR 0017](../../docs/adr/0017-calls-and-meetings.md); nothing exists yet, and it follows the direct-messages gate (verified adults who opted in). Existing tokens only. A pre-join screen comes before any browser permission prompt: who is calling, "Join with audio" (Primary) and "Join with video" (Secondary), a mic meter, device pickers, and a preview that never publishes. In a call at 320px, one large speaker tile, a strip of at most four tiles above a bottom bar of 44px buttons (mic, camera, share where the browser allows, people, end); the rest sit in a "People" sheet. Calls start audio-only with the camera off. Every button names its state ("Microphone, on"), joins and leaves go to a polite live region, and motion respects reduced-motion.

#### Gists (built: audio only, behind `features.gists`)

A Gist is a live audio room ([ADR 0017](../../docs/adr/0017-calls-and-meetings.md) section 4a). Existing tokens only; no new colours. When `GET /v1/me` says `features.gists` is false, nothing renders and `/gists/*` is the normal not-found page, as it is for a Gist the viewer may not see (the API answers every such refusal with the same 404).

- **Routes.** `/gists/[id]` (the room) and `/gists/new` (the same Start a Gist card as on Home). The page reads the Gist on the server, so a missing, hidden or removed Gist is a real 404. `apps/web/proxy.ts` runs on `/gists/*` only and rewrites any member without `features.gists` (and, with Gists off, anyone signed out) to a missing path, so they get the root not-found page with a real 404 and the same bytes as any missing URL. Signed out while Gists are on, every Gist address (`/gists/<uuid>`, real or not; `/gists/new` stays a 404) shows the same **Sign in to join this Gist** card in the account-page frame: eyebrow "Gists", one line on what a Gist is, a Primary 48px "Sign in" that comes back to the same address, and the invite-code footer from Sign in. Its link preview is "A Gist on HeyNaija" with the Gists picture and no title, host or live state, and it is not indexed. The room's tab title is the Gist's title, for members only. The page's own `notFound()` still covers a Gist the member may not see. Mid-session, a 404 from the API reloads the page and gets the same answer. Not indistinguishable: a member who is on the list can tell `/gists/new` from a missing page (it is theirs).
- **Start a Gist.** A Primary-button card above the composer on Home, for members with `features.gists` only: a one-line title field (16px, labelled "Gist title", 200 characters) and "Go live" (44px). A refusal ("You are already hosting a live Gist") shows in a Danger notice with `role="alert"`, and a host who is already live also gets "Return to your live Gist"; a member in a Gist gets "Return to the Gist you are in" from a tab-local memory.
- **Live now** (`app/ui/gists/live-now.tsx`). On Home, above Start a Gist, for members with `features.gists`: a card headed by the red live dot and "Live now", one 52px link per live Gist (its title, then "Hosted by …", the community, and the listener count, muted), newest first, at most 20. It lists only Gists the member may join (`GET /v1/gists/live` applies the same rules as opening one), shows nothing when none is live, and is fetched again every 30 seconds while the tab is visible. Not yet on community pages or profiles.
- **Scheduling a Gist** (`app/ui/gists/start-gist.tsx`, with `features.gistScheduling`). Start a Gist has **Who can listen** (a select: Everyone, or "Members of …" for each of the member's communities; shown only when they are in one) and **When** (Now / Later radios). **Later** adds a "Starts (Lagos time)" date-and-time field, as Trivia's form has, with "That is … where you are." when the device is in another zone, and the button reads "Schedule Gist". The limits are said under the field: 10 minutes to 30 days ahead; the API also allows 3 waiting per host.
- **A scheduled Gist's page** (`app/ui/gists/scheduled-gist.tsx`). In place of the room: "Starts Fri, 8 Jan, 7:00 pm" in Sage Strong (13px, bold; the reader's own zone), the title at Page title size, and "Hosted by" with the community. A member gets a 44px **Remind me** toggle (Bell icon, `aria-pressed`; **Reminder set** with BellRing once set, a secondary button) and **Report**, with a line on what the reminder does. The host gets how many asked for a reminder, **Start now** (Primary, Radio icon) from 15 minutes before, **Change time** (a sheet with the same Lagos field), **Copy link** and **Cancel Gist** (a sheet: what happens, a Danger "Cancel Gist" and "Keep it"); before the 15 minutes, a line says when they can start and that it ends by itself an hour after the time. The page asks for the Gist every 30 seconds while visible, and once it is live or ended the server draws the room or the ended card instead. An ended Gist that never started says "This Gist did not take place".
- **Coming up** (`app/ui/gists/coming-up.tsx`). On Home under Live now: "Coming up", then one row per scheduled Gist the member may open in the next 7 days (at most 5, soonest first): a 52px link (title, then "Fri, 8 Jan, 7:00 pm · Hosted by … · in …", muted) and a 44px **Remind me** / **Reminder set** toggle beside it, which drops below it on a narrow screen. Shows nothing when nothing is scheduled. Fetched when Home opens and when the tab is looked at again.
- **Before joining.** The room header (a red "Live" label with the Radio icon, the community link, the title at Page title size, "Hosted by", the listener count, "Room locked" when it is) is followed by a card: "Keep this screen open", the data-use hint (about 43 MB an hour, louder when the browser reports mobile data or Save-Data), and one Primary 48px "Join the Gist". Nothing plays, and no microphone prompt appears, before that tap. The audio library is fetched on that tap, as its own chunk.
- **Header.** A red dot and "Live" (static under reduced motion, a slow blink otherwise) with the time since the Gist started (a `timer`, not announced), the title at Page title size, "Hosted by" and the community, and a 44px "N listeners" button that opens the Listeners sheet. "Room locked" is a badge with a lock icon.
- **On stage.** A grid of tiles (`minmax(104px, 1fr)`: two across at 320px, three at 390px) with a 72px avatar, the name, and badges: Host or Co-host in Sage, Speaker, and "Muted" (an icon, the word, and a border) whenever the person's microphone is not live, read from LiveKit's published and muted state. Whoever is talking gets a 3px Forest Green ring that pulses softly (a static ring under reduced motion) and the word "Speaking"; state is never colour alone. A speaker whose connection LiveKit rates poor or lost gets a Danger-soft "Weak connection" badge with the Signal icon, so a listener knows a voice breaking up is that speaker's network. The member's own tile carries a level meter while their microphone is live. Listeners are a count, never a list; their sheet says only the host and co-hosts can see who is listening.
- **Screen readers.** The speaking ring is not announced continuously. A polite region says "Ada is speaking." when someone new starts, at most once every six seconds, up to two names, never for yourself; a second polite region carries role changes, mute and reconnect messages so the two never overwrite each other.
- **Control bar.** A sticky card above the phone tab bar, reachable with one thumb: for speakers a wide "Microphone" button (a fixed name with `aria-pressed`, and a visible On or Off), a 44px square settings button, and Leave; for listeners a wide Request to speak (Primary) or Cancel request, and Leave. At 320px it wraps so the main button takes its own row. "Tap to hear the Gist" appears above it when the browser blocks playback.
- **Microphone settings** (speakers; a sheet): an input picker (the choice is remembered in `localStorage`; if it is unplugged the default is used and the sheet says so, and it is picked up again when plugged back in) with a hint that wired earphones sound clearest and Bluetooth makes a microphone muffled, a live input level meter (of the cleaned-up sound once noise removal runs), and three switches, all on by default, each with a one-line hint: Noise suppression, Echo cancellation, Automatic volume. They are the browser's own processing, applied as capture constraints and, on a live microphone, by restarting the track. Noise suppression also runs RNNoise on the device where the room's audio is 48 kHz (`app/ui/gists/noise.ts`); a line under the switch says "Strong noise removal is on." or that the browser's own is all there is. Denied, no-device and busy cases each show what to do next, in a Danger notice with `role="alert"`; a headset pulled mid-talk mutes the member and says so. There are no voice effects: see ADR 0017 open question 20.
- **Earphones tip.** A speaker whose microphone is off sees a Sage notice with the Headphones icon, "Use earphones when you speak…", until they tap "Got it" or turn the microphone on; it is remembered in `localStorage`. A web page cannot send sound to the earpiece as a phone call does, so a loudspeaker echoes.
- **Connection** (everyone in the room; a sheet). A secondary "Connection" button (the Signal icon) beside the listener count opens it. It reads the browser's WebRTC statistics every two seconds while open: a verdict in plain words (good, fair, weak, with what to try), then the route (UDP, TCP or relay), round trip, sound lost, jitter and sound filled in, in a two-column list with tabular figures, a note when a TCP route makes the sound stall, and "Copy figures", one line for the Lagos measurement (`docs/deployment/livekit.md`). When the member's own connection is weak the room says so in a Sage notice with a "Details" button that opens the sheet.
- **Muting turns the microphone off completely**, not just silent: the capture is stopped so the browser's recording indicator goes off, and Unmute asks the browser for the microphone again. A Bluetooth headset may switch audio mode when that happens.
- **Sheets.** The Listeners and Microphone settings sheets use the native `<dialog>`: a bottom sheet on phones and a centred card from 640px, with a Pop shadow, the modal scrim, focus trapped and returned, Esc to close, and a 44px close button.
- **Report** (`app/ui/gists/report-gist.tsx`). Everyone in the room but the host gets a secondary "Report" button (the Flag icon) beside the listener count, while connected. It opens the "Report this Gist" sheet over the room, which keeps playing: the same reasons as reporting a post, an optional "What happened?", and Send. A muted line says moderators see what the Gist is, who hosts it and who is in it now, and that nothing is recorded. The thanks says the host and speakers are not told who reported it.
- **Host and co-host controls** sit in a card below the stage: the request queue (oldest first, "Let speak"), each speaker's Mute, "Make co-host" (host), "To listeners" and Remove, and, in the Listeners sheet, the list with "Invite to speak" and Remove, and for the host "Lock the room", "Turn requests off" and "End the Gist". Remove and End take two taps (the button becomes a Danger "Tap again to ...", and reverts after four seconds). Buttons carry the member's name for screen readers.
- **States.** Connecting ("Connecting… keep this screen open"), reconnecting (a Sage notice; the room asks the API for a fresh token each time), full and locked (Danger-free cards with "Try again" and "Back to Home"), ended ("This Gist has ended", with the peak audience), failed (Danger notice and "Try again"), a browser without WebRTC, "This Gist is open in another tab or device" with an explicit "Use it here" button (never an automatic rejoin: two tabs would otherwise knock each other out in a loop), and "You are no longer in this Gist" after a removal. Only a network drop reconnects on its own, with backoff and at most eight attempts. Leaving the page at any moment, even mid-connect, releases the connection, the wake lock and the member's presence (a keepalive `POST /leave` also fires on `pagehide`).
- **Following the room.** There is no realtime channel, so the room polls `GET /v1/gists/:id` every 4 seconds (plus `/requests` for hosts and co-hosts), backing off to 30 seconds on failure and pausing while the tab is hidden, with an immediate poll on return.
- **Announcements.** Two polite live regions (`sr-only`). One carries role changes and the member's own actions: "You are now a speaker. Tap the microphone to talk.", "You are now a listener. Your microphone is off.", "Microphone on.", "You are muted.", "Reconnecting.", "Reconnected.", "This Gist has ended.", and host actions. The other carries who started speaking ("Ada is speaking."), throttled to once every six seconds, new speakers only, never the member themselves; speaking is otherwise never announced continuously.
- **Phones.** The screen should stay on: the room asks for a screen wake lock where the browser allows it and sets Media Session metadata, and says "keep this screen open" in plain words, because a locked phone or another app can silence the page (ADR 0017 section 4b). It is not promised to work like X Gists in the background.
- **Without JavaScript.** A notice says Gists need JavaScript. It sits outside the streamed content, so it is visible when the rest of the page never loads.

### App icons

The favicon uses the approved white HN monogram on a rounded deep green (`#024822`) tile, with transparent outer corners. `public/brand/heynaija-mark.svg` is the vector source, traced from the approved preview. `node apps/web/scripts/generate-icons.cjs` regenerates the 16/32/48px browser ICO, 512px app icon, 180px Apple icon and 192/512px installable-app icons from it. The full HeyNaija wordmark remains unchanged.

### Link preview pictures

What a link shows in WhatsApp, X and the rest ([ADR 0044](../../docs/adr/0044-link-previews-like-x.md)): a 1200×630 JPEG drawn by `lib/preview-cards/cards.tsx`, in the light theme's colours whatever the reader's theme, Plus Jakarta Sans 400 and 700, the wordmark top right as the one bold element. A card sits on Sage Ground: Card White, a 2px Hairline border, radius 24 (a picture this size is read small, so the radius scales with it). A post's pictures fill the whole frame instead: one shown whole over a darkened blur of itself, 2 to 4 in the post's own grid with 8px Ink gaps; a video's frame carries a 144px Forest Green play mark with a White ring and its length in a White chip top left; the author's photo and name sit in a White chip bottom right. A post with no pictures is its words, 36 to 60px by length, under the author's 176px photo, name and "@handle · date", with chips for "Replying to @x", "Update 2 of 5" or the community, then its poll's bars, quoted post or link card. A profile and a community have a 230px photo (round for a member, radius 24 for a community) beside the name, counts and bio. A site page has its eyebrow chip, its title at 60px and one line. A post with a moderator's label (ADR 0049) gets an 84px band with the Shield in Forest Green and the label's title at 32px 700: across the foot of a picture post in Card White, with the author chip moved above it; inside a words card, in Sage Ground with a 16px radius, under everything else, the words taking less room. Never drawn: anything from the address, and anything of a post a signed-out visitor may not see.

### Discovery and account pages

Communities use small subject glyphs in sage tiles rather than member-style initials: a laptop for Tech & Careers, a location pin for cities, a graduation cap for Universities and a film icon for Entertainment. A community whose moderators have uploaded a photo shows it instead, in the same tile: square, cropped to cover, 38px or 52px like the icon tile, from 96px and 256px WebP files the browser chooses between for the screen, loaded at once only in a community's own header, with a 1px Line border and the tile's own corner radius, and an empty alt text because the community name is always printed beside it. Moderators of that community, and site moderators, see a secondary small "Add a community photo" or "Change community photo" button and a ghost "Remove photo" button under the header, with a status line that is announced while it works and an error line that is an alert. This control needs JavaScript; everyone else sees the photo or the icon without it. The right rail gives each community a clear name, count and join action; trending conversations and the honest coming-soon Treasury preview remain quieter supporting cards.

Shared page introductions use an eyebrow, title and short description. Directory cards, grouped search results, notification cards and settings sections follow the same surface system. Profile and community headers let actions wrap beside long names, and empty states explain what happens next without inventing activity.

Account entry pages use a separate layout: the approved wordmark and an Explore link above a desktop welcome column and a form card. The desktop form column is capped at 440px; the welcome column disappears below 1024px so the form leads on phones. Settings stays inside the main shell with separate sections for photo, public profile, appearance and account access.

### Data use and held media

Settings has a "Data use" section (below Appearance): the existing segmented control, three buttons that submit a plain form, so it works without JavaScript: **Automatic** (follows the browser's `Save-Data` hint, the default), **Save data** and **Always load**. The pressed one uses the same accent-soft fill as the theme switch. Helper text in the field-hint style says what Save data does and that the choice is kept on this device only (a year-long cookie, `hn_data`, so the server can leave media out of the page).

When data is being saved, post pictures and GIFs render as a **held-media placeholder** in the picture's own frame (same grid, aspect ratio and radius): Inset Sage fill, no border of its own, the label "Tap to load image" (or "GIF") in 13.5px 600 Forest Green text, and the picture's description beneath in 12px Slate Muted, clamped to two lines. The whole tile is the target (at least 96px tall, so at least 44px); its accessible name starts with the visible words, "Tap to load image 1 of 1: description". Tapping it loads that one picture at the small size; without JavaScript it is a link to that small file. Link-card pictures are left out (the card keeps its host, title and text); a quoted post's pictures become one line, "N images not loaded. Open the post to load." A GIF never plays by itself while saving data: tapping its placeholder loads it and it plays (its first frame and a play button if the device asks for less motion), and in the full-screen viewer GIFs start paused. Avatars still load; they are small and identify people.

### Video player

A video post shows its poster first, with a dark pill bottom left ("0:47" beside a play icon); nothing plays until it is tapped, and while data is being saved nothing loads either ("Tap to load video, 0:47, about 1.2 MB"). Tapped, it plays in the post's own frame under HeyNaija's controls (`app/ui/video-player.tsx`), which the composer's preview uses too. They are dark over the picture in both themes, as the image viewer is: the scrim tokens, with a gradient behind the bar that belongs to the picture (a click there is a click on the video).

- **Bar:** Play or Pause, the time ("0:12 / 0:47", 12px tabular figures), the seek bar, Mute and Full screen, every button 44px. The seek bar is a 4px track in a 24px target, played in Forest Green, loaded lighter, the rest faint, with a light 14px thumb. Below 420px wide the seek bar takes a row of its own above the buttons.
- **Middle button:** a 56px rounded square (48px in a player under 300px wide) that plays and pauses, the target for a thumb; screen readers and the keyboard use the bar's. With a mouse it shows only while paused, and a click on the picture plays or pauses.
- **Fading:** while it plays the controls fade after 2.5 seconds and come back on a tap, a pointer move or a key; they stay while it is paused, while the mouse is on them and while the keyboard is in them. A tap on the picture shows them, or hides them while it plays.
- **Keys** (from any of its controls): Space or K plays and pauses, the arrows seek 5 seconds, M mutes, F goes full screen. What a key did is said in a polite live region ("Paused", "Muted", "0:15 of 0:47"), except the seek bar's own arrows, which the slider says itself; nothing else is announced.
- **Focus:** a light ring between two dark ones, so it shows on any picture.
- **States:** a waiting ring while more of it arrives (still under reduced motion), and "This video could not be played." when it cannot be. When a post's video ends, its poster comes back, with focus on it if the player had it.
- **Full screen** is the player itself, controls and all; iPhone Safari allows only Apple's own player, which it gets.

### Direct messages (spec, not built)

Proposed in [ADR 0016](../../docs/adr/0016-direct-messages.md); nothing here exists yet. Only tokens above are used: no new colours, radii or shadows. Depth is the 1px Hairline border. DMs are opt-in and only for age-verified adults who turned them on; everyone else sees none of this surface except the Settings entry and the verification prompt below.

**Routes.** `/messages` (inbox), `/messages/:id` (thread), `/messages?tab=requests`, and the Settings section "Messages". A "Messages" item appears in the sidebar only when the member is eligible and opted in (`messages.enabled` from `GET /v1/me`). The bottom bar is full at five tabs, so on phones Messages is an envelope icon beside search in the top bar (44px target, Forest Green unread dot) and an item in the account menu.

**Settings: turning DMs on.** A card "Messages" in Settings, one row: a switch labelled "Allow direct messages" (off by default), helper text 13px Slate Muted: "Only people who have verified their age (18+) can message each other. You can turn this off at any time." When on, a second row "Who can message you": radio "People I follow, and requests from other verified adults" (default) or "Only people I follow". Turning the switch off stops delivery and hides the Messages item; existing conversations are kept and come back if you turn it on again.
- **Not verified (unverified, under 18 or unknown age):** the switch is disabled, and the card shows an Inset Sage notice in place of the second row: "Verify your age to use messages." with a Primary "Verify your age" button that starts the age check (flow decided in the age-verification work, not here) and a link "Why?" to a short explanation: "Messages are only for adults whose age we have checked, to keep everyone safe." The copy never says the member is a minor; an under-18 account would see the same wording once such accounts exist.
- **Verified:** the switch works.
- **Verification lapsed or expired:** the switch stays as chosen but the card shows the same notice with "Your age check has expired. Verify again to restore your messages." The Messages item and inbox are hidden meanwhile.
- The same prompt (a single card with the "Verify your age" button) appears at `/messages` for an unverified member who opens the URL directly, with no inbox behind it.

**Message button on profiles.** Shown only when both the viewer and the profile owner are verified and opted in, and neither blocks the other. In every other case there is **no button and no explanation** on another member's profile: nothing may reveal that person's age check or opt-in, so a profile of someone who has not opted in looks exactly like a profile of someone who cannot be messaged. A viewer who is not eligible themselves also sees no button; they learn about the requirement only in Settings and at `/messages`.

**Desktop (1024px and up): two panes.** The right rail is dropped on `/messages`, so the two panes use the full width of the shell. Both are cards, 12px corners, Hairline border, 14px apart.
- Left pane, 360px: heading "Messages" (Title) with a "New message" icon button (Secondary, 40px); tabs **Messages** and **Requests** (feed-tab styling: 13px, active Deep Forest with a 2px Forest Green underline; Requests shows a count chip when non-zero); a search field "Search messages" (names in your conversations only, Field style, 46px); the conversation list, scrolling on its own.
- Right pane, fluid: thread header, message list, composer. Sticky header (avatar 32px, name 600/14px, handle in Slate Muted 12px, an options menu with Mute, Block, Report, Delete conversation); the list scrolls; the composer is pinned to the bottom of the pane. Before a choice the right pane is an Inset Sage fill with the empty-state text.
- Both panes are as tall as the window less the 80px header; each scrolls independently; the page itself does not.

**Phone (under 1024px, tested at 320px): list to thread.** One pane at a time inside the 720px shell, 12px gutters below 420px.
- `/messages` shows the tabs and the list full width. Tapping a row goes to `/messages/:id`; the thread replaces the list, the bottom bar is hidden in the thread so the composer owns the bottom, and the top bar shows a back arrow (44px), avatar, name and the options menu. Back returns to the list at the same scroll position.
- At 320px: name and last message truncate with an ellipsis, one line each; the time never wraps; bubbles are at most 85% of the pane; the composer field shrinks beside a 44px Send button.
- The composer sits above the on-screen keyboard (visual viewport) and the device safe-area inset.

**Conversation row** (64px tall, 12px 14px padding, hairline divider between rows, no nested card): 40px avatar; name 600/14px Ink, one line; last message 13px Slate Muted, one line, prefixed "You: " when the member sent it; time 12px Slate Muted at the top right ("now", "5m", "2h", "Tue", "12 Oct"). **Unread:** a 10px Forest Green dot at the right of the last-message line, with the name and last message in weight 600 and Ink; the dot is never the only cue (the row's accessible name includes "unread"). The selected row on desktop uses Sage Wash with a Deep Forest name (the nav-item-active treatment). Hover is Inset Sage. A muted conversation shows a small bell-off glyph in Slate Faint (decorative; the accessible name says "muted").

**Thread.**
- Bubbles: 12px corners (the card radius; one shape, no tail), at most 75% wide on desktop and 85% on phones, 15px/1.6 body, 8px 12px padding, long words break. **Sent** (right-aligned): Forest Green fill, On Green text (4.8:1). **Received** (left-aligned): Inset Sage fill, Ink text, Hairline border. In the dark theme the build must pick sent and received pairings from the dark tokens (green-dark, inset-dark, ink-dark) that meet 4.5:1 and record them in `globals.css`.
- Grouping: consecutive messages from one person within 5 minutes form a group, 2px apart, with 8px between groups. Only the last bubble of a group shows its time (12px Slate Muted) beneath it. A centred day separator ("Today", "Tue 28 Oct") in the label type starts each day. A 24px avatar sits beside the last received bubble in a group.
- Under the member's last sent bubble only: "Sending…", "Sent" or "Not sent". No read receipts are shown.
- A deleted message shows "This message was deleted" in Slate Muted body-small inside a Hairline outlined bubble; a moderator removal says "Removed by a moderator".
- Older messages load on scrolling to the top, with a "Load earlier messages" button as the keyboard and screen-reader route.

**Composer** (pinned): an Inset Sage multi-line field, 8px radius, 16px text (no iOS zoom), growing from one line to five and then scrolling. Send is a 40px primary button; at 320px it collapses to an icon with the accessible name "Send message". On desktop Enter sends and Shift+Enter adds a newline; on phones Enter adds a newline and only the button sends. A count appears from 1,800 of 2,000 characters ("120 left", "12 over"), as in the post composer. It is replaced by a notice when sending is not allowed (see states).

**New message dialog.** Opened from "New message": a modal card with Pop shadow, focus trapped. A search field (`role="combobox"`) with a listbox of results (avatar, name, handle) that lists only members who are verified and opted in and not blocked; a minimum of two characters; a Next button enabled once one is chosen. Choosing someone you follow opens an empty thread; someone you do not follow opens an empty thread with "They will see this as a request." On phones it is a full-screen sheet. Escape closes it and returns focus to the New message button. If nobody matches: "No one found. People appear here only if they have turned on messages." (this tells the searcher nothing about a particular person).

**Message requests tab.** Request rows are the same row with a "Request" chip (Sage Wash, Deep Forest). Opening one shows the message and, in place of the composer, a card line "[Name] wants to message you. They can't see if you've read it." with three buttons: Accept (primary), Decline (secondary), Block and report (danger). Accepting moves the thread to Messages and shows the composer. Declining removes it without telling the sender. Requests show only a quiet count chip, never a louder badge or a push naming the sender.

**States.**
- **Empty inbox:** a Slate Faint envelope glyph, "No messages yet", the line "Message someone you follow, or wait for a request." and the New message button. **Empty requests:** "No requests." **Empty thread:** "Say hello to [name]."
- **Loading:** three skeleton rows in Inset Sage, no shimmer (low-end devices; also honours `prefers-reduced-motion`).
- **Unread:** as above; the read marker moves when the latest message is in view.
- **Request waiting (sender side):** after the first message the composer is replaced by "Waiting for [name] to accept. You can send more after they do."
- **Blocked, unavailable or ineligible (either side):** an Inset Sage notice in place of the composer: "You can't send messages to this person." It does not say who blocked whom, whether the other person is unverified or whether they turned messages off. The thread stays readable.
- **Your own age check lapsed:** the inbox is replaced by the Settings verification card described above.
- **Send failure and retry:** the bubble stays with an Alarm Red border and beneath it "Not sent" with Retry and Delete (Ghost, 44px). Retry reuses the same `clientId`, so it cannot duplicate. Offline, the composer stays usable with the notice "Offline. Messages will send when you are back"; unsent messages are kept for the session only.
- **Rate limited:** a notice "You're sending messages too fast. Try again in a minute." (Alarm Wash, Alarm Red text) with Send disabled.
- **Mute, block, report:** from the options menu. Mute: no toast, the header shows the bell-off glyph and the item flips to Unmute. Block: a confirm dialog ("They won't be able to message you. The conversation is removed from your inbox."), then back to the list. Report: a dialog with the reasons and optional details, then "Thanks. A moderator will review this message and the ones around it."

**Accessibility.**
- Landmarks: the inbox is a `ul` labelled "Conversations"; the thread is `main` with a heading (the person's name) and the message list as `role="log"` labelled "Messages with [name]". `role="log"` is implicitly polite, so a new incoming message is announced once as "[name]: [text]"; the member's own sent messages are not re-announced. Sending-state changes use `role="status"`; failures use `role="alert"`.
- Focus order on desktop: sidebar, Messages heading and New message, tabs, search, list (one tab stop; arrow keys move between rows; Enter opens), thread header and menu, message list (focusable for scrolling), composer, Send. Opening a thread moves focus to the composer on desktop and to the thread heading on phones. Back returns focus to the row that was opened.
- Keyboard: Enter sends on desktop, Shift+Enter adds a newline, Escape closes menus, dialogs and the new-message sheet.
- Tabs follow the ARIA tabs pattern (arrow keys, `aria-selected`); the count is part of the tab name ("Requests, 3").
- Every icon-only control has an accessible name; targets are at least 44px; focus is the standard 2px Forest Green outline.
- Colour is never the only signal: unread has weight and the word "unread" in the accessible name; failure has text and a border; sent and received differ by side and by visually hidden prefixes ("You said", "[name] said").
- 200% text zoom must not clip the composer or hide Send; `prefers-reduced-motion` removes the scroll-to-bottom animation.
- Timestamps use `<time datetime>` with the full date as the title.

**Performance.** No images in v1, so a thread is text only and the only images are avatars. Polling cadence is in the ADR (5 seconds in an open visible thread, 30 seconds in the inbox). No additional fonts.

## Do's and Don'ts

### Do:

- **Do** put standalone content and forms in cards: white, 12px corners, 1px Hairline border, no shadow. Replies use the compact inline field treatment.
- **Do** keep the ground Sage Ground and let sticky bars use that same quiet ground.
- **Do** use Forest Green only for actions, the current location and links.
- **Do** keep 14px between feed cards, with 20px mobile gutters and 12px gutters below 420px.
- **Do** step hierarchy through weight (400–700) before size.
- **Do** keep text at 4.5:1 or better: Slate Muted for metadata, never Slate Faint.

### Don't:

- **Don't** reintroduce a framing white sheet or rules between columns.
- **Don't** add gradients, a second accent colour, or colours borrowed from AI-tool branding.
- **Don't** compete with the wordmark: no other display type, illustration-heavy panels or dark slabs in the rail.
- **Don't** nest cards inside cards; inside a card, use Inset Sage fills or hairline dividers.
- **Don't** round anything but avatars fully, or use radii outside 6, 8 and 12px.
- **Don't** add shadows to cards; strengthen the border instead.
