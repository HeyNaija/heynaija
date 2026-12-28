import { type Db, members, posts } from '@heynaija/db'
import { Inject, Injectable, Optional } from '@nestjs/common'
import { type SQL, sql } from 'drizzle-orm'
import { strangerToMinor } from '../governance/minors.js'
import { openToVisitors, topLevel, visibleAuthor } from '../posts/posts.service.js'
import { ALONE, SHARED_WORK, type SharedWork } from '../shared-work.js'
import type { Env } from '../env.js'
import { DB, ENV } from '../tokens.js'

// The posts and profiles the sitemap points search engines to
// (apps/web/app/sitemap/[file]/route.ts, docs/adr/0045): what a signed-out visitor
// may open, the same for whoever asks.
//
// Each list is cut into pages of at most SITEMAP_PAGE_SIZE, oldest first, so a new
// post or member lands on the last page and the older ones rarely change. Where
// each page ends is worked out in one pass over the list and kept for an hour
// (SITEMAP_KEPT_MS); each page is then read between the two keys around it (keyset,
// never an offset) and kept for an hour too. Only those pages exist, so no address
// makes the database do more than that once an hour, whoever asks and however often.

/** The most addresses one sitemap may hold: the protocol's limit, which Google and Bing keep to. */
export const SITEMAP_PAGE_SIZE = 50_000

/** A smaller page size, for tests. */
export const SITEMAP_PAGE = Symbol('SITEMAP_PAGE')

export const SITEMAP_KINDS = ['posts', 'profiles'] as const
export type SitemapKind = (typeof SITEMAP_KINDS)[number]

/** A post at /p/<id>, and when it was posted, or last edited (docs/adr/0059). */
export type SitemapPost = { id: string; at: string }
/** A profile at /u/<handle>, and when the newest post a visitor sees there was posted. */
export type SitemapProfile = { handle: string; at: string }

/** A row's place in its list: its time to the microsecond, as text, and its id. */
type Key = [at: string, id: string]

/** Where a list's pages end, worked out at `made`. The last page runs on past its start. */
type Pages = { made: string; pages: number; ends: Key[] }

/** A time as exact text, so a key keeps the database's microseconds (see cursor.ts). */
const exact = (at: SQL) => sql`to_char(${at} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`
/** A time to the second, as sitemaps give it. */
const toSecond = (at: SQL) => sql`to_char(${at} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`

/**
 * A post the sitemap lists, read from `posts` joined to its author in `members`:
 * one a visitor may open (`openToVisitors`, the post page's own rule), at the top
 * of its conversation (replies are found on their post's page). A sensitive
 * community's posts all carry its mark (`CommunitiesService.setSensitive`), so,
 * as on the post page, the mark keeps them out. Asking the community as well made
 * Postgres expect almost no rows and pick a plan that took 85 s for one page.
 */
const listedPost = sql`${topLevel} and ${openToVisitors}`

/**
 * A profile the sitemap lists, read from `members`: one a visitor finds in search
 * (`MembersService.search` with no viewer: active and not a minor, ADR 0020), with
 * at least one post a visitor sees there. The profile page keeps any other out of
 * search, so the sitemap names none.
 */
const listedProfile = sql`${visibleAuthor(null, sql`${members.id}`, sql`${members.active}`)} and not ${strangerToMinor(null, sql`${members.id}`)}`

/** The newest post a visitor sees on the profile in `members`, as `newest.at`. */
const newestPost = sql`cross join lateral (
  select ${posts.createdAt} as at from ${posts}
  where ${posts.authorId} = ${members.id} and ${openToVisitors}
  order by ${posts.createdAt} desc
  limit 1
) newest`

/** What each list is read from, which of its rows count, and the key it is ordered by. */
const LISTS: Record<SitemapKind, { from: SQL; where: SQL; at: SQL; id: SQL }> = {
  posts: {
    from: sql`${posts} join ${members} on ${members.id} = ${posts.authorId}`,
    where: listedPost,
    at: sql`${posts.createdAt}`,
    id: sql`${posts.id}`,
  },
  profiles: {
    from: sql`${members} ${newestPost}`,
    where: listedProfile,
    at: sql`${members.createdAt}`,
    id: sql`${members.id}`,
  },
}

