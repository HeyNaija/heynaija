# Feature flags

Flags switch product behaviour on and off while the app runs, with no deploy and no
restart. They are defined in code, overridden in the database, and read by the API.

## How a flag is decided

For one flag and one viewer, first match wins:

1. **Allow-list.** If the flag lists members, it is on for those members only and off
   for everyone else, signed out included, whatever the rest says.
2. **Override.** An admin set it on or off for everyone.
3. **Default** from the registry for this deployment's `APP_ENV`.

A key the registry does not know is ignored wherever it turns up (a stray database
row, a request), so the database can never add behaviour.

## Environments

`APP_ENV` is `development`, `staging` or `production`. Unset or empty means
**production**. Development scripts (`pnpm dev:api`, the API's `start`) default it to
`development`; the staging server sets `staging` in `infra/deploy/.env`; the template
(`.env.example`) says `production` on purpose, so an unedited copy cannot switch on
unlaunched features.

Policy:

- **Staging and development have every flag on.**
- **Production is on for what is already live there**: the feature's code is in `main`,
  which deploys to production on every push. Merging the flag system changes nothing in
  production. The registry test keeps a `LIVE_IN_MAIN` table of exactly this, so any
  change to a production default is a visible diff in review.
- **Production is off for a feature whose code is not in `main` yet.** An admin turns it
  on at runtime when the team decides to launch.
- Switching a live feature off is an admin action, never a default.

## Adding a flag

1. Add it to `FLAGS` in `apps/api/src/flags/registry.ts`: a camelCase key, a
   description, the owning area and `defaults` for all three environments. Staging and
   development are `true`; production is `false` unless the feature's code is already in
   `main`. Add the key to `LIVE_IN_MAIN` in `feature-flags.test.ts` with the same value.
2. Gate the behaviour, keeping the default behaviour identical to before:
   - a route: `@UseGuards(SessionGuard, FeatureGuard)` and `@Feature('key')` (404 while
     off; list `FeatureGuard` after the session guard so the viewer is known);
   - code: inject `FeatureFlags` and `await flags.isEnabled('key', memberId)`;
   - the web app: read `me.features.key` from `/v1/me`.
3. Gate creation, not existing data. Turning a flag off must never strand or hide data
   that was made while it was on, so an off flag stops new use and leaves what exists.
4. Add a test next to the change. Nothing else is needed: the table, `/v1/me` and the
   admin page pick the new key up.

Switches that guard against work that is not allowed yet (`NIN_VERIFICATION_ENABLED`
and the other locked-off settings in `apps/api/src/env.ts`) are deliberately not flags:
they cannot be turned on from the database, only by building the feature and changing
the code in review.

## `giphyGifs`

Off in production, on in staging and development. Gates creating a post with a GIF from
any provider (the API refuses `gif` with `feature_unavailable`; the web hides the search from
`me.features.giphyGifs`). The name is from when GIPHY was the only provider; it was kept
because flag overrides are stored by name. It is the master switch: which provider's search a
member gets is up to `gifSearchGiphy` and `gifSearchKlipy` (below). Posts with a GIF keep
showing while it is off. These GIFs are not scanned by us and members' browsers contact the
provider: [safety/gifs.md](safety/gifs.md), [deployment/gifs.md](deployment/gifs.md).

## `gifSearchGiphy` and `gifSearchKlipy`

Off in production, on in staging and development. With `giphyGifs` on, each offers its
provider's search in the post box, and lets a new post name that provider (the API refuses a
GIF from a provider whose flag is off for the member, with `feature_unavailable`). With both
on, the search has a tab for each, GIPHY's first; turn one off to offer only the other. An
allow-list tries a provider with some members first. The web server also needs the provider's
key (`GIPHY_API_KEY`, `KLIPY_API_KEY`): on without a key means no search for it. GIFs already
posted keep showing whatever these say (a KLIPY GIF as long as the web server has KLIPY's
key). Each provider's flag is named in `apps/api/src/gifs/registry.ts` and
`apps/web/lib/gif/settings.ts`, which a test keeps equal.

## Flags with a code rule on top: `videoPosts`

