/**
 * The text of a post and its links behind words, as the composer's form sends them.
 *
 * Once the page is alive the composer sends `postText` (short links in full, trimmed)
 * and `textLinks`, whose offsets are counted in that text. Before that, or without
 * JavaScript, only the box itself is sent, as `text`, and it has no links behind words.
 *
 * A form is sent as multipart, which turns every line break into "\r\n" (even in a
 * hidden field), while the composer counted the offsets with "\n". So line breaks are
 * put back as "\n" here, or each one before a link would move its words one place on.
 */
export function postTextOf(formData: FormData): string {
  const written = formData.get('postText') ?? formData.get('text')
  return String(written ?? '').replace(/\r\n?/g, '\n')
}

export type TextLinkInput = { start: number; length: number; url: string }

/** The composer's links behind words: whatever does not read as a list of them is left out. */
export function textLinksOf(formData: FormData): TextLinkInput[] {
  try {
    const list: unknown = JSON.parse(String(formData.get('textLinks') ?? '[]'))
    if (!Array.isArray(list)) return []
    return list
      .filter(
        (l): l is TextLinkInput =>
          typeof l === 'object' && l !== null && typeof l.start === 'number' && typeof l.length === 'number' && typeof l.url === 'string',
      )
      .map(({ start, length, url }) => ({ start, length, url }))
  } catch {
    return []
  }
}

/** What to tell the author when the API refuses their links behind words (`text_links_invalid`). */
export const TEXT_LINKS_REFUSED =
  'One of your links cannot be posted. Its words must be on one line, cannot be a web address, and cannot include a mention or a hashtag.'
