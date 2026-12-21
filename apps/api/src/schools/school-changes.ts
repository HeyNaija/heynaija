import { randomUUID } from 'node:crypto'
import {
  type Db,
  memberOrgs,
  members,
  moderationActions,
  ORG_CHANGE_LAPSES,
  ORG_CHANGE_STATUSES,
  ORG_CHANGE_WHATS,
  orgChanges,
  orgChangeVotes,
  orgNames,
  orgs,
  orgSites,
  reports,
} from '@heynaija/db'
import { Inject, Injectable } from '@nestjs/common'
import { and, eq, inArray, isNull, lte, or, sql, type SQL } from 'drizzle-orm'
import { countsAsAdult } from '../governance/adult-content.js'
import { isAdultFor } from '../governance/age.js'
import { ageStatusOf } from '../governance/governance.service.js'
import { DB } from '../tokens.js'
import { lgaBySlug, stateBySlug } from './nigeria-places.js'
import { searchNameOf } from './school-names.js'
import {
  checkedPlace,
  checkedText,
  FIRST_YEAR,
  lagosYear,
  nameIn,
  type Operating,
  type OrgKind,
  SchoolRefusedError,
} from './schools.service.js'

// Find your set, step 3 (docs/adr/0052): members correct the list of schools
// themselves. A change waits for answers from the school's other members, goes
// live, lapses, or is withdrawn; anything live can be undone the same way. Two
// schools found to be the same are merged, and a member moved by a merge can go
// back. Site moderators are the backstop: they lock a school and undo at once.

export type ChangeWhat = (typeof ORG_CHANGE_WHATS)[number]
export type ChangeStatus = (typeof ORG_CHANGE_STATUSES)[number]
export type LapseReason = (typeof ORG_CHANGE_LAPSES)[number]

/** A change with no "no" goes live after this many days. */
export const CHANGE_LIVE_AFTER_DAYS = 3
/** A merge with no "no" on either side goes live after this many days. */
export const MERGE_LIVE_AFTER_DAYS = 7
/** Anything still waiting after this many days lapses. */
export const LAPSES_AFTER_DAYS = 14
/** A merge needs this many yeses on each side, or all of a side's members if it has fewer. */
export const MERGE_YESES_A_SIDE = 2
/** Reasons a member can give for reporting a school. */
export const SCHOOL_REPORT_REASONS = ['hate', 'spam', 'other'] as const
export type SchoolReportReason = (typeof SCHOOL_REPORT_REASONS)[number]

const DAY_MS = 24 * 60 * 60 * 1000

/** One of a school's names, as a change keeps it. */
export type NameValue = { name: string; shortForm: boolean; fromYear: number | null; toYear: number | null }
/** One of its places. */
export type SiteValue = {
  country: string
  state: string | null
  lga: string | null
  town: string
  landmark: string | null
  fromYear: number | null
  toYear: number | null
}
/** Its details. */
export type DetailsValue = { kind: OrgKind; openedYear: number | null; operating: Operating; closedYear: number | null }
/** A merge: the two schools' names when it was suggested. */
export type MergeValue = { from: string; into: string }

type Value = NameValue | SiteValue | DetailsValue | MergeValue

export type ChangeInput =
  | { what: 'name'; targetId: string | null; after: NameValue | null }
  | { what: 'site'; targetId: string | null; after: SiteValue | null }
  | { what: 'details'; after: DetailsValue }

export type SiteValueView = SiteValue & { stateName: string | null; lgaName: string | null }
type ValueView = NameValue | SiteValueView | DetailsValue | MergeValue

/** A school as a change names it. */
type SchoolRef = { slug: string; name: string }

/** One side of a merge: how many of its members said yes and no, and how many yeses it needs. */
export type MergeSide = SchoolRef & { yes: number; no: number; needed: number }

/** A change as the History page and the questions show it. Nobody is named, except to site moderators. */
export type ChangeView = {
  id: string
  /** The school whose history it is in: for a merge, the one that goes. */
  school: SchoolRef
  what: ChangeWhat
  before: ValueView | null
  after: ValueView | null
  /** A merge (or its undo): the school that goes and the one that stays. */
  merge: { from: SchoolRef; into: SchoolRef; sides: MergeSide[] } | null
  /** An undo: the change it undoes. */
  undoes: string | null
  status: ChangeStatus
  lapseReason: LapseReason | null
  createdAt: string
  decidedAt: string | null
  /** A site moderator's Undo now. */
  byModerator: boolean
  /** You suggested it. */
  yours: boolean
  /** Who suggested it, for site moderators only; null to everyone else. */
  proposedBy: string | null
  /** Answers: the member who suggested it counts as a yes. While it waits, only members who still count. */
  yes: number
  no: number
  /** While it waits with no "no": when it goes live. */
  livesAt: string | null
  /** While it waits: when it lapses. */
  lapsesAt: string | null
  /** Your answer, if you gave one. */
  yourAnswer: boolean | null
  canAnswer: boolean
  canWithdraw: boolean
  /** You may suggest undoing it. */
  canUndo: boolean
  /** A site moderator may undo it at once. */
  canUndoNow: boolean
}

export type History = {
  school: SchoolRef & { locked: boolean }
  changes: ChangeView[]
  cursor: string | null
  /** You have this school on your list, so you can suggest changes and answer. */
  member: boolean
  moderator: boolean
}

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]
type Conn = Db | Tx

type ChangeRow = typeof orgChanges.$inferSelect

const NOT_FOUND = () => new SchoolRefusedError('not_found', 'That school is not here.', 404)
const CHANGE_NOT_FOUND = () => new SchoolRefusedError('not_found', 'That change is not here.', 404)
const NOT_YOURS = () => new SchoolRefusedError('not_yours', 'Add this school to your schools to suggest changes or answer them.', 403)
const LOCKED = () =>
  new SchoolRefusedError('locked', 'The moderators have locked this school’s details. You can still add it to your schools.', 409)
const MERGED = () => new SchoolRefusedError('merged', 'This school is now part of another one. Make changes there.', 409)
const ALREADY_WAITING = () =>
  new SchoolRefusedError('waiting', 'A change to this is already waiting for answers. Answer it on the History page first.', 409)
const NOT_MODERATOR = () => new SchoolRefusedError('not_moderator', 'Only site moderators can do this.', 403)

/** A member who counts: active, not deleted, an adult. Only they can answer, and only their answers count. */
const counts = (member: SQL) => sql`exists(select 1 from members cm where cm.id = ${member} and cm.active and cm.deleted_at is null and ${countsAsAdult(member)})`

/** `member` has the school `org` on their list. */
const hasSchool = (member: SQL, org: SQL) => sql`exists(select 1 from member_orgs hm where hm.org_id = ${org} and hm.member_id = ${member})`

/** JSON with its keys in order: Postgres keeps jsonb keys in an order of its own. */
const canonical = (value: unknown): unknown =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, canonical(v)]))
    : (value ?? null)
const sameJson = (a: unknown, b: unknown) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b))

const nameValue = (row: typeof orgNames.$inferSelect): NameValue => ({
  name: row.name,
  shortForm: row.shortForm,
  fromYear: row.fromYear,
  toYear: row.toYear,
})
const siteValue = (row: typeof orgSites.$inferSelect): SiteValue => ({
  country: row.country,
  state: row.state,
  lga: row.lga,
  town: row.town,
  landmark: row.landmark,
  fromYear: row.fromYear,
  toYear: row.toYear,
})
const detailsValue = (row: typeof orgs.$inferSelect): DetailsValue => ({
  kind: row.kind,
  openedYear: row.openedYear,
  operating: row.operating,
  closedYear: row.closedYear,
})

