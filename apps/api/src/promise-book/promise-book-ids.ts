/**
 * The Promise Book's account, as plain values so members and posts can use them
 * without depending on the rest of the Promise Book.
 */

/**
 * @promisebook: an official account. Nobody signs in to it. Site moderators write
 * its entries and updates from the Promise Book section of /mod, so that every
 * entry has one author who can always add updates, whoever posted it.
 */
export const PROMISE_BOOK_ID = 'b00c0000-0000-4000-8000-000000000001'
export const PROMISE_BOOK_HANDLE = 'promisebook'
/** Used only if a person already had `promisebook` before the account existed. */
export const PROMISE_BOOK_FALLBACK_HANDLE = 'promisebook_hn'

/** Handles nobody may take by signing up or renaming. */
export const PROMISE_BOOK_HANDLES: readonly string[] = [PROMISE_BOOK_HANDLE, PROMISE_BOOK_FALLBACK_HANDLE]

export const PROMISE_BOOK_NAME = 'Promise Book'

/** At most BIO_MAX (160) characters, like anyone's. */
export const PROMISE_BOOK_BIO =
  'What Nigeria’s leaders promised, in their own words, with sources. Written by HeyNaija’s moderators. Nobody signs in to it.'

/**
 * Replies on a Promise Book post are closed by limiting them to the accounts it
 * mentions. Its entries mention nobody, so nobody can reply.
 */
export const CLOSED_REPLIES = 'mentioned' as const
