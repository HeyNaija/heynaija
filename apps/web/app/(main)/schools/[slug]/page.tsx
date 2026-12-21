import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { Suspense } from 'react'
import { LockIcon } from '@/app/ui/icons'
import { PostsSkeleton } from '@/app/ui/post-item'
import { FocusedStatus, NotMySchoolForm } from '@/app/ui/schools/change-actions'
import { SchoolEntryForm } from '@/app/ui/schools/school-entry-form'
import { PeopleHere } from '@/app/ui/schools/school-people'
import { closedText } from '@/app/ui/schools/school-result-item'
import {
  changeHref,
  historyHref,
  KIND_LABELS,
  peopleListsFor,
  peopleText,
  placeText,
  reportSchoolHref,
  sameSchoolHref,
  type SchoolPage,
  spanText,
} from '@/lib/schools'
import { getMySchools, getSchool, getSchoolPeople } from '@/lib/schools-server'
import { type Circle, circleHref, circleMembersText, circleShortName, circlesAt } from '@/lib/circles'
import { getMyCircles } from '@/lib/circles-server'
import { lagosYear, orNotFound, schoolsMember } from '../_components/gate'

const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/
const HANDLE = /^[a-z0-9_]{3,20}$/
/** How many people each list shows on a school's page; the rest are on the list's own page. */
const FIRST_FEW = 5

// Members only (docs/adr/0050): a school's page is never shown signed out or indexed.
export async function generateMetadata({ params }: PageProps<'/schools/[slug]'>): Promise<Metadata> {
  const { slug } = await params
  const school = SLUG.test(slug) ? await getSchool(slug).catch(() => null) : null
  return { title: school?.name ?? 'School', robots: { index: false } }
}

/**
 * A school's page (docs/adr/0050): its names and places over the years, how many
 * have added it, and your years there. If it is yours, who from your years you
 * can see first (docs/adr/0051). Members correct it from here (docs/adr/0052).
 */
export default function SchoolPagePage({ params, searchParams }: PageProps<'/schools/[slug]'>) {
  return (
    <div className="page-stack">
      <Suspense fallback={<PostsSkeleton />}>
        <School params={params} searchParams={searchParams} />
      </Suspense>
    </div>
  )
}