/** Its years, or a refusal: both from FIRST_YEAR to this year, and in order. */
function checkedYears(fromYear: number | null, toYear: number | null, now: Date): { fromYear: number | null; toYear: number | null } {
  const thisYear = lagosYear(now)
  for (const year of [fromYear, toYear]) {
    if (year !== null && (!Number.isInteger(year) || year < FIRST_YEAR || year > thisYear)) {
      throw new SchoolRefusedError('years', `Give years from ${FIRST_YEAR} to this year, or leave them empty.`)
    }
  }
  if (fromYear !== null && toYear !== null && fromYear > toYear) throw new SchoolRefusedError('years', 'The first year cannot be after the last.')
  return { fromYear, toYear }
}

@Injectable()
export class SchoolChangesService {
  constructor(@Inject(DB) private readonly db: Db) {}

  private async mustBeAdult(memberId: string): Promise<void> {
    if (!isAdultFor(await ageStatusOf(this.db, memberId), 'find_your_set')) {
      throw new SchoolRefusedError('adults_only', 'Find your set is for members aged 18 and over.', 403)
    }
  }

  private async isModerator(memberId: string, conn: Conn = this.db): Promise<boolean> {
    const [row] = await conn.select({ role: members.role, active: members.active }).from(members).where(eq(members.id, memberId))
    return row?.role === 'moderator' && row.active
  }

  private async orgBySlug(conn: Conn, slug: string, forUpdate = false) {
    const query = conn.select().from(orgs).where(eq(orgs.slug, slug))
    const [org] = forUpdate ? await query.for('update') : await query
    if (!org) throw NOT_FOUND()
    return org
  }

  /** Locks the rows of these schools for the rest of the transaction, in one order, so two decisions never wait on each other. */
  private async lockOrgs(tx: Tx, ids: string[]) {
    const sorted = [...new Set(ids)].sort()
    const rows = await tx.select().from(orgs).where(inArray(orgs.id, sorted)).orderBy(orgs.id).for('update')
    return new Map(rows.map((row) => [row.id, row]))
  }

  /** Whether `memberId` counts at `orgId`: it is on their list, and they are an active adult. */
  private async countsAt(conn: Conn, memberId: string, orgId: string): Promise<boolean> {
    const { rows } = await conn.execute<{ ok: boolean }>(sql`select ${hasSchool(sql`${memberId}::uuid`, sql`${orgId}::uuid`)} and ${counts(sql`${memberId}::uuid`)} as ok`)
    return rows[0]?.ok === true
  }

  /** How many members count at a school. */
  private async membersAt(conn: Conn, orgId: string): Promise<number> {
    const { rows } = await conn.execute<{ n: number }>(sql`
      select count(*)::int as n from member_orgs mo where mo.org_id = ${orgId} and ${counts(sql`mo.member_id`)}`)
    return rows[0]?.n ?? 0
  }

  // ---------------------------------------------------------------------------
  // What a school is now
  // ---------------------------------------------------------------------------

  /** The value a change is about as it is now: null when the name or place is not there (or, for a merge, when it is not merged). */
  private async current(conn: Conn, change: Pick<ChangeRow, 'orgId' | 'otherOrgId' | 'what' | 'targetId'>): Promise<Value | null> {
    switch (change.what) {
      case 'name': {
        const [row] = await conn.select().from(orgNames).where(and(eq(orgNames.id, change.targetId!), eq(orgNames.orgId, change.orgId)))
        return row ? nameValue(row) : null
      }
      case 'site': {
        const [row] = await conn.select().from(orgSites).where(and(eq(orgSites.id, change.targetId!), eq(orgSites.orgId, change.orgId)))
        return row ? siteValue(row) : null
      }
      case 'details': {
        const [row] = await conn.select().from(orgs).where(eq(orgs.id, change.orgId))
        return row ? detailsValue(row) : null
      }
      case 'merge': {
        const [row] = await conn.select({ mergedInto: orgs.mergedInto }).from(orgs).where(eq(orgs.id, change.orgId))
        // Merged as the change says: the value is the merge itself, whatever the names now.
        return row?.mergedInto === change.otherOrgId ? ({ merged: true } as unknown as MergeValue) : null
      }
    }
  }

  /** Whether `value` is what the change expects to find: for a merge, merged or not. */
  private matches(change: Pick<ChangeRow, 'what'>, now: Value | null, expected: unknown): boolean {
    if (change.what === 'merge') return (now !== null) === (expected !== null && expected !== undefined)
    return sameJson(now, expected)
  }

  // ---------------------------------------------------------------------------
  // Suggesting a change
  // ---------------------------------------------------------------------------

  /**
   * Suggests a change to a school's name, place or details. It goes live at once
   * when no other member could answer it; otherwise it waits (docs/adr/0052).
   */
  async propose(memberId: string, slug: string, input: ChangeInput, now = new Date()): Promise<ChangeView> {
    await this.mustBeAdult(memberId)
    const id = await this.db.transaction(async (tx) => {
      const org = await this.orgBySlug(tx, slug, true)
      if (org.mergedInto) throw MERGED()
      if (org.lockedAt) throw LOCKED()
      if (!(await this.countsAt(tx, memberId, org.id))) throw NOT_YOURS()

      const { targetId, before, after } = await this.checkedChange(tx, org, input, now)
      await this.mustNotBeWaiting(tx, org.id, input.what, targetId)
      const [change] = await tx
        .insert(orgChanges)
        .values({ orgId: org.id, what: input.what, targetId, before, after, proposedBy: memberId, createdAt: now })
        .returning()
      // The member who suggested it says yes.
      await tx.insert(orgChangeVotes).values({ changeId: change!.id, memberId, side: org.id, yes: true, createdAt: now })
      await this.decide(tx, change!, now)
      return change!.id
    })
    return this.viewOne(memberId, id)
  }

