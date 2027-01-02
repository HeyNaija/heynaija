import type { AppEnv } from '../env.js'

/**
 * Every feature flag there is. Adding one means adding it here, in review
 * (docs/feature-flags.md); the database holds overrides only, and a key that is
 * not in this list is ignored wherever it turns up.
 *
 * Policy: staging (and development, which follows it) is ON for everything.
 * Production is ON for what is already live there (its code is in `main`, which
 * deploys to production on every push), and OFF for a feature whose code is not in
 * `main` yet, until the team launches it, which an admin then does at runtime.
 * Switching a live feature off is an admin action, never a default. Changing a
 * production default shows up in the registry test's LIVE_IN_MAIN table.
 */
export type FlagDefinition = {
  description: string
  /** The part of the product that answers for it. */
  owner: string
  defaults: Record<AppEnv, boolean>
}

/** Use `{ development: true, staging: true, production: false }` for a feature not in `main` yet. */
const onEverywhere = { development: true, staging: true, production: true } as const

export const FLAGS = {
  polls: {
    description: 'Creating polls in posts, and voting in them. Polls already posted stay visible and keep their results.',
    owner: 'posts',
    defaults: onEverywhere, // code in main: see LIVE_IN_MAIN in feature-flags.test.ts
  },
  replyControls: {
    description: 'Choosing who may reply to a new post, and changing it afterwards. A limit already set keeps being enforced.',
    owner: 'posts',
    defaults: onEverywhere, // code in main: see LIVE_IN_MAIN in feature-flags.test.ts
  },
  topicDiscovery: {
    description: 'The trending topics shown beside the feed.',
    owner: 'discovery',
    defaults: onEverywhere, // code in main: see LIVE_IN_MAIN in feature-flags.test.ts
  },
  onboarding: {
    description: 'The welcome flow new members are sent through, and its endpoints.',
    owner: 'onboarding',
    defaults: onEverywhere, // code in main: see LIVE_IN_MAIN in feature-flags.test.ts
  },
  profilePins: {
    description: 'Pinning a post on your own profile. Unpinning always works, and posts already pinned stay pinned.',
    owner: 'profiles',
    defaults: onEverywhere, // code in main: see LIVE_IN_MAIN in feature-flags.test.ts
  },
  communityPins: {
    description: 'Pinning a welcome post in a community. Unpinning always works, and posts already pinned stay pinned.',
    owner: 'communities',
    defaults: onEverywhere, // code in main: see LIVE_IN_MAIN in feature-flags.test.ts
  },
  reposts: {
    description: 'Making a repost. A kill switch: undoing a repost always works, and reposts already made stay in feeds.',
    owner: 'posts',
    defaults: onEverywhere, // code in main: see LIVE_IN_MAIN in feature-flags.test.ts
  },
  inviteOnly: {
    description:
      'Joining needs an invite code. Turn it off to let anyone aged 18 or older join without one; the age and handle checks stay. Read for everyone, not per member: a list of members counts as on. Turning it back on stops new joins without a code; members who joined while it was off keep their accounts.',
    owner: 'accounts',
    defaults: onEverywhere, // invite-only is how production runs today; LIVE_IN_MAIN is true
  },
  quotePosts: {
    description: 'Writing a new quote post. A kill switch: quote posts already made stay visible.',
    owner: 'posts',
    defaults: onEverywhere, // code in main: see LIVE_IN_MAIN in feature-flags.test.ts
  },
  linkPreviews: {
    description: 'Fetching the linked page to build a preview card for a new post. A kill switch for the one place the API reads other websites.',
    owner: 'links',
    defaults: onEverywhere, // code in main: see LIVE_IN_MAIN in feature-flags.test.ts
  },
  xPostCards: {
    description:
      'Cards for links to posts on X (docs/adr/0058): the author, words and day, asked of X’s embed service by our server, and checked every day so that a post deleted there goes from here. Needs `linkPreviews` too. Read for everyone, not per member. Off: within the hour X’s words are taken out of every card and the links stay; on again, the cards come back within a day or so.',
    owner: 'links',
    defaults: { development: true, staging: true, production: false }, // not in main yet; LIVE_IN_MAIN is false
  },
  games: {
    description: 'The Games section (docs/adr/0028): /games, its link in the sidebar and every /v1/games route. While Games is being built, an allow-list keeps it to named members.',
    owner: 'games',
    defaults: { development: true, staging: true, production: false }, // not in main yet
  },
  giphyGifs: {
    description:
      'Picking a GIF from a GIF provider (GIPHY or KLIPY) for a new post. Members\' browsers contact the provider to search and to show it; we store only its name and id and do not scan it (docs/safety/gifs.md). Gating creation only: GIFs already posted keep showing.',
    owner: 'media',
    defaults: { development: true, staging: true, production: false }, // not in main yet; LIVE_IN_MAIN is false
  },
  gifSearchGiphy: {
    description:
      'Searching GIPHY for a GIF from the post box, with giphyGifs on. The web server also needs GIPHY_API_KEY. Off: no GIPHY search, and a new post naming a GIPHY GIF is refused; GIPHY GIFs already posted keep showing. With gifSearchKlipy on too, the search has a tab for each.',
    owner: 'media',
    defaults: { development: true, staging: true, production: false }, // not in main yet; LIVE_IN_MAIN is false
  },
  gifSearchKlipy: {
    description:
      'Searching KLIPY for a GIF from the post box, with giphyGifs on. The web server also needs KLIPY_API_KEY. Off: no KLIPY search, and a new post naming a KLIPY GIF is refused; KLIPY GIFs already posted keep showing (with KLIPY\'s key). With gifSearchGiphy on too, the search has a tab for each.',
    owner: 'media',
    defaults: { development: true, staging: true, production: false }, // not in main yet; LIVE_IN_MAIN is false
  },
  videoPosts: {
    description:
      'Attaching one short video to a post (ADR 0019). Gating creation only: videos already published keep playing. Also needs an upload scanner in production: with none bound, video stays closed even if this is on.',
    owner: 'media',
    defaults: { development: true, staging: true, production: false }, // not in main yet; LIVE_IN_MAIN is false
  },
  gists: {
    description:
      'Live audio rooms (ADR 0017): starting, finding and joining a Gist. Also needs LiveKit configured. Hosting and speaking also need a stated adult age. Turning it off (or taking a member off the list) closes the routes at once and takes people out of Gists already live within a minute.',
    owner: 'gists',
    defaults: { development: true, staging: true, production: false }, // code in main, but never switched on in production; LIVE_IN_MAIN is false
  },
  gistReplies: {
    description:
      "Writing replies in a Gist's comment section (ADR 0017). Only has an effect where gists is on. Replies already posted stay readable, and a member can still delete their own.",
    owner: 'gists',
    defaults: { development: true, staging: true, production: false }, // not in main yet; LIVE_IN_MAIN is false
  },
  gistScheduling: {
    description:
      'Scheduling a Gist for later (ADR 0017): Later on Start a Gist, then Remind me for members, and Start now, Change time and Cancel Gist for the host. Only has an effect where gists is on. Keep it off in production until the apps that understand scheduled Gists are released: older apps show a scheduled Gist as live. Off: nobody can schedule; Gists already scheduled can still be started, moved and cancelled, and their reminders still go out.',
    owner: 'gists',
    defaults: { development: true, staging: true, production: false }, // not in main yet; LIVE_IN_MAIN is false
  },
  adultLabels: {
    description:
      'Marking posts sensitive (ADR 0020): the flag on media in the composer, the post menu item, the Settings switch that marks everything a member posts, the moderators\' mark and the report reason. Gating creation only: a post already marked stays hidden from anyone who is not an adult, whatever this says.',
    owner: 'posts',
    defaults: { development: true, staging: true, production: false }, // not in main yet; LIVE_IN_MAIN is false
  },
  weeklyHighlights: {
    description:
      'Weekly highlights (ADR 0027): once a week, a member who has been away is sent a few conversations they missed, by push or email. Also the switch for them in Settings. Turning it off stops the next send; nothing already sent is affected.',
    owner: 'highlights',
    defaults: { development: true, staging: true, production: false }, // not in main yet; LIVE_IN_MAIN is false
  },
  communityAnnouncements: {
    description:
      "Community announcements (ADR 0029): a community's moderator may notify every member of a new post in it, once a day per community. Also each member's switch for them on the community's page. Turning it off stops new ones; those already sent stay in members' notifications.",
    owner: 'communities',
    defaults: { development: true, staging: true, production: false }, // not in main yet; LIVE_IN_MAIN is false
  },
  keke: {
    description:
      'Keke, the help bot (ADR 0030): when a member mentions @keke, it answers in the thread from HeyNaija’s own public pages. On for a list of members, only their questions are answered. Also needs ANTHROPIC_API_KEY or OPENROUTER_API_KEY on the server. Turning it off stops new answers; those already posted stay.',
    owner: 'keke',
    defaults: { development: true, staging: true, production: false }, // not in main yet; LIVE_IN_MAIN is false
  },
  kekeDeepSeek: {
    description:
      'Which model answers for Keke (ADR 0030). Off: Claude Haiku 5.5. On: DeepSeek V4.1 Flash, through OpenRouter. On for a list of members, those members’ questions go to DeepSeek and everyone else’s to Haiku, to compare the two on real questions; /mod shows how each did. Without OPENROUTER_API_KEY on the server, Haiku answers whatever this says.',
    owner: 'keke',
    defaults: { development: true, staging: true, production: false }, // not in main yet; LIVE_IN_MAIN is false
  },
  kekeNews: {
    description:
      'Keke’s daily news (ADR 0030): at 05:30 a draft of the day’s Nigerian headlines carried by 3 or more outlets, which a site moderator approves, edits or skips on /mod, then at 08:00 one announcement in Naija Today with a reply per headline. Read for everyone, not per member. Also needs a model key. Turning it off stops the next draft; posts already made stay.',
    owner: 'keke',
    defaults: { development: true, staging: true, production: false }, // not in main yet; LIVE_IN_MAIN is false
  },
  kekeNewsAutoPost: {
    description:
      'Keke’s daily news without a check (ADR 0030): at 08:00 a draft no site moderator has approved or skipped is posted as Keke wrote it, with a line saying an AI wrote it and AI can make mistakes. A moderator can still edit, approve or skip it on /mod until then. Off: a draft nobody approves by 08:00 is missed and nothing is posted. Read for everyone, not per member. Needs kekeNews on.',
    owner: 'keke',
    defaults: { development: true, staging: true, production: false }, // not in main yet; LIVE_IN_MAIN is false
  },
  postEdits: {
    description:
      'Editing a post (docs/adr/0059): its author can change its words for 60 minutes after posting it, up to 5 times. Read per member. Off: nobody can edit; posts already edited keep their “Edited” mark, and what they said before can still be read.',
    owner: 'posts',
    defaults: { development: true, staging: true, production: false }, // not in main yet; LIVE_IN_MAIN is false
  },
  electionGuide: {
    description:
      'The 2027 election guide: the public page /election (dates, PVCs, voting, how results reach INEC’s portal), Keke answering from it, and one line linking to it in the 08:00 headlines until a week after the governorship vote. Read for everyone, not per member. Off: the page is not found, Keke does not read it and the line is left out. Keke takes up to an hour to follow a change.',
    owner: 'keke',
    defaults: { development: true, staging: true, production: false }, // not in main yet; LIVE_IN_MAIN is false
  },
  kekeSources: {
    description:
      'Keke answering from sources (docs/adr/0032): a question about what Nigerian law says is answered by quoting a section of the Constitution, with the section named and a link to its page, and the public pages /sources that show each section. Needs `keke` too. Every other source has a flag of its own, and needs this one on as well. Per member for answers; the pages are there while it is on for anyone. Off: Keke answers from HeyNaija’s own pages only, as before, and the pages are not found.',
    owner: 'keke',
    defaults: { development: true, staging: true, production: false }, // not in main yet; LIVE_IN_MAIN is false
  },
  kekeElectoralAct: {
    description:
      'Keke quoting the Electoral Act 2026 (docs/adr/0032), and its public pages under /sources. Needs `kekeSources` too. Per member for answers; the pages are there while it is on for anyone. Off: Keke does not see the Act, and its pages are not found. In production, turn it on only once a person has compared the copy with the Official Gazette.',
    owner: 'keke',
    defaults: { development: true, staging: true, production: false }, // not in main yet; LIVE_IN_MAIN is false
  },
  kekeHistory: {
    description:
      'Keke quoting the history chapter of “Nigeria: A Country Study” (Library of Congress, 1991; docs/adr/0032), and its public pages under /sources. Every answer says whose account it is; blame and disputes between peoples are declined. Needs `kekeSources` too. Per member for answers; the pages are there while it is on for anyone. Off: a question about history gets the fixed off-topic reply, as before, and the pages are not found. In production, turn it on only once a person has compared the copy with the printed book.',
    owner: 'keke',
    defaults: { development: true, staging: true, production: false }, // not in main yet; LIVE_IN_MAIN is false
  },
  kekeThreads: {
    description:
      'Keke reading the conversation it is mentioned in (docs/adr/0060): explaining a post, summing up what people said and what the sides are, from those posts alone and with links to them. Other members’ posts are then sent to the model, so the privacy policy and /about/keke say so while it is on for anyone, and the governance page must announce it first. Needs `keke` too. Per member. Off: Keke is sent only the post that mentions it and the one above, as before, and a question about the conversation gets the fixed off-topic reply.',
    owner: 'keke',
    defaults: { development: true, staging: true, production: false }, // not in main yet; LIVE_IN_MAIN is false
  },
  promiseBook: {
    description:
      'The Promise Book: the public pages /promises (one page per past president, in their own words, with sources) and /about/promises (how it works), Keke answering from the method page, and the Promise Book section on /mod where site moderators post entries and updates as @promisebook. Pages, and Keke, read it for everyone, not per member. On for a list of members, the pages stay hidden and only those site moderators get the /mod section. Off: the pages are not found and the section is gone; posts already made stay. Keke takes up to an hour to follow a change.',
    owner: 'promise-book',
    defaults: { development: true, staging: true, production: false }, // not in main yet; LIVE_IN_MAIN is false
  },
  trivia: {
    description:
      'Trivia in Games (docs/adr/0028, phase 7): live rounds of questions hosted by site moderators and, in their own communities, community moderators, answered at once by members, with who was first decided by the server. Needs `games` too. Turning it off hides Trivia and stops its background work; rounds and results stay.',
    owner: 'games',
    defaults: { development: true, staging: true, production: false }, // not in main yet; LIVE_IN_MAIN is false
  },
  findYourSet: {
    description:
      'Find your set (docs/adr/0050): adding the schools you went to, by place and years, on /schools and in Settings, and searching them. Adults only, whatever the flag says. Read per member. Off: /schools is not found, Settings has no Schools section, and every /v1/schools and /v1/me/schools route answers 404; schools and members\' years already added stay.',
    owner: 'schools',
    defaults: { development: true, staging: true, production: false }, // not in main yet; LIVE_IN_MAIN is false
  },
} as const satisfies Record<string, FlagDefinition>

export type FlagKey = keyof typeof FLAGS

export const flagKeys = Object.keys(FLAGS) as FlagKey[]

/** True only for keys in the registry. `hasOwn`, so "constructor" and "__proto__" are not keys. */
export const isFlagKey = (key: string): key is FlagKey => Object.hasOwn(FLAGS, key)

/** An override as stored: `enabled` null is "no override", a non-empty `allow` is an allow-list of member ids. */
export type FlagOverride = { enabled: boolean | null; allow: ReadonlySet<string> }

/**
 * Whether a flag is on for a viewer: an allow-list first (on for those members
 * only, off for everyone else, whatever the rest says), then an on/off override,
 * then the default for this environment.
 */
export function resolveFlag(
  key: FlagKey,
  appEnv: AppEnv,
  override: FlagOverride | undefined,
  viewerId?: string | null,
  registry: Record<FlagKey, FlagDefinition> = FLAGS,
): boolean {
  if (override && override.allow.size > 0) return viewerId != null && override.allow.has(viewerId)
  if (override && override.enabled !== null) return override.enabled
  return registry[key].defaults[appEnv]
}
