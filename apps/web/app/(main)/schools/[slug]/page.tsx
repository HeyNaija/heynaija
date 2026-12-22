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
  findableText,
  type SchoolEntry,
  setsText,
  spanText,
  typedFromParams,
  welcomeText,
  whoIsWhoText,
  yearsHref,
  yearsText,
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
 * A school's page (docs/adr/0050). Not yours yet: how many have added it, and your
 * years, to add it. Yours: your years in a line, your circles and who from your years is
 * here (docs/adr/0051, 0053, 0055), so what adding it gave you comes first. Then its
 * names and places over the years, which members correct from here (docs/adr/0052).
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

      {query.added === '1' && mine ? <Welcome entry={mine} circles={circles} /> : null}
      {query.saved === '1' && mine ? <FocusedStatus className="content-panel text-sm">Saved.</FocusedStatus> : null}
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

      {mine ? <YourYears slug={school.slug} entry={mine} /> : null}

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

      {mine ? null : (
        <section className="content-panel settings-section" aria-labelledby="school-yours-heading">
          <div>
            <h2 id="school-yours-heading" className="section-title">
              Were you here?
            </h2>
            <p className="field-hint mt-1">
              {school.people === 0
                ? 'Nobody has added it yet. Add your years, and others from your set will find you here.'
                : `${peopleText(school.people)} added it. Add your years to see who from your set is here.`}
            </p>
          </div>
          <SchoolEntryForm slug={school.slug} kind={school.kind} places={school.places} thisYear={lagosYear()} mine={null} typed={typedFromParams(query)} />
        </section>
      )}

      <MembersHere school={school} />
      <NamesAndPlaces school={school} />
    </>
  )
}

/** Just added: your set, how many are in its circle, and the way in (docs/adr/0055). Focused, so it is read out. */
function Welcome({ entry, circles }: { entry: SchoolEntry; circles: Circle[] }) {
  // Your set's circle first (circlesAt), the one for all years when you have no set.
  const circle = circles.find((c) => c.joined) ?? null
  const { title, detail } = welcomeText(entry, circle ? { kind: circle.kind, others: circle.members - 1 } : null)
  return (
    <section className="content-panel school-welcome" aria-label="Added to your schools">
      <FocusedStatus>
        <span className="section-title block">{title}</span>
        <span className="mt-1 block text-[15px] text-muted">{detail}</span>
      </FocusedStatus>
      {circle ? (
        <Link href={circleHref(circle.id)} prefetch={false} className="btn btn-primary">
          <LockIcon size={16} /> Open {circle.kind === 'set' ? 'your set’s circle' : 'the circle'}
        </Link>
      ) : null}
    </section>
  )
}

/** Your years at the school in a line, who can find you, and Change, which opens their own page. */
function YourYears({ slug, entry }: { slug: string; entry: SchoolEntry }) {
  const known = whoIsWhoText(entry)
  return (
    <section className="content-panel school-yours" aria-labelledby="school-yours-heading">
      <div className="min-w-0 flex-1">
        <h2 id="school-yours-heading" className="text-sm text-muted">
          Your years here
        </h2>
        <p className="font-semibold">{[yearsText(entry), setsText(entry)].filter(Boolean).join(' · ')}</p>
        <p className="mt-0.5 text-sm text-muted [overflow-wrap:anywhere]">
          {findableText(entry.findable)}
        </p>
        {known ? <p className="mt-0.5 text-sm text-muted [overflow-wrap:anywhere]">At school: {known}</p> : null}
        {/* What people recognise you by, asked once they can see you. */}
        {!known && entry.findable !== 'only_me' ? (
          <Link href={`${yearsHref(slug)}#known`} prefetch={false} className={LINK}>
            Add the name you went by
          </Link>
        ) : null}
      </div>
      <Link href={yearsHref(slug)} prefetch={false} className="btn btn-secondary btn-sm shrink-0">
        Change<span className="sr-only"> your years here</span>
      </Link>
    </section>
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
        A set is listed once 3 people from it have added the school. Counts leave you out.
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