  /** The change as it will be kept: `before` read from the school now, `after` checked; or a refusal. */
  private async checkedChange(
    tx: Tx,
    org: typeof orgs.$inferSelect,
    input: ChangeInput,
    now: Date,
  ): Promise<{ targetId: string | null; before: Value | null; after: Value | null }> {
    switch (input.what) {
      case 'name': {
        const names = await tx.select().from(orgNames).where(eq(orgNames.orgId, org.id))
        const target = input.targetId ? names.find((n) => n.id === input.targetId) : undefined
        if (input.targetId && !target) throw new SchoolRefusedError('not_found', 'That name is not here any more.', 404)
        const full = names.filter((n) => !n.shortForm)
        let after: NameValue | null = null
        if (input.after) {
          const shortForm = input.after.shortForm
          const name = checkedText(input.after.name, shortForm ? 'shortForm' : 'name')
          const years = shortForm ? { fromYear: null, toYear: null } : checkedYears(input.after.fromYear, input.after.toYear, now)
          after = { name, shortForm, ...years }
          const words = searchNameOf(name)
          if (!words) throw new SchoolRefusedError('name', 'Give the name in letters.')
          if (names.some((n) => n.id !== target?.id && n.searchName === words)) {
            throw new SchoolRefusedError('same_name', 'This school already has that name.', 409)
          }
        } else if (!target) {
          throw new SchoolRefusedError('name', 'Give the name.')
        }
        // A school keeps at least one name that is not a short form.
        if (target && !target.shortForm && (!after || after.shortForm) && full.length <= 1) {
          throw new SchoolRefusedError('last_name', 'A school needs at least one name. Add another name first.', 409)
        }
        const before = target ? nameValue(target) : null
        if (before && sameJson(before, after)) throw new SchoolRefusedError('no_change', 'That is what it says already.')
        return { targetId: target?.id ?? randomUUID(), before, after }
      }
      case 'site': {
        const sites = await tx.select().from(orgSites).where(eq(orgSites.orgId, org.id))
        const target = input.targetId ? sites.find((s) => s.id === input.targetId) : undefined
        if (input.targetId && !target) throw new SchoolRefusedError('not_found', 'That place is not here any more.', 404)
        let after: SiteValue | null = null
        if (input.after) {
          const place = checkedPlace({
            country: input.after.country,
            state: input.after.state,
            lga: input.after.lga,
            town: input.after.town,
            landmark: input.after.landmark,
          })
          after = { ...place, ...checkedYears(input.after.fromYear, input.after.toYear, now) }
        } else {
          if (!target) throw new SchoolRefusedError('site', 'Give the place.')
          if (sites.length <= 1) throw new SchoolRefusedError('last_site', 'A school needs at least one place. Add another place first.', 409)
          if (await this.sitePicked(tx, target.id)) {
            throw new SchoolRefusedError('site_in_use', 'Members chose this place as theirs. Change it instead of removing it.', 409)
          }
        }
        const before = target ? siteValue(target) : null
        if (before && sameJson(before, after)) throw new SchoolRefusedError('no_change', 'That is what it says already.')
        return { targetId: target?.id ?? randomUUID(), before, after }
      }
      case 'details': {
        const a = input.after
        const thisYear = lagosYear(now)
        const opened = a.openedYear
        if (opened !== null && (opened < FIRST_YEAR || opened > thisYear)) {
          throw new SchoolRefusedError('opened_year', `Give the year it opened, from ${FIRST_YEAR} to this year, or leave it empty.`)
        }
        const closedYear = a.operating === 'closed' ? a.closedYear : null
        if (closedYear !== null && (closedYear < FIRST_YEAR || closedYear > thisYear)) {
          throw new SchoolRefusedError('closed_year', `Give the year it closed, from ${FIRST_YEAR} to this year, or leave it empty.`)
        }
        if (opened !== null && closedYear !== null && closedYear < opened) {
          throw new SchoolRefusedError('closed_year', 'It cannot have closed before it opened.')
        }
        const after: DetailsValue = { kind: a.kind, openedYear: opened, operating: a.operating, closedYear }
        const before = detailsValue(org)
        if (sameJson(before, after)) throw new SchoolRefusedError('no_change', 'That is what it says already.')
        return { targetId: null, before, after }
      }
    }
  }

  private async sitePicked(conn: Conn, siteId: string): Promise<boolean> {
    const [row] = await conn.select({ id: memberOrgs.memberId }).from(memberOrgs).where(eq(memberOrgs.siteId, siteId)).limit(1)
    return Boolean(row)
  }

  private async mustNotBeWaiting(tx: Tx, orgId: string, what: ChangeWhat, targetId: string | null): Promise<void> {
    const [waiting] = await tx
      .select({ id: orgChanges.id })
      .from(orgChanges)
      .where(
        and(
          eq(orgChanges.orgId, orgId),
          eq(orgChanges.what, what),
          targetId ? eq(orgChanges.targetId, targetId) : isNull(orgChanges.targetId),
          eq(orgChanges.status, 'waiting'),
        ),
      )
      .limit(1)
    if (waiting) throw ALREADY_WAITING()
  }

  /**
   * "This is the same school as…": suggests merging the member's school `slug` with
   * `otherSlug`. The one with more members stays (the older on a tie).
   */
  async proposeMerge(memberId: string, slug: string, otherSlug: string, now = new Date()): Promise<ChangeView> {
    await this.mustBeAdult(memberId)
    if (slug === otherSlug) throw new SchoolRefusedError('same_school', 'Choose a different school.')
    const id = await this.db.transaction(async (tx) => {
      const mine = await this.orgBySlug(tx, slug)
      const other = await this.orgBySlug(tx, otherSlug)
      const locked = await this.lockOrgs(tx, [mine.id, other.id])
      const a = locked.get(mine.id)!
      const b = locked.get(other.id)!
      if (a.mergedInto || b.mergedInto) throw MERGED()
      if (a.lockedAt || b.lockedAt) throw LOCKED()
      if (!(await this.countsAt(tx, memberId, a.id))) throw NOT_YOURS()
      const [waiting] = await tx
        .select({ id: orgChanges.id })
        .from(orgChanges)
        .where(
          and(
            eq(orgChanges.what, 'merge'),
            eq(orgChanges.status, 'waiting'),
            or(inArray(orgChanges.orgId, [a.id, b.id]), inArray(orgChanges.otherOrgId, [a.id, b.id])),
          ),
        )
        .limit(1)
      if (waiting) {
        throw new SchoolRefusedError('waiting', 'A merge with one of these schools is already waiting for answers. Answer it first.', 409)
      }
      const [inA, inB] = await Promise.all([this.membersAt(tx, a.id), this.membersAt(tx, b.id)])
      // The school with more members keeps its address; the older one on a tie.
      const aStays = inA > inB || (inA === inB && a.createdAt.getTime() <= b.createdAt.getTime())
      const [goes, stays] = aStays ? [b, a] : [a, b]
      const names = await tx.execute<{ goes: string; stays: string }>(
        sql`select ${nameIn(sql`${goes.id}::uuid`, null)} as goes, ${nameIn(sql`${stays.id}::uuid`, null)} as stays`,
      )
      const after: MergeValue = { from: names.rows[0]?.goes ?? '', into: names.rows[0]?.stays ?? '' }
      const [change] = await tx
        .insert(orgChanges)
        .values({ orgId: goes.id, otherOrgId: stays.id, what: 'merge', before: null, after, proposedBy: memberId, createdAt: now })
        .returning()
      await tx.insert(orgChangeVotes).values({ changeId: change!.id, memberId, side: a.id, yes: true, createdAt: now })
      await this.decide(tx, change!, now)
      return change!.id
    })
    return this.viewOne(memberId, id)
  }

  /**
   * Suggests undoing a live change: a change like any other, which puts back what
   * it replaced. Only the latest change to a name, a place or the details can be
   * undone, so the school must still be as the change left it.
   */
  async proposeUndo(memberId: string, changeId: string, now = new Date()): Promise<ChangeView> {
    await this.mustBeAdult(memberId)
    const id = await this.db.transaction(async (tx) => {
      const change = await this.changeById(tx, changeId)
      const locked = await this.lockOrgs(tx, [change.orgId, ...(change.otherOrgId ? [change.otherOrgId] : [])])
      const undo = await this.undoOf(tx, await this.changeById(tx, changeId))
      const voters = this.sidesOf({ what: change.what, orgId: change.orgId, otherOrgId: change.otherOrgId, after: undo.after ?? null })
      for (const org of voters) {
        if (locked.get(org)!.lockedAt) throw LOCKED()
        if (locked.get(org)!.mergedInto) throw MERGED()
      }
      let home: string | null = null
      for (const org of voters) if (!home && (await this.countsAt(tx, memberId, org))) home = org
      if (!home) throw NOT_YOURS()
      await this.mustNotBeWaiting(tx, change.orgId, change.what, undo.targetId ?? null)
      if (change.what === 'merge') {
        const [waiting] = await tx
          .select({ id: orgChanges.id })
          .from(orgChanges)
          .where(and(eq(orgChanges.undoes, change.id), eq(orgChanges.status, 'waiting')))
          .limit(1)
        if (waiting) throw ALREADY_WAITING()
      }
      const [row] = await tx
        .insert(orgChanges)
        .values({ ...undo, proposedBy: memberId, createdAt: now })
        .returning()
      await tx.insert(orgChangeVotes).values({ changeId: row!.id, memberId, side: home, yes: true, createdAt: now })
      await this.decide(tx, row!, now)
      return row!.id
    })
    return this.viewOne(memberId, id)
  }

