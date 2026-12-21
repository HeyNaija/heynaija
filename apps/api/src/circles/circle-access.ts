import type { CIRCLE_KINDS } from '@heynaija/db'
import { type SQL, sql } from 'drizzle-orm'
import { countsAsAdult } from '../governance/adult-content.js'
import { nameIn } from '../schools/schools.service.js'
import { inSet } from '../schools/sets.js'

// Circles (docs/adr/0053): who is in one, and the one test for whether a post in a
// circle may reach someone. Membership is never stored. It is read from the
// member's entry at the circle's school (member_orgs) each time, so adding the
// school, changing years or "Who can find you here", removing it, a merge and
// "This isn't my school" all count at once, and nothing can drift:
//
// - a set's circle (the 2009 set): everyone in that set there (the year they
//   finished, or a set they picked: docs/adr/0051; someone in two sets is in both
//   circles) who chose My years or Anyone from this school;
// - the all-years circle: everyone from the school who chose Anyone from this school;
//
// less anyone who left it ("Leave this circle", circle_choices.left_at), and only
// adults, as everywhere in Find your set.
//
// When a school is merged into another, each of its circles points at the same
// circle at the school that stays (circles.merged_into), and counts as that one:
// its posts are that circle's, read by that circle's members. Its posts are never
// moved, so undoing the merge gives them back. merged_into is kept one step deep.

export type CircleKind = (typeof CIRCLE_KINDS)[number]

/** What a member's entry at the circle's school must say, for `c` (circles) and `mo` (member_orgs). */
export const entryLetsIn = (c: string, mo: string) =>
  sql.raw(`case when ${c}.kind = 'set' then coalesce(${inSet(mo, `${c}.year`)}, false) and ${mo}.findable in ('years', 'org')
    else ${mo}.findable = 'org' end`)

/** The circle `circleId` counts as: itself, or the one its school's circle was merged into. */
export const circleAsNow = (circleId: SQL) => sql`(select coalesce(rc.merged_into, rc.id) from circles rc where rc.id = ${circleId})`

/** True when `member` is in the circle `circleId` now. */
export const inCircle = (member: SQL | string, circleId: SQL): SQL<boolean> => sql<boolean>`(exists(
  select 1 from circles ic join member_orgs imo on imo.org_id = ic.org_id and imo.member_id = ${member}
  where ic.id = ${circleAsNow(circleId)} and ${entryLetsIn('ic', 'imo')}
    and not exists(select 1 from circle_choices icc where icc.circle_id = ic.id and icc.member_id = ${member} and icc.left_at is not null)
) and ${countsAsAdult(member)})`

/**
 * The circle members of `circleId` as a list of member ids, for a query that
 * joins its own `members`: their entry lets them in and they did not leave. The
 * adult and active checks are the caller's, on its own members row.
 */
export const circleMemberIds = (circleId: SQL) => sql`(
  select mmo.member_id from circles mc join member_orgs mmo on mmo.org_id = mc.org_id
  where mc.id = ${circleAsNow(circleId)} and ${entryLetsIn('mc', 'mmo')}
    and not exists(select 1 from circle_choices mcc where mcc.circle_id = mc.id and mcc.member_id = mmo.member_id and mcc.left_at is not null))`

/**
 * Whether a post in `circleId` (null: in none) by `authorId` may reach `viewerId`:
 * a post in no circle may, a circle's reaches only its members and its author
 * (who always sees what they wrote, to delete it), and never someone signed out.
 * Part of `postAllowed`, and also the gate where a post the viewer may not see
 * would otherwise stand in as a placeholder: a circle's thread is wholly inside
 * it, so outside it nothing of it shows, not even that it is there.
 */
export const circleOpenTo = (viewerId: string | null, circleId: SQL, authorId: SQL): SQL<boolean> =>
  viewerId
    ? sql<boolean>`(${circleId} is null or ${authorId} = ${viewerId} or ${inCircle(viewerId, circleId)})`
    : sql<boolean>`(${circleId} is null)`

/** How a circle is named: "SDA Secondary School, Eleyi · 2009 set", or "… · all years". The school's name in the set's year. */
export const circleNameOf = (circleId: SQL) => sql<string | null>`(
  select ${nameIn(sql`cn.org_id`, sql`cn.year`)} || case when cn.kind = 'set' then ' · ' || cn.year || ' set' else ' · all years' end
  from circles cn where cn.id = ${circleAsNow(circleId)})`

/** A circle as a post carries it: its id, its name and its school's address. Null for a post in none. */
export type PostCircle = { id: string; name: string; school: string }

/** `PostCircle` as JSON, for any query with the post's circle_id in scope: the circle it counts as now. */
export const postCircleOf = (circleId: SQL) => sql<PostCircle | null>`case when ${circleId} is null then null else (
  select json_build_object('id', pc.id, 'name', ${circleNameOf(sql`pc.id`)}, 'school', po.slug)
  from circles pc join orgs po on po.id = pc.org_id where pc.id = ${circleAsNow(circleId)}) end`

/**
 * The circles `viewerId` is in now whose posts they want in their Following feed
 * ("Show in my Following feed", on unless they turned it off), as a subquery of
 * ids, with the circles merged into them, whose posts are theirs.
 */
export const followedCircles = (viewerId: string) => sql`select fx.id from circles fx where coalesce(fx.merged_into, fx.id) in (
  select fc.id from circles fc
  join member_orgs fmo on fmo.org_id = fc.org_id and fmo.member_id = ${viewerId}
  where fc.merged_into is null and ${entryLetsIn('fc', 'fmo')}
    and not exists(select 1 from circle_choices fcc where fcc.circle_id = fc.id and fcc.member_id = ${viewerId}
      and (fcc.left_at is not null or not fcc.in_following))
    and ${countsAsAdult(viewerId)})`

/** Every circle whose posts are the circle `circleId`'s: itself and those merged into it, as a subquery of ids. */
export const postedIn = (circleId: SQL) => sql`select px.id from circles px where coalesce(px.merged_into, px.id) = ${circleAsNow(circleId)}`
