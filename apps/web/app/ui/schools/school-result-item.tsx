import Link from 'next/link'
import { KIND_LABELS, peopleText, placeText, type SchoolResult } from '@/lib/schools'

/** How many have added a school, in the year searched for or ever. The count never includes you, so one of yours says "else". */
export function resultPeople(school: SchoolResult, year: number | null): string {
  const others = school.mine ? ' besides you' : ''
  if (year !== null) {
    return school.people === 0 ? `No one${school.mine ? ' else' : ''} from ${year} yet` : `${peopleText(school.people)} from ${year}${others}`
  }
  return school.people === 0 ? `No one${school.mine ? ' else' : ''} has added it yet` : `${peopleText(school.people)}${others} added it`
}

/** A school in search results or in "Is it one of these?": its name and place as they were in `year`. The whole row opens it, at `href` when given. */
export function SchoolResultItem({ school, year, href }: { school: SchoolResult; year: number | null; href?: string }) {
  const about = [KIND_LABELS[school.kind], school.place ? placeText(school.place) : null, school.operating === 'closed' ? closedText(school.closedYear) : null]
  return (
    <li className="school-result is-link">
      <div className="min-w-0 flex-1">
        <h3 className="text-[15px] font-semibold [overflow-wrap:anywhere]">
          <Link href={href ?? `/schools/${school.slug}`}>
            {school.name}
          </Link>
        </h3>
        <p className="mt-0.5 text-sm text-muted [overflow-wrap:anywhere]">{about.filter(Boolean).join(' · ')}</p>
        <p className="mt-1 text-sm">{resultPeople(school, year)}</p>
      </div>
      {school.mine ? <span className="chip shrink-0">Yours</span> : null}
    </li>
  )
}

export const closedText = (year: number | null) => (year ? `Closed in ${year}` : 'Closed')
