// What a follow notification says about a school the two members share (Find your
// set, docs/adr/0051), kept as the notification's detail: `set:<org>:<year>`,
// `years:<org>` or `school:<org>`. Plain functions, for the email and push wording.

export type SchoolTie = { tie: 'set' | 'years' | 'school'; orgId: string; year: number | null }

/** A tie as kept in a notification's detail, read back; null for anything else. */
export function tieOf(detail: string | null): SchoolTie | null {
  const match = /^(set|years|school):([0-9a-f-]{36})(?::(\d{4}))?$/.exec(detail ?? '')
  if (!match) return null
  const tie = match[1] as 'set' | 'years' | 'school'
  if ((tie === 'set') !== (match[3] !== undefined)) return null
  return { tie, orgId: match[2]!, year: match[3] ? Number(match[3]) : null }
}

/** The words after a follower's name: ", from your 2009 set," or ", from your school,". Empty without a tie. */
export function tieWords(detail: string | null | undefined): string {
  const tie = tieOf(detail ?? null)
  if (!tie) return ''
  return tie.tie === 'set' ? `, from your ${tie.year} set,` : ', from your school,'
}
