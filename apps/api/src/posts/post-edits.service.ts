import { type Db, media, notifications, postHashtags, postMentions, posts, postVersions } from '@heynaija/db'
import { Inject, Injectable } from '@nestjs/common'
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm'
import { z } from 'zod'
import { inCircle } from '../circles/circle-access.js'
import { NOT_IN_CIRCLE } from '../circles/circle-errors.js'
import { type TextLink } from '../links/link-text.js'
import { notify } from '../notifications/notifications.service.js'
import { DB } from '../tokens.js'
import { findHashtags, type PostHashtag, recordHashtags } from './hashtags.js'
import { MENTIONS_NOTIFIED_MAX, recordMentions } from './mentions.js'
import { editableUntil, EDIT_MINUTES, EDITS_MAX, editsOf, votedOn } from './post-edits.js'
import { linkedText, linksOf, type PostLink, PostsService, postTextOrEmpty, textLinksInput } from './posts.service.js'

/** An edit as the API receives it: the post's new words, and its links behind words. */
export const editPostInput = z.object({ text: postTextOrEmpty, textLinks: textLinksInput })

/** Why a post was not edited, with the code and the words the apps show. */
export class PostEditError extends Error {
  constructor(
    readonly code: 'not_editable' | 'edit_time_over' | 'edits_used' | 'post_empty',
    message: string,
  ) {
    super(message)
  }
}

/**
 * What a post said at one time, newest first in a list. Its @handles are plain
 * text: who a handle led to then is not kept.
 */
export type PostVersion = {
  text: string
  links: PostLink[]
  hashtags: PostHashtag[]
  /** When it said this: the time it was posted, or edited to say it. */
  publishedAt: Date
}

/**
 * Editing a post (docs/adr/0059): its author can change its words for 60 minutes
 * after posting it, up to 5 times. Everyone sees that it was edited, and anyone who
 * can read the post can read what it said before.
 */
