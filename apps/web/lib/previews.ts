// How HeyNaija links look when they are pasted into WhatsApp, X and the like.
// Nothing here needs a request, so tests/previews.test.mjs can load it in plain
// Node; the part that waits for one is in previews-server.ts, and the pictures are
// drawn by lib/preview-cards/ (served under /preview/).

/**
 * The origin members reach the site on: previews need absolute links. The same
 * variable and default as the API (apps/api/src/env.ts). Read when the server
 * starts, so only metadata built per request (posts, profiles) should rely on it;
 * metadata prerendered by `next build` would keep the build machine's value.
 */
export const siteOrigin = new URL(process.env.WEB_PUBLIC_URL ?? 'http://127.0.0.1:3000')

/** Open Graph fields every page shares. A page that sets `openGraph` replaces the layout's, so spread this in. */
export const siteOpenGraph = { siteName: 'HeyNaija', locale: 'en_NG' } as const

/**
 * Changes every preview picture's address. Raise it when the pictures' design
 * changes, so that WhatsApp, X and the rest fetch them again instead of keeping
 * the old one.
 */
export const PREVIEW_DESIGN = 1

/** Every preview picture: 1200×630, the size and shape every platform shows large. */
export const PREVIEW_SIZE = { width: 1200, height: 630 } as const

/**
 * The site's own pages that have a picture of their own: what each picture says,
 * and what its link preview says. Fixed words only: nothing from the address, so
 * nobody can make a HeyNaija picture say something of theirs.
 */
export const PAGE_COPY = {
  home: { eyebrow: 'Social network', title: 'Real people. Real conversations.', line: 'A social network for Nigerians at home and abroad.' },
  about: { eyebrow: 'About', title: 'About HeyNaija', line: 'Why HeyNaija exists: a Nigeria-first discussion network, built around our conversations and a proposed path for members to shape its future.' },
  rules: { eyebrow: 'Rules', title: 'HeyNaija rules', line: 'Real conversations between Nigerians, at home and abroad. These rules apply everywhere on the site. Every post is public.' },
  terms: { eyebrow: 'Terms', title: 'Terms of use', line: 'The agreement between you and HeyNaija’s founders when you use HeyNaija.' },
  privacy: { eyebrow: 'Privacy', title: 'Privacy policy', line: 'What HeyNaija collects, what is public and what is not, and how you get your data or have it deleted. No ads, no selling data, no trackers.' },
  charter: { eyebrow: 'Charter', title: 'HeyNaija Community Governance Charter', line: 'What HeyNaija is for, the promises it makes to members now, and who is responsible for it today.' },
  'child-safety': { eyebrow: 'Child safety', title: 'Child safety standards', line: 'HeyNaija does not allow child sexual abuse and exploitation. How we find it, remove it and report it.' },
  election: { eyebrow: 'Election guide', title: '2027 general elections: a guide', line: 'The two election days, how to collect your PVC, how to vote, and how results reach INEC’s results portal. Every fact links to its source.' },
  promises: { eyebrow: 'Promise Book', title: 'The Promise Book', line: 'What Nigeria’s presidents since 1979 promised, in their own words, each with its date and a source. HeyNaija quotes and links. It does not rate.' },
  sources: { eyebrow: 'Keke’s sources', title: 'What Keke quotes from', line: 'The documents Keke, HeyNaija’s help bot, quotes when it answers, kept section by section.' },
  games: { eyebrow: 'Games', title: 'Games on HeyNaija', line: 'Chess, Trivia and more with other HeyNaija members. Free to play. Sign in to play.' },
  chess: { eyebrow: 'Games', title: 'Chess on HeyNaija', line: 'Play chess with other HeyNaija members through your Lichess account. Sign in to play.' },
  trivia: { eyebrow: 'Games', title: 'Trivia on HeyNaija', line: 'Live quiz rounds with other HeyNaija members. Answer first and climb the season leaderboard. Sign in to play.' },
  gists: { eyebrow: 'Gists', title: 'A Gist on HeyNaija', line: 'A live audio conversation between HeyNaija members. Sign in to listen.' },
  communities: { eyebrow: 'Communities', title: 'Communities on HeyNaija', line: 'Lagos, Abuja, Tech & Careers, Universities, Entertainment and more. Find your people.' },
  governance: { eyebrow: 'Governance', title: 'How HeyNaija is run', line: 'How HeyNaija is run today, how it proposes to become community-owned, and what is and is not live yet.' },
  ideas: { eyebrow: 'Ideas', title: 'Ideas and problems', line: 'Suggest what HeyNaija should do next or report what is not working, and follow each from review to release.' },
  progress: { eyebrow: 'Progress', title: 'Building HeyNaija in the open', line: 'What works in HeyNaija, what still needs work, and what comes next.' },
  join: { eyebrow: 'Invitation', title: 'You’re invited to HeyNaija', line: 'Real people. Real conversations. A social network for Nigerians at home and abroad.' },
} as const satisfies Record<string, { eyebrow: string; title: string; line: string }>

