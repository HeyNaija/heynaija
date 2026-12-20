import { type Db, memberOrgs, orgs, orgUnknowns, reports } from '@heynaija/db'
import { Inject, Injectable } from '@nestjs/common'
import { and, eq, sql, type SQL } from 'drizzle-orm'
import { decodeExactCursor, encodeExactCursor } from '../cursor.js'
import { countsAsAdult } from '../governance/adult-content.js'
import { isAdultFor } from '../governance/age.js'
import { ageStatusOf } from '../governance/governance.service.js'
import { avatarPath } from '../media/media.service.js'
import { isAutomated, isFounder } from '../members/badges.js'
import type { FollowListMember } from '../members/members.service.js'
import { DB } from '../tokens.js'
import { SchoolRefusedError } from './schools.service.js'
import { sameSet, sharedSetOf } from './sets.js'

// Find your set, step 2 (docs/adr/0051): who from your school you can see, and
// "I don't know this person". The rule every list keeps is that two members see
// each other, or neither does: each one's "Who can find you here" must let the
// other in, given whether their years overlap (or they share a set). So
// nobody can look through a set without being in it, shown to the same people.

/** The lists on a school's page: your set, the people around your years, and the rest of the school. */
export const PEOPLE_LISTS = ['set', 'years', 'school'] as const
export type PeopleList = (typeof PEOPLE_LISTS)[number]

/** One person in a list: who they are, how they and you relate, and their years at the school. */
export type SchoolPerson = FollowListMember & {
  startYear: number
  endYear: number
  leftEarly: boolean
  /** Who is who (docs/adr/0051): the name they went by there, and their class or course, if they gave them. */
  knownAs: string | null
  classOrCourse: string | null
}

/** A page of a list, newest first. `total` (first page only) is how many you can see in the whole list. */
export type PeoplePage = { members: SchoolPerson[]; cursor: string | null; total: number | null }

/** This many different members saying "I don't know this person" about one person at one school sends a report to site moderators. */
export const UNKNOWN_REPORT_AT = 3

/** The years of two entries overlap. */
const overlap = (a: string, b: string) => sql.raw(`(${b}.start_year <= ${a}.end_year and ${b}.end_year >= ${a}.start_year)`)

/** One member's choice lets the other see them, given whether their years overlap. */
const lets = (entry: string, overlaps: SQL) =>
  sql`(${sql.raw(entry)}.findable = 'org' or (${sql.raw(entry)}.findable = 'years' and ${overlaps}))`

/**
 * Years that count as together: they overlap, or they share a set (someone who left
 * early can pick the set they were in, whose last years they missed).
 */
const together = (a: string, b: string) => sql`(${overlap(a, b)} or ${sameSet(a, b)})`

/** Which list `b` is in, from `a`'s side: a set they share, or overlapping years outside `a`'s sets ("around your years"). */
const inList = (list: PeopleList, a: string, b: string): SQL => {
  switch (list) {
    case 'set':
      return sameSet(a, b)
    case 'years':
      return sql`(${overlap(a, b)} and not ${sameSet(a, b)})`
    case 'school':
      return sql`not ${together(a, b)}`
  }
}

/**
 * Whether `them` (a member_orgs row) and `me` (the viewer's row at the same school)
 * see each other: both choices let the other in, they are an active adult, and
 * neither blocked the other. The viewer's mutes and "I don't know this person"
 * leave people out of the viewer's lists only.
 */
const seeEachOther = (viewerId: string | SQL, me: string, them: string, person: string) => {
  const both = together(me, them)
  return sql`(
    ${sql.raw(them)}.member_id <> ${viewerId}
    and ${lets(them, both)} and ${lets(me, both)}
    and ${sql.raw(person)}.active and ${sql.raw(person)}.deleted_at is null
    and ${countsAsAdult(sql.raw(`${them}.member_id`))}
    and not exists(select 1 from blocks b where (b.blocker_id = ${viewerId} and b.blocked_id = ${sql.raw(them)}.member_id)
      or (b.blocker_id = ${sql.raw(them)}.member_id and b.blocked_id = ${viewerId})))`
}