`videoPosts` (off in production, on in staging and development) is also gated in code,
which an admin cannot flip: it is effective only when the flag is on **and** (an
upload scanner other than `NoScanner` is bound **or** `APP_ENV` is not `production`).
Every video route (`/v1/me/videos/...`) answers the same 404 as a route that does not
exist when it is not effective, signed in or not, and `/v1/me` reports
`features.videoPosts` as the effective value. See `docs/safety/video-scanning.md`.
On top of that, only an adult by stated age may post one (ADR 0019 section 4.6):
the upload and the post refuse anyone else, and `/v1/me` reports `videoPosts` off
for them.

## Flags with a code rule on top: `gists`

`gists` (off in production, on in staging and development) replaced the env switches
`CALLS_ENABLED`, `CALLS_GISTS_ENABLED` and `CALLS_MEMBERS` on 3 November 2026; the
handle list became the flag's allow-list, set from the admin page. Its code is in
`main`, but production's default is off, so `LIVE_IN_MAIN` says `false`: an admin
turns it on there, for everyone or for a list.

One rule in code (`gistsAccess` in `apps/api/src/gists/gists-enabled.guard.ts`) sits
on top of it, and an admin cannot flip it:

- **No LiveKit, no Gists.** Without the `LIVEKIT_*` settings Gists are off whatever
  the flag says.

