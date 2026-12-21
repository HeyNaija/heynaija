import type { Metadata } from 'next'
import Link from 'next/link'
import { Suspense } from 'react'
import { EmptyState } from '@/app/ui/empty-state'
import { LockIcon, SchoolIcon, SearchIcon } from '@/app/ui/icons'
import { PostsSkeleton } from '@/app/ui/post-item'
import { FocusedStatus } from '@/app/ui/schools/change-actions'
import { ChangeCard } from '@/app/ui/schools/change-card'
import { PlaceFields } from '@/app/ui/schools/place-fields'
import { closedText, SchoolResultItem } from '@/app/ui/schools/school-result-item'
import {
  type ChangeView,
  doneText,
  KIND_LABELS,
  type MySchool,
  peopleText,
  placeText,
  SCHOOL_NAME_MAX,
  type SchoolSearch,
  searchFromParams,
  searchQueryString,
  listSets,
  setsName,
  yearsText,
} from '@/lib/schools'
import { getMySchools, getSchoolPlaces, getSchoolQuestions, type SearchAnswer, searchSchools } from '@/lib/schools-server'
import { type Circle, circleHref, circlesAt } from '@/lib/circles'
import { getMyCircles } from '@/lib/circles-server'
import { lagosYear, orNotFound, schoolsMember } from './_components/gate'

// Members only, and only while the `findYourSet` flag is on for them (docs/adr/0050).
export const metadata: Metadata = { title: 'Find your set', robots: { index: false } }

/** Find your set (docs/adr/0050): your schools, and a search by place, year and name. */
export default function SchoolsPage({ searchParams }: PageProps<'/schools'>) {
  return (
    <div className="page-stack">
      <header className="page-intro">
        <p className="page-eyebrow">Schools</p>
        <h1 className="page-title">Find your set</h1>
        <p className="page-description">
          Add the schools you went to and your years there. Find a school by where it is, a year you were there and its
          name, even one that has closed.
        </p>
      </header>
      <Suspense fallback={<PostsSkeleton />}>
        <FindYourSet searchParams={searchParams} />
      </Suspense>
    </div>
  )
}

async function FindYourSet({ searchParams }: Pick<PageProps<'/schools'>, 'searchParams'>) {
  const params = await searchParams
  const search = searchFromParams(params)
  await schoolsMember(search ? `/schools?${searchQueryString(search)}` : '/schools')
  const [places, mine, found, questions, circles] = await orNotFound(
    Promise.all([
      getSchoolPlaces(),
      getMySchools(),
      search ? searchSchools(search) : Promise.resolve(null),
      getSchoolQuestions(),
      getMyCircles(),
    ]),
  )
  // After an answer to one of the questions (docs/adr/0052).
  const answered = typeof params.done === 'string' ? doneText(params.done, typeof params.status === 'string' ? params.status : null) : null

  return (
    <>
      {params.removed === '1' ? (
        <p role="status" className="content-panel text-sm">
          Removed from your schools.
        </p>
      ) : null}
      {answered ? <FocusedStatus className="content-panel text-sm">{answered}</FocusedStatus> : null}
      {questions.length ? <Questions changes={questions} /> : null}
      {mine.length ? <YourSchools schools={mine} circles={circles} /> : null}

      <section className="content-panel flex flex-col gap-4" aria-labelledby="school-search-heading">
        <div>
          <h2 id="school-search-heading" className="section-title">
            {mine.length ? 'Find another school' : 'Find your school'}
          </h2>
          <p className="field-hint mt-1">Choose where it is, then narrow it down with a year or its name.</p>
        </div>
        <form action="/schools" className="flex flex-col gap-4" role="search" aria-label="Schools">
          <PlaceFields
            places={places}
            id="find"
            defaults={{ country: search?.country, state: search?.state, lga: search?.lga, town: search?.town }}
          />
          <div className="school-place-fields">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="find-year" className="field-label">
                A year you were there <span className="font-normal text-muted">(optional)</span>
              </label>
              <input
                id="find-year"
                name="year"
                type="number"
                inputMode="numeric"
                min={1900}
                max={lagosYear() + 7}
                defaultValue={search?.year}
                placeholder="2009"
                className="field field-sm"
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="find-name" className="field-label">
                Name <span className="font-normal text-muted">(optional)</span>
              </label>
              <input
                id="find-name"
                name="q"
                maxLength={SCHOOL_NAME_MAX}
                autoComplete="off"
                defaultValue={search?.q}
                placeholder="Adventist"
                className="field field-sm"
              />
            </div>
          </div>
          <div>
            <button type="submit" className="btn btn-primary">
              <SearchIcon size={18} /> Search
            </button>
          </div>
        </form>
      </section>

      {search && found ? <Results search={search} found={found} /> : null}

      {!mine.length && !search ? (
        <div className="content-panel">
          <EmptyState
            icon={<SchoolIcon size={24} />}
            title="No schools yet"
            action={
              <Link href="/schools/new" className="btn btn-secondary btn-sm">
                Add a school
              </Link>
            }
          >
            Find a school you went to above, or add it if it is not here, with your years there.
          </EmptyState>
        </div>
      ) : null}
    </>
  )
}

/**
 * Waiting for your answer (docs/adr/0052): changes and merges at your schools that
 * other members suggested, with Yes and No on each. Not a notification: they wait here.
 */