  /** The change that undoes `change`, or a refusal when it cannot be undone. */
  private async undoOf(tx: Tx, change: ChangeRow): Promise<typeof orgChanges.$inferInsert> {
    if (change.status !== 'live') throw new SchoolRefusedError('not_live', 'Only a change that is live can be undone.', 409)
    const now = await this.current(tx, change)
    if (!this.matches(change, now, change.after)) {
      throw new SchoolRefusedError('outdated', 'This has been changed again since. Undo the later change first.', 409)
    }
    return {
      orgId: change.orgId,
      otherOrgId: change.otherOrgId,
      what: change.what,
      targetId: change.targetId,
      before: change.after,
      after: change.before,
      undoes: change.id,
    }
  }

  // ---------------------------------------------------------------------------
  // Answering, withdrawing
  // ---------------------------------------------------------------------------

  /** Yes or no to a waiting change, from a member of the school (or of either school, for a merge). Decides it at once if it can. */
  async answer(memberId: string, changeId: string, yes: boolean, now = new Date()): Promise<ChangeView> {
    await this.mustBeAdult(memberId)
    await this.db.transaction(async (tx) => {
      const change = await this.changeById(tx, changeId)
      await this.lockOrgs(tx, [change.orgId, ...(change.otherOrgId ? [change.otherOrgId] : [])])
      const fresh = await this.changeById(tx, changeId)
      if (fresh.status !== 'waiting') throw new SchoolRefusedError('decided', 'This change has already been decided.', 409)
      if (fresh.proposedBy === memberId) throw new SchoolRefusedError('yours', 'You suggested this change, so you have said yes already.', 409)
      let side: string | null = null
      for (const org of this.sidesOf(fresh)) if (await this.countsAt(tx, memberId, org)) side = side ?? org
      if (!side) throw NOT_YOURS()
      await tx
        .insert(orgChangeVotes)
        .values({ changeId, memberId, side, yes, createdAt: now })
        .onConflictDoUpdate({ target: [orgChangeVotes.changeId, orgChangeVotes.memberId], set: { yes, side, createdAt: now } })
      await this.decide(tx, fresh, now)
    })
    return this.viewOne(memberId, changeId)
  }

  /** The member who suggested a waiting change takes it back. */
  async withdraw(memberId: string, changeId: string, now = new Date()): Promise<ChangeView> {
    await this.mustBeAdult(memberId)
    await this.db.transaction(async (tx) => {
      const change = await this.changeById(tx, changeId)
      await this.lockOrgs(tx, [change.orgId, ...(change.otherOrgId ? [change.otherOrgId] : [])])
      const fresh = await this.changeById(tx, changeId)
      if (fresh.proposedBy !== memberId) throw new SchoolRefusedError('not_yours', 'Only the member who suggested a change can withdraw it.', 403)
      if (fresh.status !== 'waiting') throw new SchoolRefusedError('decided', 'This change has already been decided.', 409)
      await tx.update(orgChanges).set({ status: 'withdrawn', decidedAt: now }).where(eq(orgChanges.id, changeId))
    })
    return this.viewOne(memberId, changeId)
  }

  private async changeById(conn: Conn, id: string): Promise<ChangeRow> {
    const [change] = await conn.select().from(orgChanges).where(eq(orgChanges.id, id))
    if (!change) throw CHANGE_NOT_FOUND()
    return change
  }

  /**
   * The schools whose members answer a change: its school; for a merge both; for
   * undoing a merge (no `after`), the one everyone is now at.
   */
  private sidesOf(change: Pick<ChangeRow, 'what' | 'orgId' | 'otherOrgId' | 'after'>): string[] {
    if (change.what !== 'merge') return [change.orgId]
    return change.after !== null ? [change.orgId, change.otherOrgId!] : [change.otherOrgId!]
  }

  // ---------------------------------------------------------------------------
  // Deciding
  // ---------------------------------------------------------------------------

  /** How many counting members answered yes and no on each side, and how many count there. */
  private async tally(conn: Conn, change: ChangeRow): Promise<{ org: string; yes: number; no: number; members: number }[]> {
    const sides = this.sidesOf(change)
    const { rows } = await conn.execute<{ side: string; yes: number; no: number }>(sql`
      select v.side, (count(*) filter (where v.yes))::int as yes, (count(*) filter (where not v.yes))::int as no
      from org_change_votes v
      where v.change_id = ${change.id} and ${counts(sql`v.member_id`)} and ${hasSchool(sql`v.member_id`, sql`v.side`)}
      group by v.side`)
    return Promise.all(
      sides.map(async (org) => {
        const row = rows.find((r) => r.side === org)
        return { org, yes: row?.yes ?? 0, no: row?.no ?? 0, members: await this.membersAt(conn, org) }
      }),
    )
  }

  /**
   * Decides a waiting change if it can be decided now: live, lapsed, or still
   * waiting (docs/adr/0052). The school's rows are locked by the caller.
   */
  private async decide(tx: Tx, change: ChangeRow, now: Date): Promise<ChangeStatus> {
    const age = now.getTime() - change.createdAt.getTime()
    const sides = await this.tally(tx, change)
    const noes = sides.reduce((n, s) => n + s.no, 0)
    let verdict: 'live' | 'wait' | LapseReason
    if (change.what === 'merge' && change.after !== null) {
      const ok = sides.every((s) => {
        const needed = Math.min(MERGE_YESES_A_SIDE, s.members)
        return s.yes >= needed && (s.yes > s.no || (s.yes === 0 && s.no === 0))
      })
      verdict = ok || (noes === 0 && age >= MERGE_LIVE_AFTER_DAYS * DAY_MS) ? 'live' : 'wait'
    } else {
      const side = sides[0]!
      const proposerYes = change.proposedBy && (await this.countsAt(tx, change.proposedBy, side.org)) ? 1 : 0
      const others = side.members - proposerYes
      const confirmations = side.yes - proposerYes
      verdict =
        others <= 0 || (confirmations >= 1 && side.yes > side.no) || (noes === 0 && age >= CHANGE_LIVE_AFTER_DAYS * DAY_MS) ? 'live' : 'wait'
    }
    if (verdict === 'wait' && age >= LAPSES_AFTER_DAYS * DAY_MS) {
      verdict = sides.some((s) => s.no > 0 && s.yes <= s.no) ? 'refused' : 'expired'
    }
    if (verdict === 'wait') return 'waiting'
    if (verdict === 'live') {
      const lapse = await this.apply(tx, change, now)
      if (lapse === null) return 'live'
      verdict = lapse
    }
    await tx.update(orgChanges).set({ status: 'lapsed', lapseReason: verdict, decidedAt: now }).where(eq(orgChanges.id, change.id))
    return 'lapsed'
  }

