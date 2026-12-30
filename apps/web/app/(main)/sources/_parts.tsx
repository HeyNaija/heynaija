import Link from 'next/link'
import type { ReactNode } from 'react'
import { anchorFor, calendarDay, siteName, slips, sourceHref, unitKind, type SourceSummary, type Unit } from '@/lib/sources'

// What the three /sources pages share: how a copy is described, the notice that
// says what its words are (the law's text, or one account of the past), and the
// links at the foot.

/** A link that leaves HeyNaija. */
export function Out({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  )
}

/**
 * At the top of every page: whether a person has checked this copy yet, and what
 * its words are: the law's, and not advice, or one account of the past. `many` for
 * a page about a whole source, `mistakes` for a section with some we know of.
 */
export function SourceNotice({ source, many = false, mistakes = false }: { source: SourceSummary; many?: boolean; mistakes?: boolean }) {
  return (
    <div className="notice source-notice" role="note">
      {source.checked ? null : (
        <p>
          <strong>This copy is still being checked.</strong> Before you rely on it, compare it with{' '}
          <Out href={source.from}>{source.kind === 'history' ? 'the online edition' : 'the edition (PDF)'}</Out>
          {source.kind === 'history' ? ' or the printed book' : ''}.
        </p>
      )}
      {source.kind === 'history' ? <HistoryWords speaker={source.speaker} many={many} /> : <LawWords many={many} />}
      {mistakes ? (
        <p>
          <strong>Some of it is wrong.</strong> <a href="#left-out">See the mistakes we know of</a>.
        </p>
      ) : null}
    </div>
  )
}

/** The same for the list of every source: what each kind of source is. */
export function SourcesNotice({ sources }: { sources: SourceSummary[] }) {
  const histories = sources.filter((s) => s.kind === 'history')
  return (
    <div className="notice source-notice" role="note">
      {histories.length === 0 ? <LawWords many /> : null}
      {histories.length > 0 && histories.length < sources.length ? (
        <p>For a law, these pages give its text. They are not legal advice. The courts decide what the law means.</p>
      ) : null}
      {histories.length > 0 ? <p>A history is one account of the past. Other accounts differ.</p> : null}
    </div>
  )
}

const LawWords = ({ many }: { many: boolean }) => (
  <p>
    {many ? 'These pages give the text of the law. They are not legal advice.' : 'This page gives the text of the law. It is not legal advice.'}{' '}
    The courts decide what the law means.
  </p>
)

const HistoryWords = ({ speaker, many }: { speaker?: string; many: boolean }) => (
  <p>
    {many ? 'These pages give' : 'This page gives'} one account of Nigeria’s past{speaker ? `: ${speaker}` : ''}. It shows how
    its authors saw things when they wrote. Some of its words are of that time too. Other accounts differ.
  </p>
)

/**
 * A history's words that Keke leaves out: each mistake we can show, with what is
 * right and where we read it, then how many more passages there are.
 */
export function LeftOut({ avoid }: { avoid: NonNullable<Unit['avoid']> }) {
  const mistakes = avoid.filter((a) => a.right)
  const others = avoid.length - mistakes.length
  return (
    <section id="left-out" className="policy-section" aria-labelledby="left-out-heading">
      <h2 id="left-out-heading" className="section-title">
        {mistakes.length > 0 ? 'Mistakes we know of' : 'What Keke leaves out'}
      </h2>
      <div className="policy-body">
        {mistakes.length > 0 ? (
          <>
            <p>The text above is the study’s own, with its mistakes. Keke does not use a sentence with any of these words in it:</p>
            <ul>
              {mistakes.map((a) => (
                <li key={a.words}>
                  “{a.words.replace(/"([^"]*)"/g, '‘$1’')}”. {a.right}
                  {a.from ? (
                    <>
                      {' '}
                      Source: <Out href={a.from}>{siteName(a.from)}</Out>.
                    </>
                  ) : null}
                </li>
              ))}
            </ul>
          </>
        ) : null}
        {others > 0 ? (
          <p>
            Keke {mistakes.length > 0 ? 'also ' : ''}leaves out {others} {mistakes.length > 0 ? 'other ' : ''}
            {others === 1 ? 'passage of this section. It looks' : 'passages of this section. Each looks'} wrong, is disputed,
            or is unfair to a person or a people.
          </p>
        ) : null}
      </div>
    </section>
  )
}

/** Where a copy came from, whether it has been checked, and what it leaves out; with a unit, what we corrected in it. */
export function AboutCopy({ source, unit }: { source: SourceSummary; unit?: Unit }) {
  const history = source.kind === 'history'
  return (
    <dl className="source-facts">
      <dt>Edition</dt>
      <dd>{source.edition}</dd>
      <dt>Where it came from</dt>
      <dd>
        <Out href={source.from}>{history ? 'Open the online edition' : 'Open the edition (PDF)'}</Out>. We{' '}
        {history ? 'copied' : 'downloaded'} it on {calendarDay(source.retrieved)}.
      </dd>
      <dt>Checked</dt>
      <dd>
        {source.checked
          ? `${source.checked.by} checked this copy against the originals on ${calendarDay(source.checked.on)}.`
          : `Not yet. A person has still to compare this copy with ${history ? 'the printed book' : 'the original'}.`}
      </dd>
      {unit && unit.corrected > 0 ? (
        <>
          <dt>Corrections</dt>
          <dd>
            {history
              ? `We corrected ${slips(unit.corrected)} in the online text of this section, such as a word mistyped.`
              : `We corrected ${slips(unit.corrected)} in the edition’s text of this ${unitKind(unit)}, against the amending Act or the 1999 print.`}
          </dd>
        </>
      ) : null}
      {unit?.contested ? (
        <>
          <dt>What Keke does not answer</dt>
          <dd>Questions about {unit.contested}.</dd>
        </>
      ) : null}
      {source.omitted.length > 0 ? (
        <>
          <dt>Left out of this copy</dt>
          {source.omitted.map((part) => (
            <dd key={part}>{part}</dd>
          ))}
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
