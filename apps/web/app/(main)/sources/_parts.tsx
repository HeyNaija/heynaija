import Link from 'next/link'
import type { ReactNode } from 'react'
import { anchorFor, calendarDay, slips, sourceHref, unitKind, type SourceSummary, type Unit } from '@/lib/sources'

// What the three /sources pages share: how a copy is described, the notice that
// it is the law's text and not advice, and the links at the foot.

/** A link that leaves HeyNaija. */
export function Out({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  )
}

/**
 * At the top of every page: whether a person has checked this copy yet, and that
 * the words are the law's, not advice. `many` for a page about the whole source.
 */
export function LawNotice({ source, many = false }: { source?: SourceSummary; many?: boolean }) {
  const law = many
    ? 'These pages give the text of the law. They are not legal advice. The courts decide what the law means.'
    : 'This page gives the text of the law. It is not legal advice. The courts decide what the law means.'
  return (
    <div className="notice source-notice" role="note">
      {source && !source.checked ? (
        <p>
          <strong>This copy is still being checked.</strong> Before you rely on it, compare it with{' '}
          <Out href={source.from}>the edition (PDF)</Out>.
        </p>
      ) : null}
      <p>{law}</p>
    </div>
  )
}

/** Where a copy came from, whether it has been checked, and what it leaves out; with a unit, what we corrected in it. */
export function AboutCopy({ source, unit }: { source: SourceSummary; unit?: Unit }) {
  return (
    <dl className="source-facts">
      <dt>Edition</dt>
      <dd>{source.edition}</dd>
      <dt>Where it came from</dt>
      <dd>
        <Out href={source.from}>Open the edition (PDF)</Out>. We downloaded it on {calendarDay(source.retrieved)}.
      </dd>
      <dt>Checked</dt>
      <dd>
        {source.checked
          ? `${source.checked.by} checked this copy against the originals on ${calendarDay(source.checked.on)}.`
          : 'Not yet. A person has still to compare this copy with the edition and the Acts that changed it.'}
      </dd>
      {unit && unit.corrected > 0 ? (
        <>
          <dt>Corrections</dt>
          <dd>
            We corrected {slips(unit.corrected)} in the edition’s text of this {unitKind(unit)}, against the amending Act
            or the 1999 print.
          </dd>
        </>
      ) : null}
      {source.omitted.length > 0 ? (
        <>
          <dt>Left out of this copy</dt>
          <dd>{source.omitted.join(', ')}</dd>
        </>
      ) : null}
    </dl>
  )
}

/**
 * Where a unit sits: the source, then its chapter, part and heading, outermost
 * first. Each links to its place in the contents.
 */
export function SourceTrail({ source, group }: { source: SourceSummary; group: string[] }) {
  const contents = sourceHref(source.id)
  return (
    <nav aria-label="Where this sits">
      <ol className="source-trail">
        <li>
          <Link href={contents}>{source.title}</Link>
        </li>
        {group.map((title, depth) => (
          <li key={`${depth}-${title}`}>
            <span className="source-trail-mark" aria-hidden="true">
              ›
            </span>
            <Link href={`${contents}#${anchorFor(group.slice(0, depth + 1))}`}>{title}</Link>
          </li>
        ))}
      </ol>
    </nav>
  )
}

/** The foot of each page: back up a level, and how Keke uses these pages. `list` on the list of sources itself. */
export function SourcesFooter({ source, list = false }: { source?: SourceSummary; list?: boolean }) {
  return (
    <>
      <p>Keke quotes these pages when it answers a question. Ask in any post: write @keke and your question.</p>
      <ul className="policy-links">
        {source ? (
          <li>
            <Link href={sourceHref(source.id)}>Contents</Link>
          </li>
        ) : null}
        {list ? null : (
          <li>
            <Link href="/sources">All of Keke’s sources</Link>
          </li>
        )}
        <li>
          <Link href="/about/keke">How Keke answers</Link>
        </li>
      </ul>
    </>
  )
}
