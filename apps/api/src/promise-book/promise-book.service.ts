import { type Db, moderationActions, posts } from '@heynaija/db'
import { Inject, Injectable } from '@nestjs/common'
import { sql } from 'drizzle-orm'
import type { AppEnv } from '../env.js'
import { FeatureFlags } from '../flags/feature-flags.js'
import { ModerationService, NotAModeratorError } from '../moderation/moderation.service.js'
import { PostsService } from '../posts/posts.service.js'
import { DB } from '../tokens.js'
import { CLOSED_REPLIES, PROMISE_BOOK_ID } from './promise-book-ids.js'

/** Where the environment comes from, so tests can say which one they are. */
export const PROMISE_BOOK_ENV = Symbol('PROMISE_BOOK_ENV')

/** An entry's story, as the public pages need it: when it was posted and its latest update. */
export type EntryStory = {
  id: string
  postedAt: string
  /** Live updates, as the story shows them. */
  updates: number
  /** The newest live update's time, or null with none. */
  lastUpdateAt: string | null
}

/** An entry as site moderators see it on /mod: its first line, to choose it by, and where replies stand. */
export type DeskEntry = EntryStory & { firstLine: string; repliesOpen: boolean }

/** The Promise Book section of /mod. */
export type Desk = {
  entries: DeskEntry[]
  /** Every Promise Book post (entries and updates; each is its own conversation), by whether anyone can reply. */
  replies: { open: number; closed: number }
}

/** The Promise Book is not open to this moderator (its flag). The routes answer as if they did not exist. */
export class PromiseBookClosedError extends Error {}

/** The longest first line shown on /mod to pick an entry by. */
const FIRST_LINE_MAX = 120

/** Promise Book posts as readers have them: not deleted, not taken down. Updates are top-level posts too. */
const ownLive = sql`p.author_id = ${PROMISE_BOOK_ID}::uuid and p.reply_parent_id is null and p.gist_id is null
  and p.deleted_at is null and p.removed_at is null and p.hidden_by_host_at is null`

const firstLine = (text: string) => {
  const line = (text.split('\n').find((l) => l.trim()) ?? '').trim()
  return line.length > FIRST_LINE_MAX ? `${line.slice(0, FIRST_LINE_MAX - 1).trimEnd()}…` : line
}

/**
 * The Promise Book (promise-book-plan.md): leader pages on the website, built
 * from a data file there, whose entries are stories posted by one shared
 * account, @promisebook, so an entry can always be updated whoever posted it.
 *
 * Nobody signs in to that account. Site moderators post as it from /mod: a new
 * entry, an update to one of its stories, and closing or opening replies on all
 * its posts at once for the quiet days before each vote. Each of these is in the
 * moderation log under the moderator's name. Followers of a story are told of
 * each update as for any story (docs/adr/0024).
 *
 * Behind the promiseBook flag: read for everyone for the public pages, per
 * moderator for /mod, so an allow-list lets moderators post before the pages open.
 */