const leftOut = (viewerId: string | SQL, them: string) => sql`(
  exists(select 1 from mutes mu where mu.muter_id = ${viewerId} and mu.muted_id = ${sql.raw(them)}.member_id)
  or exists(select 1 from org_unknowns u where u.member_id = ${viewerId} and u.org_id = ${sql.raw(them)}.org_id and u.other_id = ${sql.raw(them)}.member_id))`

/**
 * What a follow from `followerId` says to `followeeId` about a school they share
 * (the plan's decision 3, "Chidi, from your 2009 set, followed you"): `set:<org>:<year>`,
 * `years:<org>` or `school:<org>`, the closest tie where they see each other now,
 * or null. Kept as the notification's detail.
 */
export async function schoolTie(db: Pick<Db, 'execute'>, followerId: string, followeeId: string): Promise<string | null> {
  const { rows } = await db.execute<{ org_id: string; set_year: number | null; tie: 'set' | 'years' | 'school' }>(sql`
    select me.org_id, ${sql.raw(sharedSetOf('me', 'them'))} as set_year,
      case when ${sameSet('me', 'them')} then 'set' when ${overlap('me', 'them')} then 'years' else 'school' end as tie
    from member_orgs me
    join member_orgs them on them.org_id = me.org_id and them.member_id = ${followerId}
    join members m on m.id = them.member_id
    where me.member_id = ${followeeId}
      and ${countsAsAdult(sql`${followeeId}::uuid`)}
      and ${seeEachOther(sql`${followeeId}::uuid`, 'me', 'them', 'm')}
      and not exists(select 1 from org_unknowns u where u.member_id = ${followeeId} and u.org_id = me.org_id and u.other_id = them.member_id)
    order by case when ${sameSet('me', 'them')} then 0 when ${overlap('me', 'them')} then 1 else 2 end, me.created_at desc
    limit 1`)
  const best = rows[0]
  if (!best) return null
  return best.tie === 'set' ? `set:${best.org_id}:${best.set_year}` : `${best.tie}:${best.org_id}`
}

const MUST_BE_YOURS = () => new SchoolRefusedError('not_yours', 'Add this school to your schools to see who else was there.', 403)
const MUST_BE_FINDABLE = () =>
  new SchoolRefusedError(
    'only_me',
    'You see people from this school only while they can see you. Choose who can find you here first.',
    403,
  )
const NOT_FOUND = () => new SchoolRefusedError('not_found', 'That school is not here.', 404)
const PERSON_NOT_FOUND = () => new SchoolRefusedError('person_not_found', 'That person is not in your lists at this school.', 404)

@Injectable()
export class SchoolPeopleService {
  constructor(@Inject(DB) private readonly db: Db) {}

  private async mustBeAdult(memberId: string): Promise<void> {
    if (!isAdultFor(await ageStatusOf(this.db, memberId), 'find_your_set')) {
      throw new SchoolRefusedError('adults_only', 'Find your set is for members aged 18 and over.', 403)
    }
  }

  /** The school and your entry at it, or the refusal that says why you cannot see its people. */
  private async yourEntry(memberId: string, slug: string) {
    await this.mustBeAdult(memberId)
    const [org] = await this.db.select({ id: orgs.id }).from(orgs).where(eq(orgs.slug, slug))
    if (!org) throw NOT_FOUND()
    const [entry] = await this.db
      .select({ findable: memberOrgs.findable })
      .from(memberOrgs)
      .where(and(eq(memberOrgs.memberId, memberId), eq(memberOrgs.orgId, org.id)))
    if (!entry) throw MUST_BE_YOURS()
    return { orgId: org.id, findable: entry.findable }
  }

