import type { Instrumentation } from 'next'
import { forgetFailedPage } from './lib/page-cache.ts'

// Next.js calls this when a request fails on the server. A visitor's page that failed
// while it was being drawn has already gone out as a 200, so the proxy in front of
// the web app is told not to give it to other visitors (docs/adr/0043).
export const onRequestError: Instrumentation.onRequestError = async (_error, request, context) => {
  await forgetFailedPage(request, context.routeType)
}