@Injectable()
export class SitemapService {
  constructor(
    @Inject(DB) private readonly db: Db,
    // Several API processes work each page out once between them (docs/adr/0039).
    @Optional() @Inject(SHARED_WORK) private readonly shared: SharedWork = ALONE,
    // How long what is worked out is kept: an hour, unless the end-to-end tests say less.
    @Optional() @Inject(ENV) private readonly env: Pick<Env, 'SITEMAP_KEPT_MS'> = { SITEMAP_KEPT_MS: 3_600_000 },
    @Optional() @Inject(SITEMAP_PAGE) private readonly pageSize: number = SITEMAP_PAGE_SIZE,
  ) {}

  /** How many pages each list has. */
  async index(): Promise<Record<SitemapKind, number>> {
    const [postPages, profilePages] = await Promise.all([this.pages('posts'), this.pages('profiles')])
    return { posts: postPages.pages, profiles: profilePages.pages }
  }

  /** Page `page` (from 1) of the posts, oldest first; null when there is no such page. */
  posts(page: number): Promise<SitemapPost[] | null> {
    return this.page<SitemapPost>('posts', page)
  }

  /** Page `page` (from 1) of the profiles, by when each member joined; null when there is no such page. */
  profiles(page: number): Promise<SitemapProfile[] | null> {
    return this.page<SitemapProfile>('profiles', page)
  }

  private async page<T>(kind: SitemapKind, page: number): Promise<T[] | null> {
    const pages = await this.pages(kind)
    if (!Number.isInteger(page) || page < 1 || page > pages.pages) return null
    const after = pages.ends[page - 2] ?? null
    const until = pages.ends[page - 1] ?? null
    // Kept under the pages it belongs to, so a page never mixes two workings-out.
    const kept = await this.shared.once(`sitemap:${kind}:${pages.made}:${page}`, this.env.SITEMAP_KEPT_MS, async () =>
      Buffer.from(JSON.stringify(await this.read(kind, after, until))),
    )
    return JSON.parse(kept.toString()) as T[]
  }

  private async pages(kind: SitemapKind): Promise<Pages> {
    const kept = await this.shared.once(`sitemap:${kind}:pages`, this.env.SITEMAP_KEPT_MS, async () => Buffer.from(JSON.stringify(await this.workOutPages(kind))))
    return JSON.parse(kept.toString()) as Pages
  }

  /**
   * One pass over the list in key order, keeping the key of every
   * page-size-th row (where a page ends) and of the last row (how many
   * there are). Nothing else leaves the database.
   */
  private async workOutPages(kind: SitemapKind): Promise<Pages> {
    const list = LISTS[kind]
    const { rows } = await this.db.execute<{ n: number; at: string; id: string }>(sql`
      select r.n::int as n, ${exact(sql`r.at`)} as at, r.id from (
        select ${list.at} as at, ${list.id} as id,
          row_number() over w as n,
          lead(${list.id}) over w is null as last
        from ${list.from}
        where ${list.where}
        window w as (order by ${list.at}, ${list.id})
      ) r
      where r.n % ${this.pageSize} = 0 or r.last
      order by r.n`)
    const count = rows.at(-1)?.n ?? 0
    const ends = rows.filter((r) => r.n < count).map((r): Key => [r.at, r.id])
    return { made: new Date().toISOString(), pages: count === 0 ? 0 : ends.length + 1, ends }
  }

  /** The rows after `after` and up to `until` (either open when null), at most a page of them. */
  private async read(kind: SitemapKind, after: Key | null, until: Key | null): Promise<SitemapPost[] | SitemapProfile[]> {
    const list = LISTS[kind]
    const key = sql`(${list.at}, ${list.id})`
    const from = after ? sql`and ${key} > (${after[0]}::timestamptz, ${after[1]}::uuid)` : sql``
    const to = until ? sql`and ${key} <= (${until[0]}::timestamptz, ${until[1]}::uuid)` : sql``
    const fields = kind === 'posts' ? sql`${posts.id} as id, ${toSecond(sql`coalesce(${posts.editedAt}, ${posts.createdAt})`)} as at` : sql`${members.handle} as handle, ${toSecond(sql`newest.at`)} as at`
    const { rows } = await this.db.execute<SitemapPost | SitemapProfile>(sql`
      select ${fields}
      from ${list.from}
      where ${list.where} ${from} ${to}
      order by ${list.at}, ${list.id}
      limit ${this.pageSize}`)
    return rows as SitemapPost[] | SitemapProfile[]
  }
}