export type PageCard = keyof typeof PAGE_COPY
export const PAGE_CARDS = Object.keys(PAGE_COPY) as PageCard[]

/** The picture of one of the site's own pages. */
export function pageCardImage(page: PageCard) {
  const copy = PAGE_COPY[page]
  return { url: `/preview/page/${page}.jpg?v=${PREVIEW_DESIGN}`, ...PREVIEW_SIZE, alt: `${copy.title}. ${copy.line}`, type: 'image/jpeg' }
}

/** For links to things with no picture of their own: the site's card. */
export const defaultPreviewImage = pageCardImage('home')

/** Text on one line, cut at a word before `max` characters. For descriptions and share previews. */
export function excerpt(text: string, max = 200) {
  const line = text.replace(/\s+/g, ' ').trim()
  // By code point, so an emoji is never cut in half.
  const chars = [...line]
  if (chars.length <= max) return line
  let cut = chars.slice(0, max - 1).join('')
  const space = cut.lastIndexOf(' ')
  if (space > cut.length * 0.6) cut = cut.slice(0, space)
  return `${cut.trimEnd()}…`
}

/** A short hash of what a picture shows, for its address: when that changes, so does the address. */
export function shortHash(parts: unknown[]): string {
  // FNV-1a, 32 bits: no crypto needed, the same in Node and the browser.
  let h = 0x811c9dc5
  for (const ch of JSON.stringify(parts)) {
    h ^= ch.codePointAt(0)!
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h.toString(36)
}

/** A member as previews name them: their chosen name, or their @handle when they have none. */
export const memberName = (name: string | null | undefined, handle: string) => name?.trim() || `@${handle}`

type PreviewImage = { src: string; alt: string; width: number; height: number; animated: boolean }

/** What previews read of a post: a subset of the API's post (lib/api.ts `Post`). */
export type PreviewedPost = {
  id: string
  text: string
  authorHandle: string
  authorName?: string | null
  authorAvatar?: string | null
  sensitive: 'author' | 'moderator' | 'community' | null
  coverMedia?: boolean
  /** A moderator's label (ADR 0049): its title leads the description and is drawn on the picture. */
  moderatorLabel?: { title: string } | null
  images: PreviewImage[]
  video: { posterUrl: string; durationMs: number; width: number; height: number; description?: string } | null
  gif: { provider: string; id: string; alt?: string | null } | null
  links?: { start: number; length: number; url: string; words?: true }[]
  linkPreview?: { url: string; title: string; description: string | null; siteName: string | null; kind?: string; highlight?: string | null; image: { src: string; width: number; height: number } | null } | null
  poll?: { closed: boolean; totalVotes: number; options: { text: string; voteCount: number }[] } | null
  quote?: { unavailable?: false; id: string; authorHandle: string; authorName: string | null; text: string } | { unavailable: true } | null
  story?: { id: string; number: number; updates: number } | null
  community?: { slug: string; name: string } | null
  replyParentId?: string | null
  createdAt?: string
}

/** Whether the preview may show the post's pictures and video. Never for a post marked sensitive (ADR 0020, 0025). */
export const mayShowMedia = (post: Pick<PreviewedPost, 'sensitive' | 'coverMedia'>) => !post.sensitive && !post.coverMedia

/**
 * Whether the tags may carry the post's words and its own picture. Not for a post
 * marked sensitive: only a signed-in adult's page has one (signed out, the API
 * sends it as missing), and its tags still name only who posted it, as before.
 */
const mayDescribe = (post: Pick<PreviewedPost, 'sensitive'>) => !post.sensitive

/**
 * The post's words for a preview: without the address its link card stands for,
 * which the card already shows (X leaves out the t.co address of its card too).
 */
export function previewText(post: Pick<PreviewedPost, 'text' | 'links' | 'linkPreview'>): string {
  const card = post.linkPreview
  const link = card ? post.links?.find((l) => !l.words && l.url === card.url) : undefined
  // `start` and `length` count UTF-16 code units, as String.prototype.slice does.
  const text = link ? `${post.text.slice(0, link.start)} ${post.text.slice(link.start + link.length)}` : post.text
  return text.replace(/\s+/g, ' ').trim()
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-NG')} ${n === 1 ? one : many}`

const duration = (ms: number) => {
  const s = Math.max(1, Math.round(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/** What a link card's page is called: a post on X by who wrote it, "SpaceX (@SpaceX) on X", never by its words. */
export const linkTitle = (card: { title: string; kind?: string; highlight?: string | null }) =>
  card.kind !== 'post' ? card.title : card.highlight && card.highlight !== card.title ? `${card.title} (${card.highlight}) on X` : `${card.title} on X`

/** What the post carries besides its words, in a few words: "3 photos", "Video (0:42)", "Poll · 12 votes". */
function carries(post: PreviewedPost): string | null {
  if (!mayShowMedia(post)) return null
  if (post.images.length > 0) return post.images.length === 1 ? (post.images[0]!.animated ? 'GIF' : 'Photo') : plural(post.images.length, 'photo')
  if (post.video) return `Video (${duration(post.video.durationMs)})`
  if (post.gif) return 'GIF'
  if (post.poll) return `Poll · ${plural(post.poll.totalVotes, 'vote')}${post.poll.closed ? ' · Final results' : ''}`
  if (post.linkPreview?.kind === 'post') return `Post by ${linkTitle(post.linkPreview)}`
  if (post.linkPreview) return post.linkPreview.siteName ? `Link to ${post.linkPreview.siteName}` : 'Link'
  return null
}

/** How long the words in a post's page title may be. */
export const TITLE_TEXT_MAX = 70

/**
 * A post's page title (the browser tab, search results), the way X words its own:
 * `Ada Obi on HeyNaija: "Evening in Balogun"`. A post with no words is named by
 * what it carries.
 */
export function postTitle(post: PreviewedPost): string {
  const name = memberName(post.authorName, post.authorHandle)
  if (!mayDescribe(post)) return `${name} on HeyNaija`
  const words = previewText(post)
  if (words) return `${name} on HeyNaija: "${excerpt(words, TITLE_TEXT_MAX)}"`
  const what = carries(post)
  return what ? `${name} on HeyNaija: ${what}` : `${name} on HeyNaija`
}

/**
 * A post's title in link previews, as X's: `Ada Obi (@ada) on HeyNaija`. Its
 * words go in the description and on the picture, so they are not said twice.
 */
export function postShareTitle(post: Pick<PreviewedPost, 'authorName' | 'authorHandle'>): string {
  const name = post.authorName?.trim()
  return name ? `${name} (@${post.authorHandle}) on HeyNaija` : `@${post.authorHandle} on HeyNaija`
}

/** How much of a post's words a description holds: Discord shows at most 350 bytes, X about 200 characters. */
export const DESCRIPTION_MAX = 280

/**
 * A post's description: "Replying to @x" or its place in a story, then its words.
 * A post with no words says what it carries instead: "3 photos · in Lagos".
 */
export function postDescription(post: PreviewedPost, replyingTo: string | null = null): string {
  if (!mayDescribe(post)) return `A post by @${post.authorHandle} on HeyNaija.`
  const words = previewText(post)
  const parts: string[] = []
  // A moderator's label first (ADR 0049): a shared link says what the post itself says.
  if (post.moderatorLabel) parts.push(post.moderatorLabel.title)
  if (replyingTo) parts.push(`Replying to @${replyingTo}`)
  if (post.story && post.story.number > 0) parts.push(`Update ${post.story.number} of ${post.story.updates}`)
  if (words) return [...parts, excerpt(words, DESCRIPTION_MAX)].join(' · ')
  const what = carries(post)
  if (what) parts.push(what)
  if (post.quote && !post.quote.unavailable) parts.push(`Quoting @${post.quote.authorHandle}`)
  if (post.community) parts.push(`in ${post.community.name}`)
  if (parts.length === 0) parts.push(`A post by @${post.authorHandle}`)
  return parts.join(' · ')
}

/**
 * The picture a post's link shows: drawn by /preview/p/, its address changing
 * whenever what it shows changes. The site's card for a post marked sensitive.
 */
export function postImage(post: PreviewedPost, replyingTo: string | null = null) {
  if (!mayDescribe(post)) return defaultPreviewImage
  const v = shortHash([
    PREVIEW_DESIGN,
    post.text,
    post.authorName,
    post.authorAvatar,
    mayShowMedia(post),
    post.images.map((i) => i.src),
    post.video?.posterUrl,
    post.gif?.id,
    post.poll && [post.poll.closed, post.poll.totalVotes, post.poll.options.map((o) => o.voteCount)],
    post.linkPreview && [post.linkPreview.url, post.linkPreview.title, post.linkPreview.image?.src],
    post.quote && !post.quote.unavailable ? [post.quote.id, post.quote.text] : null,
    post.story && [post.story.number, post.story.updates],
    replyingTo,
    // A label put on or taken off changes the picture's address, so new shares show it.
    post.moderatorLabel?.title ?? null,
  ])
  return { url: `/preview/p/${post.id}.jpg?v=${v}`, ...PREVIEW_SIZE, alt: postImageAlt(post), type: 'image/jpeg' }
}

/** Words for those who cannot see the picture: what it shows. */
function postImageAlt(post: PreviewedPost): string {
  const alt = postImageWords(post)
  return post.moderatorLabel ? excerpt(`${post.moderatorLabel.title}. ${alt}`, 300) : alt
}

function postImageWords(post: PreviewedPost): string {
  const name = memberName(post.authorName, post.authorHandle)
  if (mayShowMedia(post)) {
    const described = post.images.find((i) => i.alt.trim())?.alt ?? post.video?.description ?? ''
    if (post.images.length > 0 || post.video) return excerpt(described.trim() || `${carries(post)} posted by ${name}`, 300)
  }
  const words = previewText(post)
  return words ? excerpt(`${name}: ${words}`, 300) : `A post by ${name} on HeyNaija`
}

/** A profile's title, like X's "Name (@handle)". */
export const profileTitle = (p: { handle: string; displayName: string | null }) =>
  p.displayName?.trim() ? `${p.displayName.trim()} (@${p.handle}) on HeyNaija` : `@${p.handle} on HeyNaija`

/** A profile's description: the bio, or what the profile has to show. */
export function profileDescription(p: { handle: string; bio: string; postCount: number; followerCount: number }) {
  if (p.bio.trim()) return excerpt(p.bio, 200)
  if (p.postCount === 0) return `@${p.handle} is a member of HeyNaija.`
  return `${plural(p.postCount, 'post')} · ${plural(p.followerCount, 'follower')}. Read @${p.handle}'s posts on HeyNaija.`
}

export function profileImage(p: { handle: string; displayName: string | null; bio: string; avatar: string | null; postCount: number; followerCount: number; followingCount: number; founderBadge: boolean; identityBadge: boolean; automatedBadge?: boolean }) {
  const v = shortHash([PREVIEW_DESIGN, p.displayName, p.bio, p.avatar, p.postCount, p.followerCount, p.followingCount, p.founderBadge, p.identityBadge, p.automatedBadge])
  return { url: `/preview/u/${encodeURIComponent(p.handle)}.jpg?v=${v}`, ...PREVIEW_SIZE, alt: `Profile of ${memberName(p.displayName, p.handle)} on HeyNaija`, type: 'image/jpeg' }
}

export const communityTitle = (c: { name: string }) => `${c.name} community on HeyNaija`

export function communityDescription(c: { name: string; description: string; memberCount: number }) {
  const line = c.description.trim() ? excerpt(c.description, 170) : `Conversations about ${c.name} on HeyNaija.`
  return `${line} ${plural(c.memberCount, 'member')}.`
}

export function communityImage(c: { slug: string; name: string; description: string; memberCount: number; photo: string | null }) {
  const v = shortHash([PREVIEW_DESIGN, c.name, c.description, c.memberCount, c.photo])
  return { url: `/preview/c/${encodeURIComponent(c.slug)}.jpg?v=${v}`, ...PREVIEW_SIZE, alt: `The ${c.name} community on HeyNaija`, type: 'image/jpeg' }
}
