import { sql } from 'drizzle-orm'

// Find your set (docs/adr/0051, picking your set): which set a member is in at a
// school. A set is named by the year it finished ("the 2009 set"). It is the year
// they finished, unless they picked another: the class they were in when they left
// early, or the set they count as theirs after repeating a class. Someone who left
// early and picked none is in no set.

/** The set a member_orgs row `a` is in, as SQL text: a year, or null for none. */
export const setYearOf = (a: string) => `coalesce(${a}.set_year, case when not ${a}.left_early then ${a}.end_year end)`

/** Rows `a` and `b` are in the same set. Never null, so `not sameSet(...)` is safe. */
export const sameSet = (a: string, b: string) => sql.raw(`coalesce(${setYearOf(a)} = ${setYearOf(b)}, false)`)

/** The set an entry is in, as the API's readers work it out: the same rule as setYearOf. */
export const setOf = (entry: { endYear: number; leftEarly: boolean; setYear: number | null }): number | null =>
  entry.setYear ?? (entry.leftEarly ? null : entry.endYear)
