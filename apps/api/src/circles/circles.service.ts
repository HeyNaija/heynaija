import type { Db } from '@heynaija/db'
import { Inject, Injectable } from '@nestjs/common'
import { type SQL, sql } from 'drizzle-orm'
import { decodeExactCursor, encodeExactCursor } from '../cursor.js'
import { countsAsAdult } from '../governance/adult-content.js'
import { isAdultFor } from '../governance/age.js'
import { ageStatusOf } from '../governance/governance.service.js'
import { avatarPath } from '../media/media.service.js'
import { isAutomated, isFounder } from '../members/badges.js'
import { type PostPage, PostsService } from '../posts/posts.service.js'
import type { SchoolPerson } from '../schools/school-people.js'
import { nameIn } from '../schools/schools.service.js'
import { setYearOf } from '../schools/sets.js'
import { DB } from '../tokens.js'
import { circleAsNow, circleMemberIds, circleNameOf, type CircleKind, entryLetsIn, postedIn } from './circle-access.js'
import { CircleRefusedError, NOT_IN_CIRCLE } from './circle-errors.js'

// Circles (docs/adr/0053): a private place for each set and for each whole school,
// where only the people in it read and write. Who is in one is worked out from
// member_orgs each time (circle-access.ts); this module lists a member's circles,
// a circle's posts and people, and keeps their choices about each one.

/** One of your circles, as Your circles and a circle's page show it. */
export type CircleView = {
  id: string
  kind: CircleKind
  /** The year the set finished; null for the all-years circle. */
  year: number | null
  /** "SDA Secondary School, Eleyi · 2009 set". */
  name: string
  school: { slug: string; name: string }
  /** How many are in it now, you included, leaving out anyone blocked either way. */
  members: number
  /** False after "Leave this circle", until "Join again". */
  joined: boolean
  /** "Show in my Following feed". */
  inFollowing: boolean
  /** When its newest post was written, if it has any you could see. */
  lastPostAt: string | null
}

/** A page of a circle's people: the newest to add the school first. `total` (first page only) is how many you see. */
export type CirclePeoplePage = { members: SchoolPerson[]; cursor: string | null; total: number | null }

const LEFT = () => new CircleRefusedError('left_circle', 'You left this circle. Join it again to see its posts and people.', 403)

type CircleRow = {
  id: string
  kind: CircleKind
  year: number | null
  name: string
  school_slug: string
  school_name: string
  members: number
  left: boolean
  in_following: boolean
  last_post_at: string | null
}

