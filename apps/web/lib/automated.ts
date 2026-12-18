import { ARBITER_ONLY } from './chess-arena'

/** Naija Today (ADR 0030): Keke's daily news; only Keke starts posts there. */
export const NAIJA_TODAY = 'naija-today'

/**
 * Communities where only one of HeyNaija's automated accounts starts posts, with
 * what their page says instead of a composer: The Arbiter's (ADR 0028) and Keke's.
 */
export const BOT_ONLY: Readonly<Record<string, string>> = {
  ...ARBITER_ONLY,
  [NAIJA_TODAY]: 'Posts here are Keke’s daily news, one each morning once a person has checked it. Reply under a headline to talk about it.',
}

/**
 * The Promise Book's account (promise-book-plan.md). It has the official badge,
 * but HeyNaija's site moderators write its posts from /mod, so the badge and the
 * profile say that instead of "automated".
 */
export const PROMISE_BOOK_HANDLES: readonly string[] = ['promisebook', 'promisebook_hn']

export const isPromiseBook = (handle: string) => PROMISE_BOOK_HANDLES.includes(handle)

/** What the profile and its preview picture call an account with the official badge. */
export const officialAccountLabel = (handle: string) => (isPromiseBook(handle) ? 'Official account' : 'Automated account')
