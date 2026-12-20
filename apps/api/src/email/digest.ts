import { ideaHeadline } from '../ideas/status-words.js'
import type { NotificationKind } from '../notifications/notifications.service.js'
import { tieWords } from '../schools/school-ties.js'
import { button, COLOR, emailFrame, escapeHtml, link, paragraph } from './layout.js'

/** What the email says about one notification. Moderation notices carry no post text at all. */
export type DigestItem = {
  kind: NotificationKind
  /** Handle of whoever did it; null for moderation notices. */
  actor: string | null
  postId: string | null
  /** Set when the post is a reply in a Gist, which is read there. */
  gistId?: string | null
  /** A short piece of the post concerned, only for the kinds that show one. */
  excerpt: string | null
  /** moderator_granted / moderator_revoked, community_announcement: the community's name. */
  community: string | null
  /** idea_status: the new status, whether it was an idea or a problem, and whether the recipient sent it. */
  idea?: { status: string | null; kind: string; yours: boolean } | null
  /** chess_challenge: the challenge and how it reads ("a rated Rapid game (10+5)"). */
  challenge?: { id: string; phrase: string } | null
  /** chess_game_started: the game. */
  game?: { id: string } | null
  /** keke_news: how the morning's draft went (waiting, ready, too_few, failed, over_budget). gist_reminder: started, moved, cancelled or missed. */
  detail?: string | null
  /** gist_reminder: the Gist, its title and when it is meant to start. */
  gist?: { id: string; title: string; scheduledFor: string | null } | null
  /**
   * The name of the circle the post is in (docs/adr/0053). The headline says where; a
   * circle's post is never quoted, so its words stay on HeyNaija, behind a sign-in.
   */
  circle?: string | null
}

const nigerianTime = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Lagos',
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
})

/** "Fri 8 Jan, 7:00 pm (Nigerian time)": the server does not know the member's clock, so it says whose it uses. */
export const inNigerianTime = (iso: string): string => `${nigerianTime.format(new Date(iso))} (Nigerian time)`

/** gist_reminder (docs/adr/0017): what happened to a scheduled Gist the member asked to be reminded of. */
export function gistReminderHeadline(who: string, detail: string | null | undefined, scheduledFor: string | null | undefined): string {
  switch (detail) {
    case 'started':
      return `${who}’s Gist has started`
    case 'moved':
      return scheduledFor ? `${who} moved their Gist to ${inNigerianTime(scheduledFor)}` : `${who} moved their Gist to another time`
    case 'cancelled':
      return `${who} cancelled their Gist`
    case 'missed':
      return `${who}’s Gist did not take place`
    default:
      return `${who}’s Gist`
  }
}

export type Digest = { subject: string; text: string; html: string }

/** keke_news (docs/adr/0030): how the morning's draft of Keke's daily news went, for site moderators. */
export function kekeNewsHeadline(outcome: string | null | undefined): string {
  switch (outcome) {
    case 'waiting':
      return 'Keke’s news for today is ready to check. Nothing is posted unless it is approved by 08:00'
    case 'ready':
      return 'Keke’s news for today is ready. It is posted at 08:00 as Keke wrote it, unless a site moderator changes or skips it'
    case 'too_few':
      return 'No news from Keke today: fewer than three headlines were carried by three or more outlets'
    case 'failed':
      return 'Keke could not draft today’s news: the model gave no usable answer'
    case 'over_budget':
      return 'Keke did not draft today’s news: it has reached this month’s spending cap'
    default:
      return 'Keke’s news for today'
  }
}

/** The kinds whose email shows a piece of a post. Moderation notices never do. */
export const KINDS_WITH_EXCERPT: readonly NotificationKind[] = ['reply', 'like', 'repost', 'quote', 'mention', 'idea_status', 'story_update', 'community_announcement', 'new_post']

/** Longest piece of a post an email shows, in characters. */
export const EXCERPT_MAX = 80
/** Most entries an email lists; the rest are counted and left to the app. */
export const LINES_MAX = 8

/** One line of an email, or one push notification: `items` are the notifications it stands for, newest first. */
export type Line<T extends DigestItem = DigestItem> = { headline: string; quote: string | null; href: string; items: T[] }

/** "@a", "@a and @b", "@a, @b and 1 other", "@a, @b and 3 others". */
const names = (handles: string[]): string => {
  const shown = handles.slice(0, 2).map((h) => `@${h}`)
  const rest = handles.length - shown.length
  if (rest > 0) return `${shown.join(', ')} and ${rest} other${rest === 1 ? '' : 's'}`
  return shown.join(' and ')
}

/**
 * One line for each thing that happened: likes of the same post, reposts of the
 * same post and follows are rolled into one, so a burst of thirty likes is a
 * single line. Newest first. Links start with `webUrl`; an empty one makes them
 * paths on the site.
 */