  /**
   * Makes a change, or says why it cannot be made (the school was locked or merged
   * meanwhile, or what it changes is no longer as it expects). The school's rows
   * are locked by the caller.
   */
  private async apply(tx: Tx, change: ChangeRow, now: Date): Promise<LapseReason | null> {
    const ids = [change.orgId, ...(change.otherOrgId ? [change.otherOrgId] : [])]
    const rows = await tx.select().from(orgs).where(inArray(orgs.id, ids))
    const org = rows.find((r) => r.id === change.orgId)!
    const other = change.otherOrgId ? rows.find((r) => r.id === change.otherOrgId) : undefined
    if (rows.some((r) => r.lockedAt) && !change.byModerator) return 'locked'

    if (change.what === 'merge') {
      if (change.after === null) {
        if (org.mergedInto !== change.otherOrgId) return 'outdated'
        await this.unmerge(tx, org.id, other!.id)
      } else {
        if (org.mergedInto || other!.mergedInto) return 'merged'
        await this.merge(tx, org.id, other!.id, now, change.id)
      }
    } else {
      if (org.mergedInto) return 'merged'
      const now_ = await this.current(tx, change)
      if (!sameJson(now_, change.before)) return 'outdated'
      const lapse = await this.write(tx, change)
      if (lapse) return lapse
    }
    await tx.update(orgChanges).set({ status: 'live', decidedAt: now }).where(eq(orgChanges.id, change.id))
    if (change.undoes) {
      await tx
        .update(orgChanges)
        .set({ status: 'undone' })
        .where(and(eq(orgChanges.id, change.undoes), eq(orgChanges.status, 'live')))
    }
    return null
  }

  /** Writes a name, place or details change, or says why it no longer can. */
  private async write(tx: Tx, change: ChangeRow): Promise<LapseReason | null> {
    const orgId = change.orgId
    const id = change.targetId
    switch (change.what) {
      case 'name': {
        const after = change.after as NameValue | null
        const names = await tx.select().from(orgNames).where(eq(orgNames.orgId, orgId))
        const others = names.filter((n) => n.id !== id)
        if (after && others.some((n) => n.searchName === searchNameOf(after.name))) return 'outdated'
        if ((!after || after.shortForm) && !others.some((n) => !n.shortForm)) return 'outdated'
        if (!after) await tx.delete(orgNames).where(eq(orgNames.id, id!))
        else if (!change.before) {
          await tx.insert(orgNames).values({ id: id!, orgId, ...after, searchName: searchNameOf(after.name), createdBy: change.proposedBy })
        } else await tx.update(orgNames).set({ ...after, searchName: searchNameOf(after.name) }).where(eq(orgNames.id, id!))
        return null
      }
      case 'site': {
        const after = change.after as SiteValue | null
        if (!after) {
          const [count] = await tx.select({ n: sql<number>`count(*)::int` }).from(orgSites).where(eq(orgSites.orgId, orgId))
          if ((count?.n ?? 0) <= 1 || (await this.sitePicked(tx, id!))) return 'outdated'
          await tx.delete(orgSites).where(eq(orgSites.id, id!))
        } else if (!change.before) {
          await tx.insert(orgSites).values({ id: id!, orgId, ...after, createdBy: change.proposedBy })
        } else await tx.update(orgSites).set(after).where(eq(orgSites.id, id!))
        return null
      }
      case 'details': {
        const after = change.after as DetailsValue
        await tx.update(orgs).set(after).where(eq(orgs.id, orgId))
        return null
      }
      case 'merge':
        return 'outdated'
    }
  }

  /**
   * Merges `goesId` into `staysId` (docs/adr/0052): copies its names (one with no
   * years as a short form) and its places, apart from ones the school that stays
   * has; moves its members over, marked with where they came from (a member with
   * both keeps the entry they have there); copies their hides; points each of its
   * circles at the same circle there (docs/adr/0053); and marks it merged.
   */
  private async merge(tx: Tx, goesId: string, staysId: string, now: Date, changeId: string): Promise<void> {
    const [names, staysNames, sites, staysSites] = await Promise.all([
      tx.select().from(orgNames).where(eq(orgNames.orgId, goesId)),
      tx.select().from(orgNames).where(eq(orgNames.orgId, staysId)),
      tx.select().from(orgSites).where(eq(orgSites.orgId, goesId)),
      tx.select().from(orgSites).where(eq(orgSites.orgId, staysId)),
    ])
    const known = new Set(staysNames.map((n) => n.searchName))
    const copies = names.filter((n) => !known.has(n.searchName))
    if (copies.length) {
      await tx.insert(orgNames).values(
        copies.map((n) => ({
          orgId: staysId,
          name: n.name,
          searchName: n.searchName,
          shortForm: n.shortForm || (n.fromYear === null && n.toYear === null),
          fromYear: n.shortForm ? null : n.fromYear,
          toYear: n.shortForm ? null : n.toYear,
          createdBy: n.createdBy,
          mergedFrom: goesId,
          copyOf: n.id,
        })),
      )
    }
    // Each place maps to the same place at the school that stays, or to a copy of it.
    const placeKey = (s: typeof orgSites.$inferSelect) => [s.country, s.state, s.lga, s.town.toLowerCase()].join('|')
    const siteMap = new Map<string, string>()
    for (const site of sites) {
      const same = staysSites.find((s) => placeKey(s) === placeKey(site))
      if (same) {
        siteMap.set(site.id, same.id)
        continue
      }
      const [copy] = await tx
        .insert(orgSites)
        .values({ ...siteValue(site), orgId: staysId, createdBy: site.createdBy, mergedFrom: goesId, copyOf: site.id })
        .returning({ id: orgSites.id })
      siteMap.set(site.id, copy!.id)
    }
    // A member with both keeps the entry they have at the school that stays, with
    // who is who from the other where they had left it empty there.
    await tx.execute(sql`
      update member_orgs s set known_as = coalesce(s.known_as, g.known_as),
        class_or_course = coalesce(s.class_or_course, g.class_or_course)
      from member_orgs g
      where s.org_id = ${staysId} and g.org_id = ${goesId} and g.member_id = s.member_id`)
    await tx.execute(sql`
      delete from member_orgs g where g.org_id = ${goesId}
        and exists(select 1 from member_orgs s where s.org_id = ${staysId} and s.member_id = g.member_id)`)
    const moving = await tx.select().from(memberOrgs).where(eq(memberOrgs.orgId, goesId))
    for (const entry of moving) {
      await tx
        .update(memberOrgs)
        .set({ orgId: staysId, siteId: entry.siteId ? (siteMap.get(entry.siteId) ?? null) : null, mergedFrom: goesId })
        .where(and(eq(memberOrgs.memberId, entry.memberId), eq(memberOrgs.orgId, goesId)))
    }
    await tx.execute(sql`
      insert into org_unknowns (member_id, org_id, other_id, created_at)
      select member_id, ${staysId}, other_id, created_at from org_unknowns where org_id = ${goesId}
      on conflict do nothing`)
    await mergeCircles(tx, goesId, staysId)
    await tx.update(orgs).set({ mergedInto: staysId, mergedAt: now }).where(eq(orgs.id, goesId))
    // What waited for the school that goes no longer can.
    await tx
      .update(orgChanges)
      .set({ status: 'lapsed', lapseReason: 'merged', decidedAt: now })
      .where(
        and(
          eq(orgChanges.status, 'waiting'),
          or(eq(orgChanges.orgId, goesId), eq(orgChanges.otherOrgId, goesId)),
          sql`${orgChanges.id} <> ${changeId}`,
        ),
      )
  }

