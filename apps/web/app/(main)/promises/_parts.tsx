import Link from 'next/link'
import type { ReactNode } from 'react'
import { formatDate, type Source } from '@/lib/promise-book'

/** A link that leaves HeyNaija, in a new tab. */
export function Out({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  )
}

/** A source in one line: its title as the link, who published it and when, and its archive copy. */
export function SourceLine({ source }: { source: Source }) {
  return (
    <>
      <Out href={source.url}>{source.title}</Out>, {source.publisher}
      {source.date ? <>, {formatDate(source.date)}</> : null}.
      {source.archive ? (
        <>
          {' '}
          <Out href={source.archive}>Archive copy</Out>.
        </>
      ) : null}
      {source.note ? <> {source.note}</> : null}
    </>
  )
}

/** The words of a source cited inline, after a sentence: "(Vanguard)". */
export function Cite({ source }: { source: Source }) {
  return (
    <>
      {' '}(<Out href={source.url}>{source.publisher}</Out>
      {source.date ? <>, {formatDate(source.date)}</> : null})
    </>
  )
}

/**
 * At the top of a page that two people have not yet checked. Production never
 * shows such a page: only development and staging do, for the checkers.
 */
export function DraftNotice() {
  return (
    <p className="notice policy-draft" role="note">
      <strong>Draft, not checked.</strong> Two people have not yet checked every link and quote on this page. It shows
      here only so they can check it. heynaija.ng shows it after they have.
    </p>
  )
}

/** What every Promise Book page says before anything else. */
export function QuoteOnlyNotice({ stories = true }: { stories?: boolean }) {
  return (
    <p className="notice" role="note">
      HeyNaija quotes and links. It does not say whether a promise was kept.
      {stories ? (
        <>
          {' '}
          Each entry is a story: open it and tap <strong>Follow story</strong> to be told of each update.
        </>
      ) : null}
    </p>
  )
}

/** The foot of every Promise Book page: where replies and corrections go. */
export function PromisesFooter({ shelf = true }: { shelf?: boolean }) {
  return (
    <p>
      To reply to an entry or send a correction, read <Link href="/about/promises#corrections">how the Promise Book works</Link>.
      {shelf ? (
        <>
          {' '}
          <Link href="/promises">All Promise Book pages</Link>
        </>
      ) : null}
    </p>
  )
}
