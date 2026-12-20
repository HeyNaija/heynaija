import type { Metadata } from 'next'
import { Suspense } from 'react'
import { AddSchoolForm } from '@/app/ui/schools/add-school-form'
import { PostsSkeleton } from '@/app/ui/post-item'
import { getSchoolPlaces } from '@/lib/schools-server'
import { lagosYear, orNotFound, schoolsMember } from '../_components/gate'

export const metadata: Metadata = { title: 'Add a school', robots: { index: false } }

/** Adds a school that is not on the list yet (docs/adr/0050). Search sends members here with the place and name they searched for. */
export default function AddSchoolPage({ searchParams }: PageProps<'/schools/new'>) {
  return (
    <div className="page-stack">
      <header className="page-intro">
        <p className="page-eyebrow">Find your set</p>
        <h1 className="page-title">Add a school</h1>
        <p className="page-description">
          Any school you went to can be added, even one that has closed or was never online. Give its name and place as
          they were in your years, so people from your set find it.
        </p>
      </header>
      <Suspense fallback={<PostsSkeleton />}>
        <AddSchool searchParams={searchParams} />
      </Suspense>
    </div>
  )
}

const PREFILLED = ['country', 'state', 'lga', 'town', 'name'] as const

async function AddSchool({ searchParams }: Pick<PageProps<'/schools/new'>, 'searchParams'>) {
  await schoolsMember('/schools/new')
  const params = await searchParams
  const places = await orNotFound(getSchoolPlaces())
  // Only what search knows; each is checked again by the API when the form is sent.
  const defaults: Record<string, string> = {}
  for (const key of PREFILLED) {
    const value = params[key]
    if (typeof value === 'string' && value.length <= 120) defaults[key] = value
  }
  return <AddSchoolForm places={places} thisYear={lagosYear()} defaults={defaults} />
}