  /** Undoes a merge: everyone who came from `goesId` goes back to it, its copies at `staysId` go, and it is a school of its own again. */
  private async unmerge(tx: Tx, goesId: string, staysId: string): Promise<void> {
    const back = await tx
      .select()
      .from(memberOrgs)
      .where(and(eq(memberOrgs.orgId, staysId), eq(memberOrgs.mergedFrom, goesId)))
    for (const entry of back) await this.moveBack(tx, entry, goesId)
    // Members of the school that stays who chose a copied place: their place is no longer known.
    await tx.execute(sql`
      update member_orgs set site_id = null
      where org_id = ${staysId} and site_id in (select id from org_sites where org_id = ${staysId} and merged_from = ${goesId})`)
    await tx.delete(orgSites).where(and(eq(orgSites.orgId, staysId), eq(orgSites.mergedFrom, goesId)))
    await tx.delete(orgNames).where(and(eq(orgNames.orgId, staysId), eq(orgNames.mergedFrom, goesId)))
    await unmergeCircles(tx, goesId)
    await tx.update(orgs).set({ mergedInto: null, mergedAt: null }).where(eq(orgs.id, goesId))
  }

  /** Moves one member's entry back to the school a merge took them from, with the place they had there if it is known. */
  private async moveBack(tx: Tx, entry: typeof memberOrgs.$inferSelect, toId: string): Promise<void> {
    let siteId: string | null = null
    if (entry.siteId) {
      const [site] = await tx.select({ copyOf: orgSites.copyOf, mergedFrom: orgSites.mergedFrom }).from(orgSites).where(eq(orgSites.id, entry.siteId))
      if (site?.mergedFrom === toId && site.copyOf) {
        const [original] = await tx.select({ id: orgSites.id }).from(orgSites).where(and(eq(orgSites.id, site.copyOf), eq(orgSites.orgId, toId)))
        siteId = original?.id ?? null
      }
    }
    // Someone who added it again meanwhile keeps that entry.
    const [already] = await tx
      .select({ id: memberOrgs.memberId })
      .from(memberOrgs)
      .where(and(eq(memberOrgs.memberId, entry.memberId), eq(memberOrgs.orgId, toId)))
    if (already) {
      await tx.delete(memberOrgs).where(and(eq(memberOrgs.memberId, entry.memberId), eq(memberOrgs.orgId, entry.orgId)))
      return
    }
    await tx
      .update(memberOrgs)
      .set({ orgId: toId, siteId, mergedFrom: null })
      .where(and(eq(memberOrgs.memberId, entry.memberId), eq(memberOrgs.orgId, entry.orgId)))
  }

  /**
   * "This isn't my school": a member a merge moved here goes back to the school they
   * added, which comes back to the list with its own names and places. Answers the
   * address of that school.
   */
  async notMine(memberId: string, slug: string): Promise<{ slug: string }> {
    await this.mustBeAdult(memberId)
    return this.db.transaction(async (tx) => {
      const org = await this.orgBySlug(tx, slug)
      const [entry] = await tx
        .select()
        .from(memberOrgs)
        .where(and(eq(memberOrgs.memberId, memberId), eq(memberOrgs.orgId, org.id)))
      if (!entry?.mergedFrom) {
        throw new SchoolRefusedError('not_merged', 'You added this school yourself, so there is nowhere to go back to.', 409)
      }
      const locked = await this.lockOrgs(tx, [org.id, entry.mergedFrom])
      const back = locked.get(entry.mergedFrom)!
      await this.moveBack(tx, entry, back.id)
      if (back.mergedInto) {
        // Its circles are its own again too, with the posts written in them (docs/adr/0053).
        await unmergeCircles(tx, back.id)
        await tx.update(orgs).set({ mergedInto: null, mergedAt: null }).where(eq(orgs.id, back.id))
      }
      return { slug: back.slug }
    })
  }

  // ---------------------------------------------------------------------------
  // The hourly pass
  // ---------------------------------------------------------------------------

  /** Decides every change that has waited long enough to go live or lapse without more answers. */
  async settleDue(now = new Date()): Promise<{ live: number; lapsed: number }> {
    const due = await this.db
      .select({ id: orgChanges.id })
      .from(orgChanges)
      .where(and(eq(orgChanges.status, 'waiting'), lte(orgChanges.createdAt, new Date(now.getTime() - CHANGE_LIVE_AFTER_DAYS * DAY_MS))))
      .orderBy(orgChanges.createdAt)
      .limit(500)
    let live = 0
    let lapsed = 0
    for (const { id } of due) {
      const status = await this.db.transaction(async (tx) => {
        const change = await this.changeById(tx, id)
        await this.lockOrgs(tx, [change.orgId, ...(change.otherOrgId ? [change.otherOrgId] : [])])
        const fresh = await this.changeById(tx, id)
        return fresh.status === 'waiting' ? this.decide(tx, fresh, now) : fresh.status
      })
      if (status === 'live') live++
      if (status === 'lapsed') lapsed++
    }
    return { live, lapsed }
  }

  // ---------------------------------------------------------------------------
  // Moderators
  // ---------------------------------------------------------------------------

  /** A site moderator undoes a live change at once, with no answers, and it is written to the moderation log. */
  async undoNow(moderatorId: string, changeId: string, note: string, now = new Date()): Promise<ChangeView> {
    if (!(await this.isModerator(moderatorId))) throw NOT_MODERATOR()
    const id = await this.db.transaction(async (tx) => {
      const change = await this.changeById(tx, changeId)
      await this.lockOrgs(tx, [change.orgId, ...(change.otherOrgId ? [change.otherOrgId] : [])])
      const undo = await this.undoOf(tx, await this.changeById(tx, changeId))
      // A waiting change to the same thing would stand in the way: it lapses, as it would have once this went live.
      await tx
        .update(orgChanges)
        .set({ status: 'lapsed', lapseReason: 'outdated', decidedAt: now })
        .where(
          and(
            eq(orgChanges.status, 'waiting'),
            eq(orgChanges.orgId, change.orgId),
            eq(orgChanges.what, change.what),
            change.targetId ? eq(orgChanges.targetId, change.targetId) : isNull(orgChanges.targetId),
            change.what === 'merge' ? eq(orgChanges.undoes, change.id) : sql`true`,
          ),
        )
      const [row] = await tx
        .insert(orgChanges)
        .values({ ...undo, proposedBy: moderatorId, byModerator: true, createdAt: now })
        .returning()
      const lapse = await this.apply(tx, row!, now)
      if (lapse) throw new SchoolRefusedError('outdated', 'This has been changed again since. Undo the later change first.', 409)
      await tx.insert(moderationActions).values({ actorId: moderatorId, action: 'undo_school_change', orgId: change.orgId, note: note.trim().slice(0, 500), createdAt: now })
      return row!.id
    })
    return this.viewOne(moderatorId, id)
  }

