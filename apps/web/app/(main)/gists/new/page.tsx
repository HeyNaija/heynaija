import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { Suspense } from 'react'
import { StartGist } from '@/app/ui/gists/start-gist'
import { getCommunities, getViewer } from '@/lib/api'
import { BOT_ONLY } from '@/lib/automated'

export const metadata: Metadata = { title: 'Start a Gist', robots: { index: false } }

export default function NewGistPage() {
  return (
    <>
      <noscript>
        <p className="notice">Gists need JavaScript to play audio. Turn it on in your browser, then reload this page.</p>
      </noscript>
      <Suspense fallback={null}>
        <NewGist />
      </Suspense>
    </>
  )
}

async function NewGist() {
  const viewer = await getViewer()
  // Only a member who may host has this page; one who may only listen is not offered it.
  if (viewer.state !== 'member' || !viewer.me.features.gists || !viewer.me.gistStage) notFound()
  // Who can listen: everyone, or the members of one of the host's communities.
  const communities = (await getCommunities()).filter((c) => c.viewerIsMember && !BOT_ONLY[c.slug]).map((c) => ({ id: c.id, name: c.name }))
  return <StartGist communities={communities} scheduling={viewer.me.features.gistScheduling === true} />
}