export function linesFor<T extends DigestItem>(items: T[], webUrl: string): Line<T>[] {
  type Group = { items: T[]; actors: string[] }
  const keyOf = (item: DigestItem, i: number): string => {
    switch (item.kind) {
      case 'like':
      case 'repost':
      case 'idea_status':
        return `${item.kind}:${item.postId}`
      case 'follow':
        return 'follow'
      case 'reply':
      case 'quote':
      case 'mention':
      case 'chess_challenge':
      case 'chess_game_started':
      case 'story_update':
      case 'community_announcement':
      case 'new_post':
      case 'gist_reminder':
        return `${item.kind}:${i}`
      case 'moderator_granted':
      case 'moderator_revoked':
        return `${item.kind}:${item.community}`
      default:
        // The other moderation notices: one line for all of a kind.
        return item.kind
    }
  }
  const groups = new Map<string, Group>()
  items.forEach((item, i) => {
    const key = keyOf(item, i)
    const group = groups.get(key) ?? { items: [], actors: [] }
    if (item.actor && !group.actors.includes(item.actor)) group.actors.push(item.actor)
    group.items.push(item)
    groups.set(key, group)
  })

  // A Gist reply opens as the conversation in focus (?reply=), the shape of gistReplyHref in apps/web/lib/thread-state.ts.
  const post = (id: string | null, gistId?: string | null) =>
    gistId ? `${webUrl}/gists/${gistId}${id ? `?reply=${id}#post-${id}` : ''}` : id ? `${webUrl}/p/${id}` : `${webUrl}/notifications`
  return [...groups.values()].map(({ items, actors }) => ({ ...describe(items[0]!, actors, items.length), items }))

  function describe(item: DigestItem, actors: string[], count: number): Omit<Line, 'items'> {
    const who = names(actors)
    const quote = KINDS_WITH_EXCERPT.includes(item.kind) && item.excerpt && !item.circle ? item.excerpt : null
    // "… in SDA Eleyi · 2009 set": where a circle's post is, instead of its words.
    const inCircle = item.circle ? ` in ${item.circle}` : ''
    const inApp = `${webUrl}/notifications`
    const plural = (n: number, one: string, many: string) => (n === 1 ? one : many)
    switch (item.kind) {
      case 'reply':
        return { headline: item.gistId ? `${who} replied in a Gist` : `${who} replied to your post${inCircle}`, quote, href: post(item.postId, item.gistId) }
      case 'quote':
        return { headline: `${who} quoted your post`, quote, href: post(item.postId, item.gistId) }
      case 'mention':
        return { headline: item.gistId ? `${who} mentioned you in a Gist` : `${who} mentioned you${inCircle}`, quote, href: post(item.postId, item.gistId) }
      case 'like':
        return { headline: `${who} liked your post${inCircle}`, quote, href: post(item.postId, item.gistId) }
      case 'repost':
        return { headline: `${who} reposted your post`, quote, href: post(item.postId, item.gistId) }
      case 'story_update':
        return { headline: `${who} added to their story${inCircle}`, quote, href: post(item.postId, item.gistId) }
      case 'community_announcement':
        return { headline: `${who} posted an announcement in ${item.community ?? 'a community'}`, quote, href: post(item.postId, item.gistId) }
      // The bell on their profile (docs/adr/0047). Pushed only, never emailed.
      case 'new_post':
        return { headline: `${who} posted`, quote, href: post(item.postId, item.gistId) }
      case 'follow':
        // One follower from a school you share: "@bayo, from your 2009 set, followed you" (docs/adr/0051).
        return {
          headline: `${who}${actors.length === 1 ? tieWords(item.detail) : ''} followed you`,
          quote: null,
          href: actors.length === 1 ? `${webUrl}/u/${actors[0]}` : inApp,
        }
      case 'post_removed':
        return { headline: `A moderator removed ${plural(count, 'one of your posts', `${count} of your posts`)}`, quote: null, href: inApp }
      case 'post_restored':
        return { headline: `A moderator restored ${plural(count, 'one of your posts', `${count} of your posts`)}`, quote: null, href: inApp }
      case 'post_labelled':
        return { headline: `A moderator marked ${plural(count, 'one of your posts', `${count} of your posts`)} as sensitive`, quote: null, href: inApp }
      // docs/adr/0049: the post stays up, with the label and a link to INEC's IReV.
      case 'post_unverified':
        return { headline: `A moderator labelled ${plural(count, 'one of your posts', `${count} of your posts`)} as an unverified result`, quote: null, href: inApp }
      case 'report_resolved':
        return { headline: `A moderator reviewed ${plural(count, 'a report', `${count} reports`)} you made`, quote: null, href: inApp }
      case 'account_reinstated':
        return { headline: 'Your account has been reinstated', quote: null, href: inApp }
      case 'avatar_removed':
        return { headline: 'A moderator removed your profile photo', quote: null, href: `${webUrl}/settings` }
      case 'profile_cleared':
        return { headline: 'A moderator cleared your name and bio', quote: null, href: `${webUrl}/settings` }
      case 'moderator_granted':
        return { headline: `You are now a moderator of ${item.community ?? 'a community'}`, quote: null, href: inApp }
      case 'moderator_revoked':
        return { headline: `You are no longer a moderator of ${item.community ?? 'a community'}`, quote: null, href: inApp }
      case 'idea_status':
        // Newest first, so this is the latest status.
        return { headline: ideaHeadline(item.idea ?? { kind: 'idea', yours: false }, item.idea?.status ?? null), quote, href: post(item.postId, item.gistId) }
      case 'chess_challenge':
        return {
          headline: `${who} challenged you to ${item.challenge?.phrase ?? 'a game of chess'}`,
          quote: null,
          href: item.challenge ? `${webUrl}/games/chess#challenge-${item.challenge.id}` : `${webUrl}/games/chess`,
        }
      case 'chess_game_started':
        return {
          headline: `${who} accepted your challenge. Your game has started`,
          quote: null,
          href: item.game ? `${webUrl}/games/chess/games/${item.game.id}` : `${webUrl}/games/chess`,
        }
      case 'keke_news':
        return { headline: kekeNewsHeadline(item.detail), quote: null, href: `${webUrl}/mod#keke-news` }
      case 'gist_reminder':
        return {
          headline: gistReminderHeadline(who, item.detail, item.gist?.scheduledFor),
          quote: item.gist?.title ?? null,
          href: item.gist ? `${webUrl}/gists/${item.gist.id}` : inApp,
        }
    }
  }
}

