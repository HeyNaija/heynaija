import { ARBITER_ID, ARBITER_ONLY, RESERVED_HANDLES as ARBITER_HANDLES } from '../games/chess/arena-ids.js'
import { KEKE_HANDLES, KEKE_ID, NAIJA_TODAY_REFUSAL, NAIJA_TODAY_SLUG } from '../keke/keke-ids.js'
import { PROMISE_BOOK_HANDLES } from '../promise-book/promise-book-ids.js'

/**
 * HeyNaija's own automated accounts in one place: The Arbiter (docs/adr/0028)
 * and Keke (docs/adr/0030). Members and posts read these, not each account's
 * own file, so a new one is added here once. The Promise Book's account has the
 * same badge, but people write its posts (site moderators, from /mod), so only
 * its handles are here.
 */

/**
 * The automated accounts themselves. They have no age on record: what they post is written by
 * HeyNaija's code, never by a member, so a community marked sensitive is open to them to post in
 * (ADR 0020, question 8), as The Arbiter does for a Trivia round there. Those posts carry the
 * community's mark like any other.
 */
export const AUTOMATED_IDS: ReadonlySet<string> = new Set([ARBITER_ID, KEKE_ID])

/** Handles nobody may take by signing up or renaming. */
export const RESERVED_HANDLES: readonly string[] = [...ARBITER_HANDLES, ...KEKE_HANDLES, ...PROMISE_BOOK_HANDLES]

/** A community where only one automated account starts posts, and what anyone else trying is told. */
export type BotOnlyCommunity = { authorId: string; refusal: string }

/** Communities where only an automated account starts posts; members reply. */
export const BOT_ONLY: Readonly<Record<string, BotOnlyCommunity>> = {
  ...Object.fromEntries(Object.entries(ARBITER_ONLY).map(([slug, refusal]) => [slug, { authorId: ARBITER_ID, refusal }])),
  [NAIJA_TODAY_SLUG]: { authorId: KEKE_ID, refusal: NAIJA_TODAY_REFUSAL },
}
