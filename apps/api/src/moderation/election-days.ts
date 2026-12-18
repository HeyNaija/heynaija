/**
 * When reports of false election information come first in the moderation queue,
 * after child abuse and illegal content: each 2027 polling day, the quiet day before
 * it (Electoral Act 2026, section 100) and the days results come in after it.
 * Nigerian time (WAT, UTC+1). Each window runs from `from` up to, not including,
 * `until`. Outside them these reports wait their turn like any other.
 *
 * A presidential run-off, or a moved polling day, needs a window added or changed here.
 */
export const ELECTION_DAYS = [
  // Presidential and National Assembly: polling day Saturday 16 January 2027.
  { from: new Date('2027-01-15T00:00:00+01:00'), until: new Date('2027-01-21T00:00:00+01:00') },
  // Governorship and State Assembly: polling day Saturday 6 February 2027.
  { from: new Date('2027-02-05T00:00:00+01:00'), until: new Date('2027-02-10T00:00:00+01:00') },
] as const

/** Whether reports of false election information come first in the queue at this moment. */
export function electionReportsFirst(now: Date, days: readonly { from: Date; until: Date }[] = ELECTION_DAYS): boolean {
  return days.some(({ from, until }) => now >= from && now < until)
}
