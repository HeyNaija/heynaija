import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Suspense } from 'react'
import { PostsSkeleton } from '@/app/ui/post-item'
import { getCommunities, getTriviaList, getViewer } from '@/lib/api'
import { lagosInput } from '../../competitions/_bits'
import { RoundForm } from '../_components/round-form'
import { blankQuestion, firstPlace, hostPlaces } from '../_components/round-draft'
import { requireGames } from '../../_components/require-games'

export const metadata: Metadata = { title: 'Host a trivia round', robots: { index: false } }

/** A moderator who is an adult writes a new round: a site moderator anywhere, a community moderator in their communities (docs/adr/0028, phase 7). */
export default function HostTriviaPage() {
  return (
    <div className="page-stack">
      <header className="page-intro">
        <p className="page-eyebrow">
          <Link href="/games/trivia" className="hover:underline">Trivia</Link>
        </p>
        <h1 className="page-title">Host a round</h1>
      </header>
      <Suspense fallback={<PostsSkeleton />}>
        <NewRound />
      </Suspense>
    </div>
  )
}

async function NewRound() {
  const viewer = await getViewer()
  requireGames(viewer, '/games/trivia/host')
  const list = await getTriviaList()
  if (!list?.mayHost) notFound()
  // A site moderator may post anywhere, Game Night by default; a community moderator in their own communities.
  const places = hostPlaces(list.hostsIn, list.hostsIn ? [] : await getCommunities())
  // Tomorrow at 8 pm, Lagos time: a starting point to change.
  const day = 86_400_000
  const start = new Date(Math.ceil(Date.now() / day) * day + 19 * 3_600_000)
  return (
    <section className="content-panel">
      <RoundForm
        places={places}
        defaults={{ title: '', community: firstPlace(places), startsAt: lagosInput(start), secondsPerQuestion: 20, autoAdvance: false, poster: null, questions: [blankQuestion('choice')] }}
      />
    </section>
  )
}
