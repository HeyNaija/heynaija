import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { Suspense } from 'react'
import { LockIcon, PreviousIcon, SearchIcon } from '@/app/ui/icons'
import { PostsSkeleton } from '@/app/ui/post-item'
import { SameSchoolForm } from '@/app/ui/schools/change-actions'
import { closedText, resultPeople } from '@/app/ui/schools/school-result-item'
import { countryName, historyHref, KIND_LABELS, placeText, SCHOOL_NAME_MAX, type SchoolPage, sameSchoolHref } from '@/lib/schools'
import { getSchool, searchSchools } from '@/lib/schools-server'
import { orNotFound, schoolsMember } from '../../_components/gate'

const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/

// Members only, never indexed (docs/adr/0052).
export async function generateMetadata({ params }: PageProps<'/schools/[slug]/same'>): Promise<Metadata> {
  const { slug } = await params
  const school = SLUG.test(slug) ? await getSchool(slug).catch(() => null) : null
  return { title: school ? `Same school as another? · ${school.name}` : 'Same school as another?', robots: { index: false } }
}

/**
 * "Same school as another?" (docs/adr/0052): find the other school where this one
 * is, and suggest that the two are one school. Both schools' members answer.
 */
export default function SameSchoolPage({ params, searchParams }: PageProps<'/schools/[slug]/same'>) {
  return (
    <div className="page-stack">
      <Suspense fallback={<PostsSkeleton />}>
        <SameSchool params={params} searchParams={searchParams} />
      </Suspense>
    </div>
  )
}

async function SameSchool({ params, searchParams }: Pick<PageProps<'/schools/[slug]/same'>, 'params' | 'searchParams'>) {
  const { slug } = await params
  if (!SLUG.test(slug) || slug.length > 80) notFound()
  const query = await searchParams
  // Asked once the form is sent, even with no name: then every school in its state.
  const q = typeof query.q === 'string' ? query.q.trim().slice(0, SCHOOL_NAME_MAX) : null
  await schoolsMember(`${sameSchoolHref(slug)}${q !== null ? `?q=${encodeURIComponent(q)}` : ''}`)
  const school = await orNotFound(getSchool(slug))
  if (!school) notFound()
  if (school.mergedInto) redirect(sameSchoolHref(school.mergedInto))
  const schoolHref = `/schools/${encodeURIComponent(school.slug)}`

  return (
    <>
      <header className="page-intro">
        <Link href={schoolHref} prefetch={false} className="inline-flex items-center gap-1 text-sm font-medium text-muted hover:text-ink hover:underline">
          <PreviousIcon size={16} /> <span className="[overflow-wrap:anywhere]">{school.name}</span>
        </Link>
        <h1 className="page-title mt-3">Same school as another?</h1>
        <p className="page-description">If this school is on the list twice, find the other one and say they are the same school.</p>
      </header>

      {!school.mine ? (
        <section className="content-panel flex flex-col gap-3" aria-label="Not on your list">
          <p className="text-[15px]">Add this school to your schools to say it is the same as another.</p>
          <p>
            <Link href={schoolHref} prefetch={false} className="font-semibold text-accent-strong hover:underline">
              Back to the school
            </Link>
          </p>
        </section>
      ) : school.locked ? (
        <section className="content-panel" aria-label="Locked">
          <p className="flex items-start gap-2 text-[15px]">
            <span className="mt-0.5 shrink-0 text-muted" aria-hidden="true">
              <LockIcon size={16} />
            </span>
            <span>
              Site moderators locked this school’s details, so it cannot be merged for now. Members can still add it to their schools.
            </span>
          </p>
        </section>
      ) : (
        <>
          <section className="content-panel flex flex-col gap-4" aria-labelledby="same-search-heading">
            <div>
              <h2 id="same-search-heading" className="section-title">
                Find the other school
              </h2>
              <ul className="mt-2 flex list-disc flex-col gap-1 pl-5 text-sm text-muted">
                <li>Members of both schools answer first.</li>
                <li>The school with more members stays. The other’s names, places and members come together with it.</li>
                <li>Anyone who is moved can go back with This isn’t my school.</li>
              </ul>
            </div>
            <form action={sameSchoolHref(school.slug)} role="search" aria-label="Schools" className="flex flex-col gap-3">
              <div className="flex flex-col gap-1.5">
                <label htmlFor="same-name" className="field-label">
                  Name of the other school
                </label>
                <input
                  id="same-name"
                  name="q"
                  maxLength={SCHOOL_NAME_MAX}
                  autoComplete="off"
                  defaultValue={q ?? ''}
                  placeholder="Adventist"
                  className="field field-sm"
                  aria-describedby="same-name-hint"
                />
                <p id="same-name-hint" className="field-hint">
                  Searches {searchArea(school)}. Leave it empty to see every school there.
                </p>
              </div>
              <div>
                <button type="submit" className="btn btn-primary">
                  <SearchIcon size={18} /> Search
                </button>
              </div>
            </form>
          </section>
          {q !== null ? <Results school={school} q={q} /> : null}
        </>
      )}

      <p className="px-1 text-sm text-muted">
        Merges and every other change are on the school’s{' '}
        <Link href={historyHref(school.slug)} prefetch={false} className="font-semibold text-accent-strong hover:underline">
          History
        </Link>{' '}
        page.
      </p>
    </>
  )
}

/** Where the search looks: the school's state in Nigeria, or its country abroad. */
function searchArea(school: SchoolPage): string {
  const place = school.place
  if (!place) return 'schools in Nigeria'
  if (place.country !== 'NG') return `schools in ${countryName(place.country)}`
  if (!place.stateName) return 'schools in Nigeria'
  return place.state === 'fct' ? 'schools in the Federal Capital Territory' : `schools in ${place.stateName} State`
}

/** Schools found where this one is, leaving it out (merged schools are never found), each with Same school. */
async function Results({ school, q }: { school: SchoolPage; q: string }) {
  const place = school.place
  const found = await orNotFound(
    searchSchools({
      country: place?.country ?? 'NG',
      ...(place?.country === 'NG' && place.state ? { state: place.state } : {}),
      ...(q ? { q } : {}),
    }),
  )
  if ('refused' in found) {
    return (
      <p role="alert" className="content-panel text-sm text-danger">
        {found.refused}
      </p>
    )
  }
  const others = found.schools.filter((s) => s.slug !== school.slug)
  return (
    <section className="content-panel flex flex-col gap-4" aria-labelledby="same-results-heading">
      <h2 id="same-results-heading" className="section-title">
        {others.length === 0 ? 'No other school found' : others.length === 1 ? '1 school found' : `${others.length} schools found`}
      </h2>
      {others.length === 0 ? (
        <p className="text-[15px]">Try fewer words or another spelling.</p>
      ) : (
        <ul className="school-results">
          {others.map((other) => (
            <li key={other.slug} className="school-result flex-wrap">
              <div className="min-w-0 flex-1 basis-56">
                <h3 className="text-[15px] font-semibold [overflow-wrap:anywhere]">
                  <Link href={`/schools/${encodeURIComponent(other.slug)}`} prefetch={false} className="hover:underline">
                    {other.name}
                  </Link>
                </h3>
                <p className="mt-0.5 text-sm text-muted [overflow-wrap:anywhere]">
                  {[KIND_LABELS[other.kind], other.place ? placeText(other.place) : null, other.operating === 'closed' ? closedText(other.closedYear) : null]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
                <p className="mt-1 text-sm">{resultPeople(other, null)}</p>
              </div>
              <SameSchoolForm slug={school.slug} other={other.slug} otherName={other.name} />
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