  /** A site moderator locks a school's details: no changes or merges until it is unlocked, and what waits lapses. */
  async lock(moderatorId: string, slug: string, note: string, now = new Date()): Promise<void> {
    if (!(await this.isModerator(moderatorId))) throw NOT_MODERATOR()
    await this.db.transaction(async (tx) => {
      const org = await this.orgBySlug(tx, slug, true)
      if (org.lockedAt) return
      await tx.update(orgs).set({ lockedAt: now }).where(eq(orgs.id, org.id))
      await tx
        .update(orgChanges)
        .set({ status: 'lapsed', lapseReason: 'locked', decidedAt: now })
        .where(and(eq(orgChanges.status, 'waiting'), or(eq(orgChanges.orgId, org.id), eq(orgChanges.otherOrgId, org.id))))
      await tx.insert(moderationActions).values({ actorId: moderatorId, action: 'lock_school', orgId: org.id, note: note.trim().slice(0, 500), createdAt: now })
    })
  }

  async unlock(moderatorId: string, slug: string, note: string, now = new Date()): Promise<void> {
    if (!(await this.isModerator(moderatorId))) throw NOT_MODERATOR()
    await this.db.transaction(async (tx) => {
      const org = await this.orgBySlug(tx, slug, true)
      if (!org.lockedAt) return
      await tx.update(orgs).set({ lockedAt: null }).where(eq(orgs.id, org.id))
      await tx.insert(moderationActions).values({ actorId: moderatorId, action: 'unlock_school', orgId: org.id, note: note.trim().slice(0, 500), createdAt: now })
    })
  }

  /** Report this school: to site moderators, once per member while their report is open. */
  async report(memberId: string, slug: string, reason: SchoolReportReason, details: string): Promise<void> {
    await this.mustBeAdult(memberId)
    const org = await this.orgBySlug(this.db, slug)
    const [open] = await this.db
      .select({ id: reports.id })
      .from(reports)
      .where(and(eq(reports.reporterId, memberId), eq(reports.orgId, org.id), eq(reports.status, 'open')))
      .limit(1)
    if (open) throw new SchoolRefusedError('already_reported', 'You have reported this school already. A moderator will look at it.', 409)
    await this.db.insert(reports).values({ reporterId: memberId, orgId: org.id, reason, details: details.trim().slice(0, 500) })
  }

  // ---------------------------------------------------------------------------
  // Reading
  // ---------------------------------------------------------------------------

  /** A school's history, newest first, 30 changes a page. Merges into it are part of it. */
  async history(viewerId: string, slug: string, cursor: string | null = null, limit = 30): Promise<History> {
    await this.mustBeAdult(viewerId)
    const org = await this.orgBySlug(this.db, slug)
    const before = cursor && /^\d{13}:[0-9a-f-]{36}$/.test(cursor) ? cursor.split(':') : null
    const rows = await this.db
      .select({ id: orgChanges.id, createdAt: orgChanges.createdAt })
      .from(orgChanges)
      .where(
        and(
          or(eq(orgChanges.orgId, org.id), eq(orgChanges.otherOrgId, org.id)),
          before
            ? sql`(${orgChanges.createdAt}, ${orgChanges.id}) < (${new Date(Number(before[0]))}, ${before[1]}::uuid)`
            : sql`true`,
        ),
      )
      .orderBy(sql`${orgChanges.createdAt} desc, ${orgChanges.id} desc`)
      .limit(limit + 1)
    const page = rows.slice(0, limit)
    const last = page.at(-1)
    const [changes, name, member, moderator] = await Promise.all([
      this.views(viewerId, page.map((r) => r.id)),
      this.db.execute<{ name: string }>(sql`select ${nameIn(sql`${org.id}::uuid`, null)} as name`),
      this.countsAt(this.db, viewerId, org.id),
      this.isModerator(viewerId),
    ])
    return {
      school: { slug: org.slug, name: name.rows[0]?.name ?? '', locked: org.lockedAt !== null },
      changes,
      cursor: rows.length > limit && last ? `${last.createdAt.getTime()}:${last.id}` : null,
      member,
      moderator,
    }
  }

  /** What waits for your answer at your schools: changes and merges you did not suggest and have not answered. At most 20. */
  async questions(viewerId: string): Promise<ChangeView[]> {
    await this.mustBeAdult(viewerId)
    const { rows } = await this.db.execute<{ id: string }>(sql`
      select c.id from org_changes c
      where c.status = 'waiting' and c.proposed_by is distinct from ${viewerId}
        and not exists(select 1 from org_change_votes v where v.change_id = c.id and v.member_id = ${viewerId})
        and exists(select 1 from member_orgs mo where mo.member_id = ${viewerId} and mo.org_id in (
          case when c.what = 'merge' and c.after is null then c.other_org_id else c.org_id end,
          case when c.what = 'merge' and c.after is not null then c.other_org_id else c.org_id end))
      order by c.created_at
      limit 20`)
    return this.views(viewerId, rows.map((r) => r.id))
  }

  private async viewOne(viewerId: string, id: string): Promise<ChangeView> {
    const [view] = await this.views(viewerId, [id])
    if (!view) throw CHANGE_NOT_FOUND()
    return view
  }