@Injectable()
export class PostEditsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(PostsService) private readonly posts: PostsService,
  ) {}

  /**
   * Changes the words of `authorId`'s own live post and keeps the ones they
   * replace. Its pictures, video, GIF, quoted post, likes and replies stay. Null
   * for a post that is not theirs to edit, as for one that is not there. Returns
   * the address its preview card is for when that changed, so the caller can ask
   * for the card.
   *
   * A member named for the first time is told, unless they were already told about
   * this post; at most `MENTIONS_NOTIFIED_MAX` are, over all its edits. An edit
   * rings no bells and is not announced again, and Keke does not answer it.
   */
  async edit(authorId: string, postId: string, { text, textLinks: asked }: { text: string; textLinks: TextLink[] }): Promise<{ newLink: string | null } | null> {
    const { textLinks, linkUrl } = linkedText(text, asked)
    return this.db.transaction(async (tx) => {
      // The row is locked, so two edits sent at once are counted, and kept, one after the other.
      const [post] = await tx
        .select({
          text: posts.text,
          textLinks: posts.textLinks,
          linkUrl: posts.linkUrl,
          gifId: posts.gifId,
          circleId: posts.circleId,
          createdAt: posts.createdAt,
          editedAt: posts.editedAt,
          replyParentId: posts.replyParentId,
          inTime: sql<boolean>`now() < ${editableUntil(sql`${posts.createdAt}`)}`,
        })
        .from(posts)
        .where(and(eq(posts.id, postId), eq(posts.authorId, authorId), isNull(posts.gistId), isNull(posts.deletedAt), isNull(posts.removedAt), isNull(posts.hiddenByHostAt)))
        .for('no key update')
      if (!post) return null
      if (post.replyParentId) throw new PostEditError('not_editable', 'Replies can’t be edited.')
      if (!post.inTime) throw new PostEditError('edit_time_over', `You can edit a post for ${EDIT_MINUTES} minutes after posting it. That time is over.`)

      // Read after the lock, so an edit that finished while this one waited is counted.
      const [now] = await tx
        .execute<{ used: number; voted: boolean; member: boolean; at: string }>(
          // The time comes from the database, which also dates posts and reports: the API's clock may differ.
          sql`select ${editsOf(sql`${postId}::uuid`)} as used, ${votedOn(sql`${postId}::uuid`)} as voted, clock_timestamp() as at,
            ${post.circleId ? inCircle(authorId, sql`${post.circleId}::uuid`) : sql`true`} as member`,
        )
        .then((r) => r.rows)
      if (now!.voted) throw new PostEditError('not_editable', 'Polls and ideas can’t be edited, because people have voted on what they say.')
      // Someone who left the circle no longer writes in it (docs/adr/0053).
      if (!now!.member) throw NOT_IN_CIRCLE()

      const links = textLinks.length ? textLinks : null
      // Saved with nothing changed: not an edit, so it uses none and marks nothing.
      if (text === post.text && JSON.stringify(sorted(links)) === JSON.stringify(sorted(post.textLinks))) return { newLink: null }
      if (now!.used >= EDITS_MAX) throw new PostEditError('edits_used', `A post can be edited ${EDITS_MAX} times. You’ve used them all.`)

      if (!text && !post.gifId) {
        const [attached] = await tx
          .select({ id: media.id })
          .from(media)
          .where(and(eq(media.postId, postId), inArray(media.status, ['ready', 'quarantined'])))
          .limit(1)
        if (!attached) throw new PostEditError('post_empty', 'A post needs some words. To remove it, delete it.')
      }

      const at = new Date(now!.at)
      await tx.insert(postVersions).values({
        postId,
        number: now!.used + 1,
        text: post.text,
        textLinks: post.textLinks,
        publishedAt: post.editedAt ?? post.createdAt,
        replacedAt: at,
      })
      await tx.update(posts).set({ text, textLinks: links, linkUrl, editedAt: at }).where(eq(posts.id, postId))

      await tx.delete(postHashtags).where(eq(postHashtags.postId, postId))
      await recordHashtags(tx, { id: postId, text })
      await tx.delete(postMentions).where(eq(postMentions.postId, postId))
      const named = await recordMentions(tx, { id: postId, authorId, text })
      if (named.length) await this.tellNewlyNamed(tx, { postId, authorId, circleId: post.circleId }, named)

      return { newLink: linkUrl !== post.linkUrl ? linkUrl : null }
    })
  }

  /** What the post says now and what it said before, newest first; null for a post the viewer cannot see. */
  async versions(viewerId: string | null, postId: string): Promise<PostVersion[] | null> {
    // The one place posts are read for display decides who may see it, now and before.
    const post = await this.posts.post(viewerId, postId)
    if (!post) return null
    const earlier = await this.db
      .select({ text: postVersions.text, textLinks: postVersions.textLinks, publishedAt: postVersions.publishedAt })
      .from(postVersions)
      .where(eq(postVersions.postId, postId))
      .orderBy(asc(postVersions.number))
    return [
      ...earlier.map(({ text, textLinks, publishedAt }) => ({ text, links: linksOf(text, textLinks), hashtags: findHashtags(text), publishedAt })),
      { text: post.text, links: post.links, hashtags: post.hashtags, publishedAt: post.editedAt ?? post.createdAt },
    ].reverse()
  }

  /** Tells the members an edit names who have not been told about the post, for whatever reason. */
  private async tellNewlyNamed(
    tx: Pick<Db, 'select' | 'execute' | 'insert'>,
    post: { postId: string; authorId: string; circleId: string | null },
    named: string[],
  ): Promise<void> {
    const told = await tx.select({ id: notifications.recipientId, kind: notifications.kind }).from(notifications).where(eq(notifications.postId, post.postId))
    const already = new Set(told.map((t) => t.id))
    let fresh = named.filter((id) => !already.has(id))
    if (post.circleId && fresh.length) {
      const { rows } = await tx.execute<{ id: string }>(sql`
        select m.id from unnest(${sql.param(fresh)}::uuid[]) as m(id) where ${inCircle(sql`m.id`, sql`${post.circleId}::uuid`)}`)
      const members = new Set(rows.map((r) => r.id))
      fresh = fresh.filter((id) => members.has(id))
    }
    const room = Math.max(0, MENTIONS_NOTIFIED_MAX - told.filter((t) => t.kind === 'mention').length)
    const tell = fresh.slice(0, room)
    if (tell.length) await notify(tx, tell.map((recipientId) => ({ recipientId, kind: 'mention' as const, actorId: post.authorId, postId: post.postId })))
  }
}

/** Links behind words in the order they come, with their keys in one order: JSON in the database keeps neither. */
const sorted = (links: readonly TextLink[] | null) =>
  [...(links ?? [])].sort((a, b) => a.start - b.start).map(({ start, length, url }) => ({ start, length, url }))
