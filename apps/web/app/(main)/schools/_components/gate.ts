import { notFound, redirect } from 'next/navigation'
import { getViewer, type Me } from '@/lib/api'
import { signInUrl } from '@/lib/auth/server'
import { siteOrigin } from '@/lib/previews'
import { SchoolsClosedError } from '@/lib/schools-server'

/**
 * Who may see Find your set's pages (docs/adr/0050): signed out, sign in and come
 * back to `here`; signed in but refused, /login says why. While the `findYourSet`
 * flag is off for the member, or they are under 18 or have no date of birth (the API
 * turns the feature off for them in /v1/me), the pages are not there.
 */
export async function schoolsMember(here: string): Promise<Me> {
  const viewer = await getViewer()
  if (viewer.state === 'anonymous') redirect(signInUrl(new URL(here, siteOrigin).href))
  if (viewer.state !== 'member') redirect('/login')
  if (!viewer.me.features.findYourSet) notFound()
  return viewer.me
}

/** Runs the page's reads; if the API says Find your set is not open to this member after all, the page is not there. */
export async function orNotFound<T>(read: Promise<T>): Promise<T> {
  try {
    return await read
  } catch (err) {
    if (err instanceof SchoolsClosedError) notFound()
    throw err
  }
}

/** This year in Nigeria (WAT, UTC+1), for the year fields' limits. */
export const lagosYear = () => new Date(Date.now() + 60 * 60 * 1000).getUTCFullYear()