@Injectable()
export class CirclesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(PostsService) private readonly posts: PostsService,
  ) {}

  private async mustBeAdult(memberId: string): Promise<void> {
    if (!isAdultFor(await ageStatusOf(this.db, memberId), 'find_your_set')) {
      throw new CircleRefusedError('adults_only', 'Circles are for members aged 18 and over.', 403)
    }
  }

  /**
   * The circles `viewerId`'s schools put them in, left ones included (to join again):
   * at each school, their set's circle while they are in a set there (docs/adr/0051; both, in two sets)
   * and chose My years or Anyone from this school, and the all-years circle while they chose Anyone from
   * this school. A circle is made here the first time anyone in it asks.
   */
  async mine(viewerId: string): Promise<CircleView[]> {
    await this.mustBeAdult(viewerId)
    await this.db.execute(sql`
      insert into circles (org_id, kind, year)
      select mo.org_id, 'set', s.year from member_orgs mo join orgs o on o.id = mo.org_id and o.merged_into is null
      cross join lateral (values (${sql.raw(setYearOf('mo'))}), (mo.other_set_year)) s(year)
      where mo.member_id = ${viewerId} and s.year is not null and mo.findable in ('years', 'org')
      on conflict (org_id, year) where kind = 'set' do nothing`)
    await this.db.execute(sql`
      insert into circles (org_id, kind, year)
      select mo.org_id, 'all_years', null from member_orgs mo join orgs o on o.id = mo.org_id and o.merged_into is null
      where mo.member_id = ${viewerId} and mo.findable = 'org'
      on conflict (org_id) where kind = 'all_years' do nothing`)
    const { rows } = await this.db.execute<CircleRow>(sql`
      ${this.columns(viewerId)}
      where c.merged_into is null
      order by mo.created_at desc, (c.kind = 'set') desc, c.year desc`)
    return rows.map(toView)
  }

  /** One of your circles, left or not. NOT_IN_CIRCLE when your school does not put you in it, or it is not there. */
  async circle(viewerId: string, circleId: string): Promise<CircleView> {
    await this.mustBeAdult(viewerId)
    const [row] = await this.db
      .execute<CircleRow>(sql`${this.columns(viewerId)} where c.id = ${circleAsNow(sql`${circleId}::uuid`)}`)
      .then((r) => r.rows)
    if (!row) throw NOT_IN_CIRCLE()
    return toView(row)
  }

  /**
   * The columns of `CircleView` for the viewer's circles, from `circles c` joined to
   * the viewer's entry at its school (`mo`), which must put them in it.
   */
  private columns(viewerId: string) {
    return sql`
      select c.id, c.kind, c.year, ${circleNameOf(sql`c.id`)} as name,
        o.slug as school_slug, ${nameIn(sql`o.id`, sql`c.year`)} as school_name,
        (select count(*)::int from members cm where cm.id in ${circleMemberIds(sql`c.id`)}
          and cm.active and cm.deleted_at is null and ${countsAsAdult(sql`cm.id`)}
          and (cm.id = ${viewerId} or not exists(select 1 from blocks b
            where (b.blocker_id = ${viewerId} and b.blocked_id = cm.id) or (b.blocker_id = cm.id and b.blocked_id = ${viewerId})))) as members,
        coalesce(cc.left_at is not null, false) as left,
        coalesce(cc.in_following, true) as in_following,
        -- When it was last posted in, for someone in it: by someone they would see, and nothing once they left.
        case when cc.left_at is null then (select to_char(max(p.created_at) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
          from posts p join members pa on pa.id = p.author_id and pa.active
          where p.circle_id in (${postedIn(sql`c.id`)}) and p.deleted_at is null and p.removed_at is null
            and not exists(select 1 from blocks pb
              where (pb.blocker_id = ${viewerId} and pb.blocked_id = p.author_id) or (pb.blocker_id = p.author_id and pb.blocked_id = ${viewerId}))) end as last_post_at
      from circles c
      join orgs o on o.id = c.org_id
      join member_orgs mo on mo.org_id = c.org_id and mo.member_id = ${viewerId} and ${entryLetsIn('c', 'mo')}
      left join circle_choices cc on cc.circle_id = c.id and cc.member_id = ${viewerId}`
  }

  /** Refuses unless `viewerId` is in the circle now; answers the circle it counts as. */
  private async mustBeIn(viewerId: string, circleId: string): Promise<string> {
    const circle = await this.circle(viewerId, circleId)
    if (!circle.joined) throw LEFT()
    return circle.id
  }

  /** A circle's posts, newest first, only for someone in it. */
  async postsOf(viewerId: string, circleId: string, limit: number, cursor?: string): Promise<PostPage> {
    const id = await this.mustBeIn(viewerId, circleId)
    return this.posts.circlePosts(viewerId, id, limit, cursor)
  }

  /**
   * Who else is in a circle, with who is who, only for someone in it: the newest to
   * add the school first. Everyone in a circle can see everyone else in it (each
   * chose who can find them there), less anyone blocked either way, and the viewer's
   * own mutes and "I don't know this person".
   */
  async people(viewerId: string, circleId: string, limit: number, cursor?: string): Promise<CirclePeoplePage> {
    const id = await this.mustBeIn(viewerId, circleId)
    const after = cursor ? decodeExactCursor(cursor) : null
    const before = after ? sql`(them.created_at, them.member_id) < (${after[0]}::timestamptz, ${after[1]}::uuid)` : sql`true`
    const where = sql`them.member_id in ${circleMemberIds(sql`${id}::uuid`)}
      and them.member_id <> ${viewerId}
      and m.active and m.deleted_at is null and ${countsAsAdult(sql`them.member_id`)}
      and not exists(select 1 from blocks b where (b.blocker_id = ${viewerId} and b.blocked_id = them.member_id)
        or (b.blocker_id = them.member_id and b.blocked_id = ${viewerId}))
      and not exists(select 1 from mutes mu where mu.muter_id = ${viewerId} and mu.muted_id = them.member_id)
      and not exists(select 1 from org_unknowns u where u.member_id = ${viewerId} and u.org_id = them.org_id and u.other_id = them.member_id)`
    const from = sql`from circles c join member_orgs them on them.org_id = c.org_id join members m on m.id = them.member_id
      where c.id = ${id}::uuid and ${where}`
    const [{ rows }, total] = await Promise.all([
      this.db.execute<{
        person: string
        handle: string
        display_name: string | null
        avatar_media_id: string | null
        bio: string
        founder: boolean
        automated_badge: boolean
        follows_you: boolean
        viewer_follows: boolean
        start_year: number
        end_year: number
        left_early: boolean
        known_as: string | null
        class_or_course: string | null
        cursor_at: string
      }>(sql`
        select them.member_id as person, m.handle, m.display_name, m.avatar_media_id, m.bio,
          ${isFounder(sql`m.id`)} as founder, ${isAutomated(sql`m.id`)} as automated_badge,
          exists(select 1 from follows fy where fy.follower_id = m.id and fy.followee_id = ${viewerId}) as follows_you,
          exists(select 1 from follows vf where vf.follower_id = ${viewerId} and vf.followee_id = m.id) as viewer_follows,
          them.start_year, them.end_year, them.left_early, them.known_as, them.class_or_course,
          to_char(them.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as cursor_at
        ${from} and ${before}
        order by them.created_at desc, them.member_id desc
        limit ${limit + 1}`),
      cursor
        ? Promise.resolve(null)
        : this.db.execute<{ total: number }>(sql`select count(*)::int as total ${from}`).then((r) => r.rows[0]?.total ?? 0),
    ])
    const shown = rows.slice(0, limit)
    const last = shown.at(-1)
    return {
      members: shown.map((r) => ({
        handle: r.handle,
        displayName: r.display_name,
        avatar: avatarPath(r.avatar_media_id),
        founder: r.founder,
        bio: r.bio,
        // The NIN tick stays off while NIN verification is (AGENTS.md, governance switches).
        identityBadge: false,
        automatedBadge: r.automated_badge,
        followsYou: r.follows_you,
        viewerFollows: r.viewer_follows,
        isSelf: false,
        startYear: r.start_year,
        endYear: r.end_year,
        leftEarly: r.left_early,
        knownAs: r.known_as,
        classOrCourse: r.class_or_course,
      })),
      cursor: rows.length > limit && last ? encodeExactCursor(last.cursor_at, last.person) : null,
      total,
    }
  }

  /** "Leave this circle": out of it until "Join again", whatever your school says. Idempotent. */
  async leave(viewerId: string, circleId: string): Promise<void> {
    const circle = await this.circle(viewerId, circleId)
    await this.choose(viewerId, circle.id, sql`left_at = coalesce(circle_choices.left_at, now())`, sql`now()`, sql`true`)
  }

  /** "Join again": back in a circle you left, while your school still puts you in it. Idempotent. */
  async join(viewerId: string, circleId: string): Promise<void> {
    const circle = await this.circle(viewerId, circleId)
    await this.choose(viewerId, circle.id, sql`left_at = null`, sql`null`, sql`true`)
  }

  /** "Show in my Following feed", on or off, for one of your circles. */
  async setInFollowing(viewerId: string, circleId: string, on: boolean): Promise<void> {
    const circle = await this.circle(viewerId, circleId)
    await this.choose(viewerId, circle.id, sql`in_following = ${on}`, sql`null`, sql`${on}`)
  }

  /** Writes one of the viewer's choices about a circle: `set` on a row there already, the values on a new one. */
  private async choose(viewerId: string, circleId: string, set: SQL, leftAt: SQL, inFollowing: SQL): Promise<void> {
    await this.db.execute(sql`
      insert into circle_choices (circle_id, member_id, left_at, in_following, updated_at)
      values (${circleId}::uuid, ${viewerId}::uuid, ${leftAt}, ${inFollowing}, now())
      on conflict (circle_id, member_id) do update set ${set}, updated_at = now()`)
  }
}

const toView = (r: CircleRow): CircleView => ({
  id: r.id,
  kind: r.kind,
  year: r.year,
  name: r.name,
  school: { slug: r.school_slug, name: r.school_name },
  members: r.members,
  joined: !r.left,
  inFollowing: r.in_following,
  lastPostAt: r.last_post_at,
})
