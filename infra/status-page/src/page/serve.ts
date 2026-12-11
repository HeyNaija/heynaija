// The page as the Worker sends it: the whole HTML with the numbers of the moment, so it
// reads without JavaScript. The script, styles and font are static files (public/,
// built by build.mjs) that Cloudflare serves before the Worker is asked.

import type { OwnerData, PublicData } from '../views'
import { appFrom, appView, type AppName } from './model'
import { renderDocument } from './render'

/**
 * Only the page's own files: no inline script or style, no other site. The data is
 * JSON in a script element of type application/json, which never runs.
 */
export const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ')

export function pageHtml(data: PublicData | OwnerData, app: AppName): string {
  return renderDocument({ data, app, views: { production: appView(data, 'production'), staging: appView(data, 'staging') } })
}

export function pageResponse(data: PublicData | OwnerData, asked: string | null, headers: Record<string, string> = {}): Response {
  return new Response(pageHtml(data, appFrom(asked)), {
    headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': CSP, ...headers },
  })
}
