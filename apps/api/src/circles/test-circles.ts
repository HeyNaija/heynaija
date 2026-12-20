import { randomUUID } from 'node:crypto'
import { circles, memberOrgs, orgNames, orgs } from '@heynaija/db'
import { and, eq, sql } from 'drizzle-orm'
import type { db as testDb } from '../test-db.js'

// For tests: a school, its members' entries and its circles, written straight to
// the tables (circles are worked out from member_orgs, docs/adr/0053). The members
// must already exist, and be adults with a date of birth (giveBirthDates).

type Db = typeof testDb

/** A school with `memberIds` in its 2003–2009 set, each findable by their years. Returns the school and its set's circle. */
export async function aSchoolWithASet(db: Db, memberIds: string[], name = 'Seventh-day Adventist Secondary School') {
  const slug = `sda-${randomUUID().slice(0, 8)}`
  const [org] = await db.insert(orgs).values({ slug, kind: 'secondary_school' }).returning({ id: orgs.id })
  await db.insert(orgNames).values({ orgId: org!.id, name, searchName: name.toLowerCase() })
  for (const memberId of memberIds) await enter(db, memberId, org!.id)
  const circle = await circleOf(db, org!.id, 'set', 2009)
  return { orgId: org!.id, slug, circle }
}

/** Puts `memberId` at the school, finishing in `endYear` and findable as said. */
export const enter = (
  db: Db,
  memberId: string,
  orgId: string,
  { startYear = 2003, endYear = 2009, findable = 'years', leftEarly = false }: { startYear?: number; endYear?: number; findable?: 'only_me' | 'years' | 'org'; leftEarly?: boolean } = {},
) => db.insert(memberOrgs).values({ memberId, orgId, startYear, endYear, findable, leftEarly })

/** The school's circle of that kind (and year), made if need be, as listing one's circles makes it. */
export async function circleOf(db: Db, orgId: string, kind: 'set' | 'all_years', year: number | null = null): Promise<string> {
  await db.execute(
    kind === 'set'
      ? sql`insert into circles (org_id, kind, year) values (${orgId}, 'set', ${year}) on conflict (org_id, year) where kind = 'set' do nothing`
      : sql`insert into circles (org_id, kind) values (${orgId}, 'all_years') on conflict (org_id) where kind = 'all_years' do nothing`,
  )
  const [row] = await db
    .select({ id: circles.id })
    .from(circles)
    .where(and(eq(circles.orgId, orgId), eq(circles.kind, kind), year === null ? sql`${circles.year} is null` : eq(circles.year, year)))
  return row!.id
}
