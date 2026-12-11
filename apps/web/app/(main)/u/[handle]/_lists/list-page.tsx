import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { Suspense } from 'react'
import { EmptyState } from '@/app/ui/empty-state'
import { FollowList } from '@/app/ui/follow-list'
import { LockIcon, PeopleIcon, PreviousIcon } from '@/app/ui/icons'
import { PostsSkeleton } from '@/app/ui/post-item'
import { findProfile, getFollowList, getViewer } from '@/lib/api'
import { signInUrl } from '@/lib/auth/server'
import { emptyList, LIST_TABS, type ListKind, listHref, listTitle, tabsFor } from '@/lib/follow-lists'
import { siteOrigin } from '@/lib/previews'

type Params = Promise<{ handle: string }>
type Search = Promise<Record<string, string | string[] | undefined>>

/**
 * The title, as X's ("People following Ada Obi (@ada)"). Never in search: the lists
 * are for members, and the sitemap lists only profiles (docs/adr/0046).
 */
export async function listMetadata(params: Params, list: ListKind): Promise<Metadata> {
  const { handle } = await params
  const profile = await findProfile(handle)
  const owner = profile && !('movedTo' in profile) ? profile : { handle, displayName: null }
  return { title: listTitle(list, owner), robots: { index: false, follow: false } }
}

/** One of the lists on a profile: its tabs, then the people, newest follow first. */
export function ListPage({ params, searchParams, list }: { params: Params; searchParams: Search; list: ListKind }) {
  return (
    <Suspense fallback={<PostsSkeleton />}>
      <ListView params={params} searchParams={searchParams} list={list} />
    </Suspense>
  )
}

async function ListView({ params, searchParams, list }: { params: Params; searchParams: Search; list: ListKind }) {
  const [{ handle }, { cursor: raw }] = await Promise.all([params, searchParams])
  const cursor = typeof raw === 'string' ? raw : undefined
  const [profile, viewer] = await Promise.all([findProfile(handle), getViewer()])
  if (!profile) notFound()
  if ('movedTo' in profile) redirect(listHref(profile.movedTo, list))
  const here = listHref(profile.handle, list)
  // The lists are for members, as on X. Signed out: sign in, then back here
  // (docs/deployment/app-links.md). Signed in but refused: /login says why.
  if (viewer.state === 'anonymous') redirect(signInUrl(new URL(here, siteOrigin).href))
  if (viewer.state !== 'member') redirect('/login')
  // Your own followers are all people you know.
  if (list === 'known' && profile.isSelf) redirect(listHref(profile.handle, 'followers'))

  const page = await getFollowList(profile.handle, list, cursor)
  if (page === 'signedOut') redirect(signInUrl(new URL(here, siteOrigin).href))
  if (!page) notFound()
  const name = profile.displayName ?? `@${profile.handle}`
  const label = `${LIST_TABS[list]}: ${listTitle(list, profile)}`

  return (
    <div className="page-stack">
      <header className="page-header">
        <Link href={`/u/${encodeURIComponent(profile.handle)}`} prefetch={false} className="inline-flex items-center gap-1 text-sm font-medium text-muted hover:text-ink hover:underline">
          <PreviousIcon size={16} /> Back to the profile
        </Link>
        <h1 className="page-title mt-3 break-words">{name}</h1>
        {profile.displayName ? <p className="mt-1 break-words text-sm text-muted">@{profile.handle}</p> : null}
      </header>

      <nav aria-label={`@${profile.handle}'s lists`} className="feed-tabs follow-tabs">
        {tabsFor(profile.isSelf).map((t) => (
          <Link key={t} href={listHref(profile.handle, t)} prefetch={false} aria-current={t === list ? 'page' : undefined} className="feed-tab">
            {LIST_TABS[t]}
          </Link>
        ))}
      </nav>

      {'hidden' in page ? (
        <div className="content-panel">
          {page.hidden === 'blocked' ? (
            <EmptyState
              icon={<LockIcon size={24} />}
              title={`You blocked @${profile.handle}`}
              action={<Link href={`/u/${encodeURIComponent(profile.handle)}`} className="btn btn-secondary">Go to their profile</Link>}
            >
              Unblock them on their profile to see who follows them and whom they follow.
            </EmptyState>
          ) : (
            <EmptyState icon={<LockIcon size={24} />} title={`Only @${profile.handle} can see this list`}>
              The number of people stays on their profile.
            </EmptyState>
          )}
        </div>
      ) : page.members.length ? (
        // Keyed so moving to another tab or page starts a fresh list.
        <FollowList key={`${list}:${cursor ?? ''}`} handle={profile.handle} list={list} members={page.members} cursor={page.cursor} label={label} />
      ) : (
        <div className="content-panel">
          {cursor ? (
            <EmptyState icon={<PeopleIcon size={24} />} title="Nobody more to show">
              <Link href={here} className="font-semibold text-accent-strong hover:underline">Back to the start of the list</Link>
            </EmptyState>
          ) : (
            <EmptyState icon={<PeopleIcon size={24} />} title={emptyList(list, profile).title}>
              {emptyList(list, profile).detail}
            </EmptyState>
          )}
        </div>
      )}
    </div>
  )
}
