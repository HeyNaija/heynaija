import { linkLabel, type TextPart } from './mentions.ts'

// Kept apart from lib/promise-book.ts, which holds the whole data file, so the
// form on /mod does not carry it to the browser.

/**
 * Post text as /mod's preview shows it: web addresses linked, the rest as
 * written. Close to what the API finds, not the same: the posted entry is what counts.
 */
export function previewParts(text: string): TextPart[] {
  const parts: TextPart[] = []
  let at = 0
  for (const m of text.matchAll(/https?:\/\/[^\s<>"]+/g)) {
    const url = m[0].replace(/[.,;:!?)\]]+$/, '')
    if (m.index > at) parts.push({ text: text.slice(at, m.index) })
    parts.push({ text: url, href: url, label: linkLabel(url) })
    at = m.index + url.length
  }
  if (at < text.length) parts.push({ text: text.slice(at) })
  return parts
}