async function School({ params, searchParams }: Pick<PageProps<'/schools/[slug]'>, 'params' | 'searchParams'>) {
  const { slug } = await params
  if (!SLUG.test(slug) || slug.length > 80) notFound()
  await schoolsMember(`/schools/${slug}`)
  const school = await orNotFound(getSchool(slug))
  if (!school) notFound()
  // Merged into another school (docs/adr/0052): its address leads to the one it joined.
  if (school.mergedInto) redirect(`/schools/${encodeURIComponent(school.mergedInto)}`)
  const query = await searchParams
  const year = typeof query.year === 'string' && /^\d{4}$/.test(query.year) ? Number(query.year) : null
  const mine = school.mine
  // Your lists, a few people each, while you let anyone see you here; your counts otherwise.
  const [lists, counts, circles] = mine
    ? await Promise.all([
        mine.findable === 'only_me'
          ? []
          : Promise.all(
              peopleListsFor(mine).map(async (list) => ({ list, answer: await orNotFound(getSchoolPeople(school.slug, list, FIRST_FEW)) })),
            ),
        orNotFound(getMySchools()).then((schools) => schools.find((s) => s.slug === school.slug)),
        // Its circles you are in (docs/adr/0053).
        orNotFound(getMyCircles()).then((all) => circlesAt(all, school.slug)),
      ])
    : [[], undefined, []]
  const justHid = typeof query.hidden === 'string' && HANDLE.test(query.hidden) ? query.hidden : null

  return (
    <>
      <header className="page-intro">
        <p className="page-eyebrow">
          <Link href="/schools" className="hover:underline">
            Find your set
          </Link>{' '}
          · {KIND_LABELS[school.kind]}
        </p>
        <h1 className="page-title [overflow-wrap:anywhere]">{school.name}</h1>
        <p className="page-description">
          {[school.place ? placeText(school.place) : null, school.operating === 'closed' ? closedText(school.closedYear) : null]
            .filter(Boolean)
            .join(' · ')}
        </p>
      </header>

      {query.added === '1' && school.mine ? (
        <p role="status" className="content-panel text-sm">
          Added to your schools. Others from your years will find it here under this name and place.
        </p>
      ) : null}
      {query.reported === '1' ? (
        <FocusedStatus className="content-panel text-sm">
          Your report went to site moderators. Nobody at the school is told who sent it.
        </FocusedStatus>
      ) : null}
      {query.moved === '1' && school.mine ? (
        <FocusedStatus className="content-panel text-sm">
          You are back at this school, with your years and choices as they were.
        </FocusedStatus>
      ) : null}

      {mine?.mergedFrom ? (
        <section className="content-panel flex flex-col gap-3" aria-labelledby="school-moved-heading">
          <h2 id="school-moved-heading" className="section-title">
            You were moved here
          </h2>
          <p className="text-[15px] [overflow-wrap:anywhere]">
            You added “{mine.mergedFrom.name}”. Members found it was the same school as this one, so you were moved here with
            your years and choices.
          </p>
          <p className="field-hint">
            If it is a different school, go back to it. Only you move, and it comes back to the list with its own names and places.
          </p>
          <NotMySchoolForm slug={school.slug} fromName={mine.mergedFrom.name} />
        </section>
      ) : null}

      {mine ? <CirclesHere circles={circles} onlyMe={mine.findable === 'only_me'} /> : null}

      {mine ? (
        <PeopleHere
          slug={school.slug}
          entry={mine}
          counts={{ set: counts?.set ?? null, years: counts?.years ?? 0 }}
          lists={lists}
          hidden={mine.hidden}
          justHid={justHid}
          shown={query.shown === '1'}
          found={query.found === '1'}
        />
      ) : null}

      <section className="content-panel settings-section" aria-labelledby="school-yours-heading">
        <div>
          <h2 id="school-yours-heading" className="section-title">
            {school.mine ? 'Your years here' : 'Were you here?'}
          </h2>
          <p className="field-hint mt-1">
            {school.mine
              ? 'Change your years or who can find you here. Your years can change 3 times a month at each school.'
              : 'Add it to your schools with your years, so people from your set can find you.'}
          </p>
        </div>
        <SchoolEntryForm
          slug={school.slug}
          kind={school.kind}
          places={school.places}
          thisYear={lagosYear()}
          mine={school.mine}
          year={year}
        />
      </section>

      <MembersHere school={school} />
      <NamesAndPlaces school={school} />
    </>
  )
}

/** How many members have added it, and the sets big enough to show. */
function MembersHere({ school }: { school: SchoolPage }) {
  return (
    <section className="content-panel flex flex-col gap-3" aria-labelledby="school-members-heading">
      <h2 id="school-members-heading" className="section-title">
        Members from this school
      </h2>
      <p className="text-[15px]">
        {school.people === 0
          ? school.mine
            ? 'No one else has added it yet.'
            : 'No one has added it yet.'
          : `${peopleText(school.people)} ${school.mine ? 'besides you have' : 'have'} added it.`}
      </p>
      {school.sets.length ? (
        <ul className="flex flex-wrap gap-2" aria-label="Sets">
          {school.sets.map((set) => (
            <li key={set.year} className="chip">
              {set.year} set · {set.people.toLocaleString('en-NG')} people
            </li>
          ))}
        </ul>
      ) : null}
      <p className="field-hint">
        A set is listed once 3 people who finished that year have added the school. Counts leave you out.
      </p>
    </section>
  )
}

