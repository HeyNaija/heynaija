import { sql } from 'drizzle-orm'

// Find your set (docs/adr/0051, picking your set): which sets a member is in at a
// school. A set is named by the year it finished ("the 2009 set"). Their set is the
// year they finished, unless they picked another: the class they were in when they
// left early, or the set they count as theirs after repeating a class. Someone who
// left early and picked none is in no set. Someone who repeated a class or spent an
// extra year can also be in one other set there (other_set_year), at most 2 years
// from their set, and only while they have one.

/** The set a member_orgs row `a` is in, as SQL text: a year, or null for none. */
export const setYearOf = (a: string) => `coalesce(${a}.set_year, case when not ${a}.left_early then ${a}.end_year end)`

/** Row `a` is in the set that finished in `year` (SQL text): its set or its other set. Null when neither is known. */
export const inSet = (a: string, year: string) => `(${setYearOf(a)} = ${year} or ${a}.other_set_year = ${year})`

/**
 * Rows `a` and `b` share a set: one of `a`'s sets is one of `b`'s. Never null, so
 * `not sameSet(...)` is safe.
 */
export const sameSet = (a: string, b: string) =>
  sql.raw(`coalesce(${inSet(b, setYearOf(a))} or ${inSet(b, `${a}.other_set_year`)}, false)`)

/** The set `a` shares with `b`, by its year, for "from your 2009 set": `a`'s set if `b` is in it, or else `a`'s other set. */
export const sharedSetOf = (a: string, b: string) =>
  `case when ${inSet(b, setYearOf(a))} then ${setYearOf(a)} else ${a}.other_set_year end`

/** The set an entry is in, as the API's readers work it out: the same rule as setYearOf. */
export const setOf = (entry: { endYear: number; leftEarly: boolean; setYear: number | null }): number | null =>
  entry.setYear ?? (entry.leftEarly ? null : entry.endYear)

/** Every set an entry is in, oldest first: its set and its other set. */
export const setsOf = (entry: { endYear: number; leftEarly: boolean; setYear: number | null; otherSetYear: number | null }): number[] => {
  const set = setOf(entry)
  const sets = [set, entry.otherSetYear].filter((year): year is number => year !== null)
  return [...new Set(sets)].sort((a, b) => a - b)
}