  /**
   * A page of one list at one of your schools, newest added first. Refused while the
   * school is not yours (`not_yours`) or you chose Only me there (`only_me`): you see
   * people only while they can see you.
   */
  async people(viewerId: string, slug: string, list: PeopleList, limit: number, cursor?: string): Promise<PeoplePage> {
    const { orgId, findable } = await this.yourEntry(viewerId, slug)
    if (findable === 'only_me') throw MUST_BE_FINDABLE()
    const after = cursor ? decodeExactCursor(cursor) : null
    const before = after
      ? sql`(them.created_at, them.member_id) < (${after[0]}::timestamptz, ${after[1]}::uuid)`
      : sql`true`
    const where = sql`them.org_id = ${orgId}
      and ${seeEachOther(viewerId, 'me', 'them', 'm')}
      and not ${leftOut(viewerId, 'them')}
      and ${inList(list, 'me', 'them')}`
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
        from member_orgs me
        join member_orgs them on them.org_id = me.org_id
        join members m on m.id = them.member_id
        where me.member_id = ${viewerId} and me.org_id = ${orgId} and ${where} and ${before}
        order by them.created_at desc, them.member_id desc
        limit ${limit + 1}`),
      cursor
        ? Promise.resolve(null)
        : this.db
            .execute<{ total: number }>(sql`
              select count(*)::int as total
              from member_orgs me
              join member_orgs them on them.org_id = me.org_id
              join members m on m.id = them.member_id
              where me.member_id = ${viewerId} and me.org_id = ${orgId} and ${where}`)
            .then((r) => r.rows[0]?.total ?? 0),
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

  /**
   * "I don't know this person": hides `handle` from your lists at this school. Only
   * someone you can see there now, so nobody can mark people they were never shown.
   * When UNKNOWN_REPORT_AT different members have said it about one person at one
   * school, site moderators get one report about them, with no reporter named.
   */
  async hide(viewerId: string, slug: string, handle: string): Promise<void> {
    const { orgId, findable } = await this.yourEntry(viewerId, slug)
    if (findable === 'only_me') throw MUST_BE_FINDABLE()
    const { rows } = await this.db.execute<{ id: string }>(sql`
      select them.member_id as id
      from member_orgs me
      join member_orgs them on them.org_id = me.org_id
      join members m on m.id = them.member_id
      where me.member_id = ${viewerId} and me.org_id = ${orgId} and lower(m.handle) = lower(${handle})
        and ${seeEachOther(viewerId, 'me', 'them', 'm')}
      limit 1`)
    const otherId = rows[0]?.id
    if (!otherId) throw PERSON_NOT_FOUND()
    await this.db.transaction(async (tx) => {
      const added = await tx.insert(orgUnknowns).values({ memberId: viewerId, orgId, otherId }).onConflictDoNothing().returning()
      if (!added.length) return
      // One at a time per person and school, so two at once cannot both find the
      // count short of the line, or both send the report.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`org_unknowns:${orgId}:${otherId}`}, 0))`)
      const {
        rows: [state],
      } = await tx.execute<{ said: number; reported: boolean; name: string | null }>(sql`
        select (select count(*)::int from org_unknowns u where u.org_id = ${orgId} and u.other_id = ${otherId}) as said,
          exists(select 1 from reports r where r.member_id = ${otherId} and r.reporter_id is null
            and r.details like ${`%${reportMark(slug)}%`}) as reported,
          (select n.name from org_names n where n.org_id = ${orgId} and not n.short_form
            order by (n.to_year is null) desc, n.to_year desc, n.created_at limit 1) as name`)
      if (!state || state.said < UNKNOWN_REPORT_AT || state.reported) return
      await tx.insert(reports).values({
        reporterId: null,
        memberId: otherId,
        reason: 'other',
        details: `Find your set: ${state.said} members who went to ${state.name ?? 'a school'} said they do not know this person ${reportMark(slug)}. Check that they went there.`,
      })
    })
  }

  /** Shows someone again in your lists at this school, or everyone you hid there (`handle` null). */
  async unhide(viewerId: string, slug: string, handle: string | null): Promise<void> {
    const { orgId } = await this.yourEntry(viewerId, slug)
    if (handle === null) {
      await this.db.delete(orgUnknowns).where(and(eq(orgUnknowns.memberId, viewerId), eq(orgUnknowns.orgId, orgId)))
      return
    }
    await this.db.execute(sql`
      delete from org_unknowns u using members m
      where u.member_id = ${viewerId} and u.org_id = ${orgId} and m.id = u.other_id and lower(m.handle) = lower(${handle})`)
  }
}

/** How a report from "I don't know this person" names its school, so one person is reported once per school. */
const reportMark = (slug: string) => `(/schools/${slug})`