  /** Changes as `viewerId` sees them, in the order given. */
  private async views(viewerId: string, ids: string[]): Promise<ChangeView[]> {
    if (ids.length === 0) return []
    const moderator = await this.isModerator(viewerId)
    const { rows } = await this.db.execute<{
      id: string
      org_id: string
      other_org_id: string | null
      what: ChangeWhat
      target_id: string | null
      before: Value | null
      after: Value | null
      undoes: string | null
      proposed_by: string | null
      by_moderator: boolean
      status: ChangeStatus
      lapse_reason: LapseReason | null
      created_at: string
      decided_at: string | null
      slug: string
      name: string
      locked: boolean
      merged_into: string | null
      other_slug: string | null
      other_name: string | null
      other_locked: boolean | null
      other_merged_into: string | null
      proposer: string | null
      your_answer: boolean | null
    }>(sql`
      select c.id, c.org_id, c.other_org_id, c.what, c.target_id, c.before, c.after, c.undoes, c.proposed_by, c.by_moderator,
        c.status, c.lapse_reason, c.created_at, c.decided_at,
        o.slug, ${nameIn(sql`o.id`, null)} as name, o.locked_at is not null as locked, o.merged_into,
        oo.slug as other_slug, case when oo.id is null then null else ${nameIn(sql`oo.id`, null)} end as other_name,
        oo.locked_at is not null as other_locked, oo.merged_into as other_merged_into,
        pm.handle as proposer,
        (select v.yes from org_change_votes v where v.change_id = c.id and v.member_id = ${viewerId}) as your_answer
      from org_changes c
      join orgs o on o.id = c.org_id
      left join orgs oo on oo.id = c.other_org_id
      left join members pm on pm.id = c.proposed_by
      where c.id in (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})`)

    // Answers: while waiting, those that count; once decided, everyone who answered.
    const { rows: answers } = await this.db.execute<{ change_id: string; side: string; yes: number; no: number }>(sql`
      select v.change_id, v.side,
        (count(*) filter (where v.yes and (c.status <> 'waiting' or (${counts(sql`v.member_id`)} and ${hasSchool(sql`v.member_id`, sql`v.side`)}))))::int as yes,
        (count(*) filter (where not v.yes and (c.status <> 'waiting' or (${counts(sql`v.member_id`)} and ${hasSchool(sql`v.member_id`, sql`v.side`)}))))::int as no
      from org_change_votes v join org_changes c on c.id = v.change_id
      where v.change_id in (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})
      group by v.change_id, v.side`)
    const mine = new Set(
      (
        await this.db.execute<{ org_id: string }>(sql`
          select mo.org_id from member_orgs mo where mo.member_id = ${viewerId} and ${counts(sql`mo.member_id`)}`)
      ).rows.map((r) => r.org_id),
    )
    const views = await Promise.all(
      rows.map(async (row): Promise<ChangeView> => {
        const change = {
          id: row.id,
          orgId: row.org_id,
          otherOrgId: row.other_org_id,
          what: row.what,
          targetId: row.target_id,
          before: row.before,
          after: row.after,
          undoes: row.undoes,
          status: row.status,
        }
        const sides = this.sidesOf(change)
        const sideCounts = sides.map((org) => {
          const found = answers.filter((a) => a.change_id === row.id && a.side === org)
          return { org, yes: found.reduce((n, a) => n + a.yes, 0), no: found.reduce((n, a) => n + a.no, 0) }
        })
        const yes = answers.filter((a) => a.change_id === row.id).reduce((n, a) => n + a.yes, 0)
        const no = answers.filter((a) => a.change_id === row.id).reduce((n, a) => n + a.no, 0)
        const waiting = row.status === 'waiting'
        const isMerge = row.what === 'merge'
        const created = new Date(row.created_at)
        const school = { slug: row.slug, name: row.name }
        const other = row.other_slug ? { slug: row.other_slug, name: row.other_name ?? '' } : null
        // Who can suggest undoing it: members of the schools that would answer the undo, while none is locked or merged.
        const undoSides = this.sidesOf({ what: row.what, orgId: row.org_id, otherOrgId: row.other_org_id, after: row.before })
        const state = new Map([
          [row.org_id, { locked: row.locked, merged: row.merged_into !== null }],
          ...(row.other_org_id ? [[row.other_org_id, { locked: row.other_locked === true, merged: row.other_merged_into !== null }] as const] : []),
        ])
        const latest = row.status === 'live' && this.matches(change, await this.current(this.db, change), row.after)
        const undoable = latest && undoSides.every((org) => !state.get(org)?.locked && !state.get(org)?.merged)
        let mergeView: ChangeView['merge'] = null
        if (isMerge && other) {
          const membersBySide = await Promise.all(sides.map((org) => this.membersAt(this.db, org)))
          mergeView = {
            from: school,
            into: other,
            sides: sideCounts.map((s, i) => ({
              ...(s.org === row.org_id ? school : other),
              yes: s.yes,
              no: s.no,
              needed: row.after === null ? 0 : Math.min(MERGE_YESES_A_SIDE, membersBySide[i] ?? 0),
            })),
          }
        }
        const liveAfter = isMerge && row.after !== null ? MERGE_LIVE_AFTER_DAYS : CHANGE_LIVE_AFTER_DAYS
        return {
          id: row.id,
          school,
          what: row.what,
          before: this.valueView(row.what, row.before),
          after: this.valueView(row.what, row.after),
          merge: mergeView,
          undoes: row.undoes,
          status: row.status,
          lapseReason: row.lapse_reason,
          createdAt: created.toISOString(),
          decidedAt: row.decided_at ? new Date(row.decided_at).toISOString() : null,
          byModerator: row.by_moderator,
          yours: row.proposed_by === viewerId,
          proposedBy: moderator ? row.proposer : null,
          yes,
          no,
          livesAt: waiting && no === 0 ? new Date(created.getTime() + liveAfter * DAY_MS).toISOString() : null,
          lapsesAt: waiting ? new Date(created.getTime() + LAPSES_AFTER_DAYS * DAY_MS).toISOString() : null,
          yourAnswer: row.your_answer,
          canAnswer: waiting && row.proposed_by !== viewerId && sides.some((org) => mine.has(org)),
          canWithdraw: waiting && row.proposed_by === viewerId,
          canUndo: undoable && undoSides.some((org) => mine.has(org)),
          canUndoNow: moderator && latest,
        }
      }),
    )
    const byId = new Map(views.map((v) => [v.id, v]))
    return ids.flatMap((id) => byId.get(id) ?? [])
  }

  /** A value as pages show it: a Nigerian place with its state's and LGA's names. */
  private valueView(what: ChangeWhat, value: Value | null): ValueView | null {
    if (!value || what !== 'site') return value as Exclude<Value, SiteValue> | null
    const site = value as SiteValue
    return {
      ...site,
      stateName: site.state ? (stateBySlug(site.state)?.name ?? null) : null,
      lgaName: site.state && site.lga ? (lgaBySlug(site.state, site.lga)?.name ?? null) : null,
    }
  }
}

/**
 * A merge's circles (docs/adr/0053): each circle at the school that goes counts as
 * the same circle at the school that stays, made there if need be, so its posts
 * are read by that circle's members. Circles already merged into it point one step
 * on, and members' choices there ("Leave this circle", "Show in my Following feed")
 * carry over unless they made one at the school that stays. Nothing is moved, so
 * `unmergeCircles` gives everything back.
 */
async function mergeCircles(tx: Tx, goesId: string, staysId: string): Promise<void> {
  await tx.execute(sql`
    insert into circles (org_id, kind, year)
    select ${staysId}, g.kind, g.year from circles g where g.org_id = ${goesId} and g.kind = 'set'
    on conflict (org_id, year) where kind = 'set' do nothing`)
  await tx.execute(sql`
    insert into circles (org_id, kind, year)
    select ${staysId}, g.kind, g.year from circles g where g.org_id = ${goesId} and g.kind = 'all_years'
    on conflict (org_id) where kind = 'all_years' do nothing`)
  await tx.execute(sql`
    update circles g set merged_into = s.id from circles s
    where g.org_id = ${goesId} and s.org_id = ${staysId} and s.kind = g.kind and s.year is not distinct from g.year`)
  await tx.execute(sql`
    update circles c set merged_into = g.merged_into from circles g
    where c.merged_into = g.id and g.org_id = ${goesId}`)
  await tx.execute(sql`
    insert into circle_choices (circle_id, member_id, left_at, in_following, updated_at)
    select g.merged_into, cc.member_id, cc.left_at, cc.in_following, cc.updated_at
    from circle_choices cc join circles g on g.id = cc.circle_id
    where g.org_id = ${goesId}
    on conflict do nothing`)
}

/**
 * Undoing a merge's circles: the school's circles are its own again, and so are
 * those of every school merged into it before, which point at its circles once more.
 * Choices made while they were one ("Leave this circle", "Show in my Following feed")
 * were kept on the circle that stays; they come back with the members, so nobody
 * who left is let back in. The choices copied to the school that stays stay there,
 * for the members who stay.
 */
async function unmergeCircles(tx: Tx, goesId: string): Promise<void> {
  await tx.execute(sql`
    insert into circle_choices (circle_id, member_id, left_at, in_following, updated_at)
    select g.id, cc.member_id, cc.left_at, cc.in_following, cc.updated_at
    from circles g join circle_choices cc on cc.circle_id = g.merged_into
    where g.org_id = ${goesId}
    on conflict (circle_id, member_id) do update
      set left_at = excluded.left_at, in_following = excluded.in_following, updated_at = excluded.updated_at
      where circle_choices.updated_at < excluded.updated_at`)
  await tx.execute(sql`update circles set merged_into = null where org_id = ${goesId}`)
  await tx.execute(sql`
    with recursive under(id) as (
      select o.id from orgs o where o.merged_into = ${goesId}
      union select o.id from orgs o join under u on o.merged_into = u.id
    )
    update circles c set merged_into = g.id from circles g
    where c.org_id in (select id from under) and g.org_id = ${goesId} and g.kind = c.kind and g.year is not distinct from c.year`)
}