/** Its names and places over the years, as members gave them. */
function NamesAndPlaces({ school }: { school: SchoolPage }) {
  const names = school.names.length > 1 || school.names.some((n) => n.fromYear !== null || n.toYear !== null)
  return (
    <section className="content-panel flex flex-col gap-3" aria-labelledby="school-history-heading">
      <h2 id="school-history-heading" className="section-title">
        About this school
      </h2>
      <dl className="flex flex-col gap-3 text-[15px]">
        {names ? (
          <div>
            <dt className="text-sm text-muted">Names</dt>
            <dd>
              <ul>
                {school.names.map((n) => (
                  <li key={n.id} className="[overflow-wrap:anywhere]">
                    {[n.name, spanText(n.fromYear, n.toYear)].filter(Boolean).join(' · ')}
                  </li>
                ))}
              </ul>
            </dd>
          </div>
        ) : null}
        {school.shortForms.length ? (
          <div>
            <dt className="text-sm text-muted">Also called</dt>
            <dd className="[overflow-wrap:anywhere]">{school.shortForms.map((s) => s.name).join(', ')}</dd>
          </div>
        ) : null}
        <div>
          <dt className="text-sm text-muted">{school.places.length > 1 ? 'Places' : 'Place'}</dt>
          <dd>
            <ul>
              {school.places.map((place) => (
                <li key={place.id} className="[overflow-wrap:anywhere]">
                  {[placeText(place), place.landmark ? `near ${place.landmark}` : null, spanText(place.fromYear, place.toYear)]
                    .filter(Boolean)
                    .join(' · ')}
                </li>
              ))}
            </ul>
          </dd>
        </div>
        {school.openedYear !== null || school.operating !== 'unknown' ? (
          <div>
            <dt className="text-sm text-muted">Years</dt>
            <dd>
              {[
                school.openedYear !== null ? `Opened in ${school.openedYear}` : null,
                school.operating === 'open' ? 'Still open' : school.operating === 'closed' ? closedText(school.closedYear) : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </dd>
          </div>
        ) : null}
      </dl>
      {school.locked ? (
        <p className="flex items-start gap-2 text-sm">
          <span className="mt-0.5 shrink-0 text-muted" aria-hidden="true">
            <LockIcon size={16} />
          </span>
          <span>Site moderators locked this school’s details, so nobody can change them for now. Members can still add it to their schools.</span>
        </p>
      ) : null}
      <ul className="flex flex-wrap gap-x-5 border-t border-[var(--line)] pt-2 text-[15px]" aria-label="Correct this school">
        <li>
          <Link href={changeHref(school.slug)} prefetch={false} className={LINK}>
            Suggest a change
          </Link>
        </li>
        <li>
          <Link href={historyHref(school.slug)} prefetch={false} className={LINK}>
            History
            {school.waiting > 0 ? <span className="chip">{school.waiting} waiting</span> : null}
          </Link>
        </li>
        <li>
          <Link href={sameSchoolHref(school.slug)} prefetch={false} className={LINK}>
            Same school as another?
          </Link>
        </li>
        <li>
          <Link href={reportSchoolHref(school.slug)} prefetch={false} className={LINK}>
            Report this school
          </Link>
        </li>
      </ul>
    </section>
  )
}

const LINK = 'inline-flex min-h-10 items-center gap-2 font-semibold text-accent-strong hover:underline'

/** Your circles at this school (docs/adr/0053), or why you are in none of them. */
function CirclesHere({ circles, onlyMe }: { circles: Circle[]; onlyMe: boolean }) {
  return (
    <section className="content-panel flex flex-col gap-3" aria-labelledby="school-circles-heading">
      <h2 id="school-circles-heading" className="section-title">
        Your circles here
      </h2>
      {circles.length ? (
        <ul className="circle-list">
          {circles.map((circle) => (
            <li key={circle.id} className="circle-row">
              <span className="circle-mark is-small" aria-hidden="true">
                <LockIcon size={18} />
              </span>
              <div className="min-w-0 flex-1">
                <p className="font-semibold">
                  <Link href={circleHref(circle.id)} prefetch={false} className="hover:underline">
                    {circleShortName(circle)}
                  </Link>
                </p>
                <p className="text-sm text-muted">{circle.joined ? circleMembersText(circle.members) : 'You left it'}</p>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="field-hint">
          {onlyMe
            ? 'You chose Only me here, so you’re in none of its circles. Choose My years to join your set’s circle.'
            : 'You’re in none of its circles.'}
        </p>
      )}
      <p className="field-hint">Only the people in a circle see what is posted there.</p>
    </section>
  )
}