function Questions({ changes }: { changes: ChangeView[] }) {
  const now = Date.now()
  return (
    <section id="questions" className="content-panel flex flex-col gap-4" aria-labelledby="school-questions-heading">
      <div>
        <h2 id="school-questions-heading" className="section-title">
          Waiting for your answer
        </h2>
        <p className="field-hint mt-1">
          Members of your schools suggested these changes. Say Yes if one is right, or No if it is not. Answers are counted, and
          nobody is named.
        </p>
      </div>
      <ul className="school-results">
        {changes.map((change) => (
          <ChangeCard key={change.id} change={change} slug={change.school.slug} back="/schools" now={now} school />
        ))}
      </ul>
    </section>
  )
}

/** One card per school you added: your years, how many from your set and your years are here, and a link to who they are. */
function YourSchools({ schools, circles }: { schools: MySchool[]; circles: Circle[] }) {
  return (
    <section className="content-panel flex flex-col gap-4" aria-labelledby="your-schools-heading">
      <div className="section-heading">
        <h2 id="your-schools-heading" className="section-title">
          Your schools
        </h2>
        {circles.length ? (
          <Link href="/circles" prefetch={false} className="text-sm font-semibold text-accent-strong hover:underline">
            Your circles
          </Link>
        ) : null}
      </div>
      <ul className="school-results">
        {schools.map((school) => (
          <li key={school.slug} className="school-result">
            <div className="min-w-0 flex-1">
              <h3 className="text-[15px] font-semibold [overflow-wrap:anywhere]">
                <Link href={`/schools/${school.slug}`} className="hover:underline">
                  {school.name}
                </Link>
              </h3>
              <p className="mt-0.5 text-sm text-muted [overflow-wrap:anywhere]">
                {[
                  KIND_LABELS[school.kind],
                  school.place ? placeText(school.place) : null,
                  yearsText(school.entry),
                  school.operating === 'closed' ? closedText(school.closedYear) : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
              <dl className="school-counts">
                {school.set !== null ? (
                  <div>
                    <dt>Your {setsName(listSets(school.entry))}:</dt>
                    <dd>{peopleText(school.set)}</dd>
                  </div>
                ) : null}
                <div>
                  <dt>Around your years:</dt>
                  <dd>{peopleText(school.years)}</dd>
                </div>
              </dl>
              <p className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm">
                <Link href={`/schools/${school.slug}#people`} className="font-semibold text-accent-strong hover:underline">
                  {school.entry.findable === 'only_me' ? 'See how to find them' : 'See who’s here'}
                  <span className="sr-only"> at {school.name}</span>
                </Link>
                {/* Its circles you are in (docs/adr/0053), your set's first. */}
                {circlesAt(circles, school.slug)
                  .filter((circle) => circle.joined)
                  .map((circle) => (
                    <Link key={circle.id} href={circleHref(circle.id)} prefetch={false} className="inline-flex items-center gap-1 font-semibold text-accent-strong hover:underline">
                      <LockIcon size={14} />
                      {circle.kind === 'set' ? `Your ${circle.year} set’s circle` : 'All-years circle'}
                      <span className="sr-only"> at {school.name}</span>
                    </Link>
                  ))}
              </p>
            </div>
          </li>
        ))}
      </ul>
      <p className="field-hint">
        Counts leave you out, and say “a few” for one or two people. Only members who added a school themselves are
        counted.
      </p>
    </section>
  )
}

function Results({ search, found }: { search: SchoolSearch; found: SearchAnswer }) {
  const year = search.year ?? null
  const add = `/schools/new?${addQuery(search)}`
  if ('refused' in found) {
    return (
      <p role="alert" className="content-panel text-sm text-danger">
        {found.refused}
      </p>
    )
  }
  if (!found.schools.length) {
    return (
      <section className="content-panel" aria-labelledby="school-results-heading">
        <h2 id="school-results-heading" className="sr-only">
          Schools found
        </h2>
        <EmptyState
          icon={<SearchIcon size={24} />}
          title="No school matches"
          action={
            <Link href={add} className="btn btn-primary">
              Add your school
            </Link>
          }
        >
          Try fewer words, another spelling or no LGA. If your school is not here yet, add it.
        </EmptyState>
      </section>
    )
  }
  return (
    <section className="content-panel flex flex-col gap-4" aria-labelledby="school-results-heading">
      <h2 id="school-results-heading" className="section-title">
        {found.schools.length === 1 ? '1 school found' : `${found.schools.length} schools found`}
      </h2>
      <ul className="school-results">
        {found.schools.map((school) => (
          <SchoolResultItem key={school.slug} school={school} year={year} />
        ))}
      </ul>
      <p className="border-t border-[var(--line)] pt-4 text-sm">
        Not one of these?{' '}
        <Link href={add} className="font-semibold text-accent-strong hover:underline">
          Add your school
        </Link>
      </p>
    </section>
  )
}

/** The Add a school form, filled in with the place and name searched for. */
function addQuery(search: SchoolSearch): string {
  const query = new URLSearchParams({ country: search.country })
  if (search.state) query.set('state', search.state)
  if (search.lga) query.set('lga', search.lga)
  if (search.town) query.set('town', search.town)
  if (search.q) query.set('name', search.q)
  return query.toString()
}
