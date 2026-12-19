// The address the router last started moving to, noted by `onRouterTransitionStart`
// (apps/web/instrumentation-client.ts). Rewriting the address with
// `history.replaceState` while a navigation is on its way makes the router restore
// the page it is on and drop that navigation, so a tap on a link is lost. Code that
// rewrites the address asks `navigatingAway()` first.

const KEY = Symbol.for('heynaija.navigationStart')
type Holder = { [KEY]?: string }

/** Called when the router starts a navigation (a link, `router.push`, back or forward). */
export function noteNavigationStart(url: string): void {
  ;(globalThis as Holder)[KEY] = url
}

/**
 * Whether a navigation that started for `started` is still on its way from `here`:
 * its address (path and query, not the part after #) is not the one the page is on.
 * Once it lands, the page is on that address and this is false again.
 */
export function leadsAway(started: string | undefined, here: string): boolean {
  if (!started) return false
  const to = new URL(started, here)
  const at = new URL(here)
  return to.origin !== at.origin || to.pathname !== at.pathname || to.search !== at.search
}

/** In the browser: whether the member has started moving to another address that has not loaded yet. */
export function navigatingAway(): boolean {
  if (typeof window === 'undefined') return false
  return leadsAway((globalThis as Holder)[KEY], window.location.href)
}
