// Runs in the browser before the app starts (Next.js instrumentation-client).
import { noteNavigationStart } from './lib/navigation-start'

/** Notes where each navigation is going, so nothing rewrites the address under it (lib/navigation-start.ts). */
export function onRouterTransitionStart(url: string): void {
  noteNavigationStart(url)
}