/**
 * The email for a member's waiting notifications, newest first. Written to be
 * read in a notification on a lock screen or in an inbox other people may see:
 * the subject never quotes a post, posts are quoted briefly and only where the
 * member can already see them (the caller leaves out anything blocked or taken
 * down), and a moderator's decision is stated plainly, with no post text and no
 * reason. The details are in the app.
 */
export function renderDigest(input: {
  handle: string
  items: DigestItem[]
  /** How many notifications there are in all, when `items` is only the newest of them. */
  total?: number
  webUrl: string
  unsubscribeUrl: string
}): Digest {
  const { handle, items, webUrl, unsubscribeUrl } = input
  const total = Math.max(input.total ?? items.length, items.length)
  const lines = linesFor(items, webUrl)
  const shown = lines.slice(0, LINES_MAX)
  // What is not listed, counted in notifications rather than lines.
  const hidden = total - shown.reduce((sum, line) => sum + line.items.length, 0)
  const more = hidden > 0

  const subject = total === 1 && lines[0] ? lines[0].headline : `${total} new notifications on HeyNaija`
  const settingsUrl = `${webUrl}/settings`
  const notificationsUrl = `${webUrl}/notifications`
  const why = `You are getting this because email notifications are on for @${handle} on HeyNaija.`

  const text = [
    `Here is what happened on HeyNaija, @${handle}.`,
    '',
    ...shown.flatMap((line) => [line.headline, ...(line.quote ? [`  “${line.quote}”`] : []), `  ${line.href}`, '']),
    ...(more ? [`...and ${hidden} more. See everything: ${notificationsUrl}`, ''] : []),
    '--',
    why,
    `Choose what we email you: ${settingsUrl}`,
    `Stop these emails with one click: ${unsubscribeUrl}`,
    'You will still see your notifications in HeyNaija.',
    '',
  ].join('\n')

  const rows = shown
    .map(
      (line, i) => `
      <tr><td${i < shown.length - 1 ? ` class="hn-rule" style="padding:12px 0;border-bottom:1px solid ${COLOR.hairline}"` : ' style="padding:12px 0 0"'}>
        <a class="hn-link" href="${escapeHtml(line.href)}" style="color:${COLOR.greenDeep};font-weight:600;text-decoration:none">${escapeHtml(line.headline)}</a>${
          line.quote ? `<br><span class="hn-muted" style="color:${COLOR.muted}">“${escapeHtml(line.quote)}”</span>` : ''
        }
      </td></tr>`,
    )
    .join('')
  const body = [
    paragraph(`Here is what happened, @${escapeHtml(handle)}.`, 'font-size:17px;font-weight:600'),
    `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;border-top:1px solid ${COLOR.hairline}" class="hn-rule">${rows}
      </table>`,
    more ? `<p class="hn-muted" style="margin:12px 0 0;color:${COLOR.muted}">...and ${hidden} more.</p>` : '',
    button('Open your notifications', notificationsUrl),
  ].join('\n')
  const footer = `${escapeHtml(why)} ${link('Choose what we email you', settingsUrl)}, or ${link('stop these emails with one click', unsubscribeUrl)}. You will still see your notifications in HeyNaija.`
  const html = emailFrame({ title: subject, // The subject already says it when there is one notification; the preview must add to it, and never quotes a post (ADR 0009).
    preheader: total === 1 ? `Here is what happened, @${handle}.` : lines[0] ? lines[0].headline : subject, body, footer })
  return { subject, text, html }
}
