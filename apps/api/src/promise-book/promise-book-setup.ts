import { type Db, members, profileBadges } from '@heynaija/db'
import type { Logger } from '@nestjs/common'
import { and, eq, ne } from 'drizzle-orm'
import { PROMISE_BOOK_BIO, PROMISE_BOOK_FALLBACK_HANDLE, PROMISE_BOOK_HANDLE, PROMISE_BOOK_ID, PROMISE_BOOK_NAME } from './promise-book-ids.js'

/**
 * Makes the Promise Book's account and gives it the official badge, if they are
 * not there yet, as Keke's is made (keke-setup.ts), so every environment gets it
 * without a seed. Safe to run any number of times, and never changes anything a
 * person has: if someone already holds `promisebook`, the account takes
 * `promisebook_hn`. The badge is the `automated` kind, which the website and the
 * apps word for this account as written by HeyNaija's moderators.
 */
export async function ensurePromiseBook(db: Db, logger?: Pick<Logger, 'warn'>): Promise<void> {
  const [existing] = await db.select({ id: members.id }).from(members).where(eq(members.id, PROMISE_BOOK_ID))
  if (!existing) {
    const [taken] = await db
      .select({ id: members.id })
      .from(members)
      .where(and(eq(members.handle, PROMISE_BOOK_HANDLE), ne(members.id, PROMISE_BOOK_ID)))
    if (taken) logger?.warn(`a member already has @${PROMISE_BOOK_HANDLE}; the Promise Book is @${PROMISE_BOOK_FALLBACK_HANDLE}`)
    await db
      .insert(members)
      .values({
        id: PROMISE_BOOK_ID,
        handle: taken ? PROMISE_BOOK_FALLBACK_HANDLE : PROMISE_BOOK_HANDLE,
        displayName: PROMISE_BOOK_NAME,
        bio: PROMISE_BOOK_BIO,
        onboardedAt: new Date(),
        emailNotifications: false,
      })
      .onConflictDoNothing()
  }
  await db.insert(profileBadges).values({ memberId: PROMISE_BOOK_ID, kind: 'automated' }).onConflictDoNothing()
  await db.update(members).set({ bio: PROMISE_BOOK_BIO }).where(eq(members.id, PROMISE_BOOK_ID))
}