@Injectable()
export class PromiseBookService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(PostsService) private readonly posts: PostsService,
    @Inject(ModerationService) private readonly moderation: ModerationService,
    @Inject(FeatureFlags) private readonly flags: FeatureFlags,
    @Inject(PROMISE_BOOK_ENV) private readonly appEnv: AppEnv,
  ) {}

  /**
   * For the public pages: whether they are open, whether pages not yet checked
   * may show (everywhere but production), and each entry's story. While closed,
   * nothing else is said.
   */
  async about(): Promise<{ open: boolean; drafts: boolean; entries: EntryStory[] }> {
    if (!(await this.flags.isEnabled('promiseBook', null))) return { open: false, drafts: false, entries: [] }
    const entries = (await this.stories()).map(({ id, postedAt, updates, lastUpdateAt }) => ({ id, postedAt, updates, lastUpdateAt }))
    return { open: true, drafts: this.appEnv !== 'production', entries }
  }

  /** The section on /mod: the entries, newest first, and where replies stand. */
  async desk(actorId: string): Promise<Desk> {
    await this.requireDesk(actorId)
    const [entries, replies] = await Promise.all([this.stories(), this.replyCounts()])
    return { entries, replies }
  }

  /** A new entry: a story's first post. Its replies start closed while every other post's are. */
  async newEntry(actorId: string, text: string): Promise<{ id: string; linkUrl: string | null }> {
    await this.requireDesk(actorId)
    const { open, closed } = await this.replyCounts()
    return this.posts.create(PROMISE_BOOK_ID, text, {
      replyAudience: closed > 0 && open === 0 ? CLOSED_REPLIES : 'everyone',
      alongside: (tx, id) => tx.insert(moderationActions).values({ actorId, action: 'promise_book_entry', postId: id }).then(() => undefined),
    })
  }

  /**
   * An update to one of the Promise Book's stories. It takes the story's reply
   * setting, and its followers are told. Not one of its stories, or gone:
   * StoryNotFoundError, from PostsService.
   */
  async addUpdate(actorId: string, storyId: string, text: string): Promise<{ id: string; linkUrl: string | null }> {
    await this.requireDesk(actorId)
    return this.posts.create(PROMISE_BOOK_ID, text, {
      storyOf: storyId,
      alongside: (tx, id) => tx.insert(moderationActions).values({ actorId, action: 'promise_book_update', postId: id }).then(() => undefined),
    })
  }

  /**
   * Opens or closes replies on every Promise Book post at once: each entry and
   * each update is a conversation of its own. Replies already there stay.
   * Returns how many posts changed.
   */
  async setReplies(actorId: string, open: boolean): Promise<{ changed: number }> {
    await this.requireDesk(actorId)
    return this.db.transaction(async (tx) => {
      const { rowCount } = await tx.execute(sql`
        update posts p set reply_audience = ${open ? 'everyone' : CLOSED_REPLIES}
        where ${ownLive} and p.reply_audience <> ${open ? 'everyone' : CLOSED_REPLIES}`)
      const changed = rowCount ?? 0
      await tx.insert(moderationActions).values({
        actorId,
        action: open ? 'promise_book_open_replies' : 'promise_book_close_replies',
        note: `${changed} ${changed === 1 ? 'post' : 'posts'}`,
      })
      return { changed }
    })
  }

  /** Site moderators the flag is on for. Anyone else: not a moderator, or not open to them. */
  private async requireDesk(actorId: string): Promise<void> {
    if (!(await this.moderation.scope(actorId)).siteWide) throw new NotAModeratorError()
    if (!(await this.flags.isEnabled('promiseBook', actorId))) throw new PromiseBookClosedError()
  }

  /** Every entry (a Promise Book post that is not itself an update), newest first. */
  private async stories(): Promise<DeskEntry[]> {
    const { rows } = await this.db.execute<{
      id: string
      text: string
      created_at: Date | string
      story_updates: number
      last_update_at: Date | string | null
      reply_audience: string
    }>(sql`
      select p.id, p.text, p.created_at, p.story_updates, p.reply_audience,
        (select max(u.created_at) from ${posts} u
          where u.story_id = p.id and u.deleted_at is null and u.removed_at is null and u.hidden_by_host_at is null) as last_update_at
      from ${posts} p
      where ${ownLive} and p.story_id is null
      order by p.created_at desc, p.id desc`)
    const iso = (at: Date | string) => new Date(at).toISOString()
    return rows.map((r) => ({
      id: r.id,
      postedAt: iso(r.created_at),
      updates: Number(r.story_updates),
      lastUpdateAt: r.last_update_at ? iso(r.last_update_at) : null,
      firstLine: firstLine(r.text),
      repliesOpen: r.reply_audience === 'everyone',
    }))
  }

  private async replyCounts(): Promise<{ open: number; closed: number }> {
    const { rows } = await this.db.execute<{ open: number; closed: number }>(sql`
      select count(*) filter (where p.reply_audience = 'everyone')::int as open,
        count(*) filter (where p.reply_audience <> 'everyone')::int as closed
      from ${posts} p where ${ownLive}`)
    return { open: Number(rows[0]?.open ?? 0), closed: Number(rows[0]?.closed ?? 0) }
  }
}
