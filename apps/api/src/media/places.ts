import { posts } from '@heynaija/db'
import { sql } from 'drizzle-orm'
import type { Bucket } from './object-store.js'

/**
 * The three places a published file can be, by its key (such as
 * `posts/<id>/640.webp` or `videos/<id>/hls/240/piece-000.m4s`):
 *
 * - `public`: the media bucket, read by anyone, cached by Cloudflare for a year;
 * - `private`: the uploads bucket under `sensitive/`, for a post marked sensitive
 *   (ADR 0025) or posted in a circle (docs/adr/0053), read only through a signed
 *   URL the API gives viewers allowed to see the post;
 * - `quarantine`: the uploads bucket under `quarantine/`, what moderators took
 *   down, kept as evidence and never served.
 *
 * No lifecycle rule may touch `sensitive/` or `quarantine/`
 * (docs/deployment/cloudflare-r2.md).
 */
export type Place = 'public' | 'private' | 'quarantine'

export const SENSITIVE_PREFIX = 'sensitive/'

/** The bucket and key a published file has in `place`. */
export const placed = (place: Place, key: string): readonly [Bucket, string] =>
  place === 'public' ? ['media', key] : place === 'private' ? ['uploads', `${SENSITIVE_PREFIX}${key}`] : ['uploads', `quarantine/${key}`]

/** Where a ready post's files belong: in private while it is marked sensitive or in a circle (`keptPrivate`). */
export const placeFor = (marked: boolean): Place => (marked ? 'private' : 'public')

/**
 * Whether a post's files are kept in the private place, for a query with `posts`
 * in scope: while it is marked sensitive (ADR 0025), and always for a post in a
 * circle, which only its members may see (docs/adr/0053).
 */
export const keptPrivate = sql<boolean>`(${posts.adultLabel} is not null or ${posts.circleId} is not null)`