Until 10 November 2026 there was a second: in production only an allow-list opened
Gists, and "on for everyone" opened them to nobody (ADR 0017's temporary gate). The
owner dropped it that day: the stage has its age rule (a stated adult age, below) and
the beta takes adults only, so the flag now means the same in every environment.

For a member Gists are not open to, every `/v1/gists` route answers the 404 of a
route that does not exist. A signed-out caller is let on to the sign-in 401 while
Gists are open to anyone, so a shared Gist link asks them to sign in. `/v1/me` reports
`features.gists` as the effective value, and every eligibility check in the Gists
service reads the flag again (once per request, so the checks stay synchronous).
The flag opens Gists to listen to; hosting and speaking also need an adult by
stated age (ADR 0020), which `/v1/me` reports as `gistStage`.
LiveKit's webhook and the once-a-minute reconcile run while LiveKit is configured,
whatever the flag says: turning `gists` off, or taking a member off its list, takes
people out of Gists already live within a minute, and the empty rooms then end.

The `GISTS_*` numbers (co-host, speaker and listener caps) are limits, not switches,
and stay in the env.

## `gistReplies`

`gistReplies` (off in production, on in staging and development) gates writing a reply in
a Gist's comment section (ADR 0017). It only has an effect where `gists` is on: every
`/v1/gists` route is behind the `gists` rules above first. Off stops new replies and
leaves the existing ones readable; deleting your own reply, liking and unliking one, and
the host's hiding, keep working. `/v1/me` reports it in `features.gistReplies`.

Rollback. Turning the flag off does not hide replies that exist. Rolling the API back to a
release before migration 0037 does worse: its queries only know `reply_parent_id is null`, so
a Gist's replies would show in feeds, search, profiles and `/p/:id`. Production is shielded
while the flag is off. Before rolling back past 0037 on an environment that has Gist replies,
soft-hide them (`update posts set removed_at = now() where gist_id is not null`) or accept
that they appear. Do not give them a sentinel `reply_parent_id`.

## `gistScheduling`

`gistScheduling` (off in production, on in staging and development) gates scheduling a
Gist for later (ADR 0017, "Scheduling"): **Later** on Start a Gist, and `scheduledFor` on
`POST /v1/gists`. Like `gistReplies`, it only has an effect where `gists` is on. `/v1/me`
reports it in `features.gistScheduling`.

Off stops new scheduling only. Gists already scheduled keep their pages, reminders and
**Coming up**, and their hosts can still start, move and cancel them; the job still ends
one that is not started within an hour.

Keep it off in production until the apps that understand a scheduled Gist (1.3.0) are
out on both stores. Older apps treat every status but `ended` as live: a scheduled Gist
opened from a link would show "LIVE" and a Join that fails. After the release, an old app
meets a scheduled Gist only through a shared link.

## `adultLabels`

`adultLabels` (off in production, on in staging and development) gates marking posts
sensitive (ADR 0020, the 18+ label): the "Mark as sensitive" switch under attached media
in the composer, the item in a post's menu, the Settings switch that marks everything a
member posts, the moderators' "Mark sensitive" decision and the report reason "Sensitive,
but not marked sensitive". `/v1/me` reports it in `features.adultLabels`.

It gates making marks only. Enforcement never reads it: a post already marked is kept from
signed-out visitors, members with no date of birth and anyone under 18 whatever the flag
says, and adults keep its media covered unless they chose otherwise. Taking your own mark
off, and a moderator taking theirs off, always work.

Rollback. A release before migration 0039 does not know `posts.adult_label` and would show
marked posts to everyone. Before rolling back past 0039 on an environment with marked posts,
take them down (`update posts set removed_at = now() where adult_label is not null`) and
restore them afterwards, or accept that they show.

## `inviteOnly`

`inviteOnly` (on by default everywhere, production included) makes joining need an invite
code, as HeyNaija always had until December 2026
([ADR 0033](adr/0033-switchable-invite-only-signup.md)). The owner turned it off in
production on 4 December 2026, for now. It is the one
flag that holds a restriction rather than a feature, so it is turned **off** to launch
something: open sign-up. It is read for everyone, not per member, because the person
joining is not a member yet. A list of members counts as on, so a list never opens joining
by accident.

Off:

- `/join` and the apps ask for no code (`GET /v1/signup/age` says `needsInvite: false`).
  The age question and the handle checks stay.
- The registration webhook does not check the code. A code that comes with the signup
  (from an invite link) is still spent if it has a use left, so its note still says where
  people came from.
- The session guard lets in an account that joined without an invite.
- `POST /v1/invites/check` says any code is usable, so apps already on phones, which ask
  for a code first, still let people through.

Turning it back on stops new joins without a code. Members who joined while it was off
keep their accounts. Before turning it off in production, check the email limits and the
sign-in rate limit (ADR 0033, "Before turning it off").

## Flipping a flag

Site moderators (the site-wide role) use **Moderation, Feature flags** in the web app,
or the API:

```
GET /v1/admin/flags
PUT /v1/admin/flags/:key    {"enabled": true | false | null, "handles": ["ada"]}
```

`enabled: null` with no handles follows the default again; handles with `enabled: null`
is an allow-list; handles together with `true` or `false` is refused. Writes are
rate limited and every one is audited in `feature_flag_changes` (who, the override
before, the override after), in the same transaction as the change. The page shows the
latest changes. There is no separate "recent sign-in" check: admin writes elsewhere in
the API (moderation) rely on the session alone, and so do these.

Allow-lists and the log hold member ids (resolved from handles when saved), so a
later handle change does not break them; the page shows each member's handle as it is
now. An erased account cannot be listed.

## Erasing an account

When an account is erased ([ADR 0016](adr/0016-account-deletion.md)) the erase takes it
off every allow-list, in the same transaction. A list that held only that member was on
for nobody else, so the flag is switched off for everyone instead of falling back to its
default, which may be on. Each of these changes is in the log with no admin named
("Erasing an account changed …"). Changes the member made as a site moderator stay in
the log, which shows them as the tombstone (`deleted-…`): the log never stores a handle.

## Reading, caching and failure

Each API process keeps what it read for **5 seconds** (`FLAG_CACHE_TTL_MS`); concurrent
callers share one read. A change made through a process is seen by that process at
once; every other instance sees it within the TTL plus one read, so **a flip takes
effect everywhere in about 5 to 6 seconds**. Run the web app and e2e tests with this
in mind: after flipping a flag from another process, wait a few seconds.

**Fail closed.** If the database cannot be read, the last good values keep answering.
If there never was a good read, the **production** defaults answer (never staging's)
until a read works. Failures are logged and retried once per TTL.

## `communityAnnouncements`

`communityAnnouncements` (off in production, on in staging and development) gates a
community's moderator notifying every member of a new post in it (ADR 0029): `announce`
on `POST /v1/posts` answers `feature_unavailable` while it is off. Communities report
`viewerCanAnnounce`, `nextAnnouncementAt` and `viewerGetsAnnouncements` as "no" for a
viewer the flag is off for, so the composer's switch and the bell on a community's page
are not shown; the web and the apps read those, not the flag. The box for them in
Settings does read `features.communityAnnouncements`, and is left out while it is off,
keeping its setting (`settingsFor`). Turning a community's
announcements back on (`PUT /v1/communities/:slug/announcements`) is a 404 while it is
off; turning them off always works. Off stops new announcements and leaves the ones
already sent in members' notifications.

## `keke` and `kekeDeepSeek`

Keke, the help bot (ADR 0030). `keke` (off in production, on in staging and
development) decides whose mentions of @keke are answered: read for the member who
asked, so a list keeps it to named members while it is tried out. It also needs
`ANTHROPIC_API_KEY` or `OPENROUTER_API_KEY` on the server; with neither, nothing is
queued and the flag does nothing. `kekeDeepSeek` (the same defaults) picks the model
for the member who asked: off is Claude Haiku 5.5, on is DeepSeek V4.1 Flash, which
needs `OPENROUTER_API_KEY` (without it Haiku answers). On for a list, those members'
questions go to DeepSeek and everyone else's to Haiku, and /mod shows how each did.
Because staging follows the all-on rule, DeepSeek answers there until `kekeDeepSeek`
is turned off for it. /about/keke and /privacy read the same flags through
`GET /v1/keke/about`: `live` is on for everyone, `inUse` is on for anyone at all.
Turning `keke` off stops new answers; those already posted stay.

`kekeNews` (the same defaults) turns on Keke's daily news: the hourly read of the
outlets' feeds, the 05:30 draft and the 08:00 post in Naija Today. It is read for
everyone, not per member, as the news is one public post. Off, nothing is read or
drafted, and an approved draft is not posted. The daily notice also needs
`communityAnnouncements`; without it the news is posted with no notice.

`kekeNewsAutoPost` (the same defaults) decides what happens to a draft nobody has
approved or skipped by 08:00. On: it is posted as Keke wrote it, with a line saying
an AI wrote it and AI can make mistakes, and the moderators' morning notice says it
will be (`ready`). Off: it is missed and nothing is posted. Either way a moderator
can edit, approve or skip it on /mod until 08:00. It is read for everyone, not per
member, and does nothing while `kekeNews` is off.

`electionGuide` (the same defaults) turns on the 2027 election guide. It is read for
everyone, not per member. On: the public page `/election` is shown, Keke reads it with
its other pages and answers election questions from it, and the 08:00 post in Naija
Today ends with one fixed line linking to it, until 13 February 2027. Off: the page
answers "not found", Keke neither reads nor lists it, and the line is left out. The
website asks `GET /v1/keke/guides`. Keke rereads its pages once an hour, so it follows
a change within the hour. Read the page against INEC's own pages before turning this
on in production.

`kekeSources` (the same defaults) lets Keke answer a question about the law by quoting
a source (ADR 0032): today the Constitution, section by section. It needs `keke` too. It
is read per member for answers: on for a member, their question first goes to a small
step that says where its answer would be found, and one about the law is answered with a
passage the code has checked is in the section named, the section's name and a link to
its page. Off for a member, Keke answers from HeyNaija's pages alone, in one call, as
before. The public pages `/sources`, `/sources/constitution` and one for each section are
there while the flag is on for anyone at all (a list of handles counts); otherwise they
answer "not found". Turn it on in production only once a person has checked the copy of
the Constitution and `checked` is set in `apps/api/src/keke/sources/constitution.json`.

`kekeElectoralAct` and `kekeHistory` (on in development and staging, off in production) each
add one more source: the Electoral Act 2026, and the history chapter of *Nigeria: A Country
Study* (1991). Both need `keke` and `kekeSources` too. Each is read per member for answers,
and its pages under `/sources` are there while it is on for anyone at all. Off: Keke is not
shown that source, its pages answer "not found", and `/sources` and /about/keke leave it out.
Turn each on in production only once a person has checked its copy and `checked` is set in
its file (`electoral-act-2026.json`, `country-study.json`).

`kekeThreads` (on in development and staging, off in production) lets Keke read the public
conversation it is mentioned in, to explain it or sum it up (ADR 0060). It needs `keke`, not
`kekeSources`, and is read per member for answers. While it is on for anyone at all,
/about/keke and the privacy policy say what is read and sent, and the notice on /governance
says it has started. Off: Keke is sent only the post that mentions it and the one above, and
the notice says it has not started. The privacy policy promises notice before a change, so
turn it on in production only once that notice has been up there, and change the policy's
`updated` date in the same release.

## `promiseBook`

The Promise Book (ADR 0048): a shelf of leader pages, `/promises`, one page per past
president at `/promises/<leader>`, the military handover table at `/promises/military`,
and the method page `/about/promises`. Off in production, on in staging and development.

- **The pages** read it for everyone, not per member, through the public
  `GET /v1/promise-book`. Off, or the API down: every page is a real 404 (the web
  proxy asks before a page streams, as for Gists) and none is in the sitemap. On: a page shows only if two people have checked it (`checked` in
  `apps/web/content/promise-book.json`), except outside production, where drafts show
  with a "Draft, not checked" notice so the checkers can read them.
- **Keke** reads `/about/promises` while it is on for everyone, as a page about HeyNaija
  (`FLAGGED_PAGES`), not a guide. It never reads the leader pages. It follows a change
  within the hour.
- **The Promise Book section on `/mod`** is read per member: site moderators the flag is
  on for post entries and updates as @promisebook there, and close or open replies on
  every Promise Book post. The `/v1/moderation/promise-book` routes answer 404 to anyone
  else who is a site moderator, and 403 to anyone who is not.
- **To launch:** put the site moderators who will post on the flag's list of handles.
  The pages stay hidden while they post the first entries. Put each entry's post ID in
  the data file by pull request, then turn the flag on for everyone. The posts are
  public once made, and their badge links the method page, so post them shortly before.

Turning it off hides the pages and the section at once. Posts already made stay on
@promisebook's profile and in feeds.

## `trivia`

Trivia, the Games section's live quiz rounds (ADR 0028, phase 7). `trivia` (off in
production, on in staging and development) is read for the member on every
`/v1/games/trivia` route, after `games`: off, they answer 404 and Trivia is left out
of `/v1/games`, so its tile is not shown. It is the game's `flag` in its manifest.
The `trivia-tick` job (judging questions nobody is watching, ending idle rounds and
publishing results) runs while it is on for anyone at all. Turning it off stops new
answers and hosting; rounds already published stay, and a round that was live stops
where it was until it is turned back on.

## `findYourSet`

Find your set (ADR 0050, 0051): the list of schools members add themselves, search by
place, year and name, each member's own schools, and the people from their set and years.
Off in production, on in staging and development, until the apps have its screens.

- **Read per member** on every `/v1/schools` and `/v1/me/schools` route, before sign-in
  is checked: off for the member answers 404, as if the route were not there; off for
  everyone answers 404 signed out too.
- **`/v1/me`** reports `features.findYourSet` as on only while the flag is on for the
  member and they count as an adult (a declared age of 18 or over), so the web hides the
  link in the account menu, the Settings section and the pages from everyone else.
- **Follows** keep which school two members share only while the flag is on for the
  member followed, and a notification names the school only while it is on for the reader.
- **Turning it off** hides the pages and routes at once. Schools, years and the people
  members hid already stay in the database, in exports, and are erased with accounts as
  before.

## `xPostCards`

Off in production, on in staging and development. Cards for links to posts on X
([ADR 0058](adr/0058-posts-on-x-as-cards.md)): our server asks X's embed service for the
author, words and time, and again every day. Needs `linkPreviews` too. Read for everyone, not
per member: a list of members counts as on.

- **Turning it on** also gives cards to X links posted while it was off, within a day or so.
- **Turning it off** stops asking X and, within the hour, takes X's words out of every card.
  The posts and their links stay. This is the one flag that removes something already shown:
  the words are X's, not a member's, and it is how to stop at once if X asks.

## `postEdits`

Off in production, on in staging and development. Editing the words of your own post for
60 minutes ([ADR 0059](adr/0059-editing-posts.md)).

- **Turning it on** offers **Edit post** in the menu of a member's own posts, on the web and
  in app versions that have it. Turn it on once those app versions are out: older ones show
  the new words without the **Edited** mark.
- **Turning it off** stops new edits. Posts already edited keep their mark and history.

## Known limits

- The kill switches (`reposts`, `quotePosts`, `linkPreviews`) are on in production, so a
  failed first read after a restart answers with the production default, which is on,
  for one TTL. Fail-closed means "production default", not "off".
- The web app does not hide the pin, community-pin, reply-audience and quote buttons
  while their flags are off; the click does nothing (the API answers 404 or 400).
  Composer polls and reply controls, the welcome flow and trending topics (page and
  links) do follow the flags.
- A flag turned off stops new use only. Content made while it was on stays.

## What is flagged today

See `FLAGS` in `apps/api/src/flags/registry.ts`; the admin page lists each with its
description and default for the environment.

## Tests and development

Dev and CI run the API with `APP_ENV=development`, so every flag is on and `pnpm e2e`
needs no setup. A test that needs a flag off or limited changes it with the admin API
and waits out the cache, or runs against an API started with `APP_ENV=production`.
