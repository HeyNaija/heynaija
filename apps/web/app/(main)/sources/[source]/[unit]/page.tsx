import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Suspense } from 'react'
import { PostsSkeleton } from '@/app/ui/post-item'
import { getSourceUnit } from '@/lib/api'
import { excerpt } from '@/lib/previews'
import { sitePicturePreview } from '@/lib/previews-server'
import { calendarDay, noteText, textLines, unitHeading, unitHref, unitKind, type UnitLink } from '@/lib/sources'
import { AboutCopy, LeftOut, SourceNotice, SourcesFooter, SourceTrail } from '../../_parts'

type Props = PageProps<'/sources/[source]/[unit]'>

/** A link to a section previews as its heading and the start of its words. */
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { source, unit } = await params
  const page = await getSourceUnit(source, unit)
  if (!page) return { robots: { index: false } }
  const title = `${unitHeading(page.unit)} · ${page.source.title}`
  const description = excerpt(page.unit.text, 150)
  // The API finds "254c" as well as "254C"; both are one page.
  return { title, description, ...(await sitePicturePreview('sources', { title, description, url: unitHref(page.source.id, page.unit.slug) })) }
}

/**
 * One unit of a source, a section or a part of a schedule: where it sits, its
 * exact words, notes of what changed it or on the copy, and where the copy came
 * from. Keke links here when it quotes it. Not found for an unknown source or
 * unit, or while the flag is off.
 */
export default function SourceUnitPage(props: Props) {
  return (
    <Suspense fallback={<PostsSkeleton />}>
      <UnitView {...props} />
    </Suspense>
  )
}

async function UnitView({ params }: Props) {
  const { source: id, unit: slug } = await params
  const page = await getSourceUnit(id, slug)
  if (!page) notFound()
  const { source, unit, prev, next } = page
  const kind = unitKind(unit)
  const history = source.kind === 'history'
  const lines = textLines(unit.text, unit.paragraphTitles)

  return (
    <article className="policy-page">
      <header className="page-intro">
        <SourceTrail source={source} group={unit.group} />
        <h1 className="page-title source-unit-title">{unitHeading(unit)}</h1>
      </header>

      <SourceNotice source={source} mistakes={Boolean(unit.avoid?.some((a) => a.right))} />

      {unit.replacedBy ? (
        <p className="notice" role="note">
          <strong>This {kind} was replaced</strong> by the {unit.replacedBy.act}, signed into law on{' '}
          {calendarDay(unit.replacedBy.assented)}.
          The words below are that Act’s, not the edition’s.
        </p>
      ) : null}

      <section id="text" className="policy-section" aria-labelledby="text-heading">
        <h2 id="text-heading" className="section-title">
          The text of {unit.cite}
        </h2>
        {unit.paragraphTitles ? (
          <p className="source-text-note">The small headings above some paragraphs are titles printed in the edition.</p>
        ) : null}
        {/* Each line exactly as the source has it: never trimmed, joined or reworded. */}
        <div className="source-text">
          {lines.map((line, at) => (
            <TextLine key={at} line={line} />
          ))}
        </div>
      </section>

      {unit.avoid?.length ? <LeftOut avoid={unit.avoid} /> : null}

      {unit.notes.length > 0 ? (
        <section id="changed-by" className="policy-section" aria-labelledby="changed-by-heading">
          <h2 id="changed-by-heading" className="section-title">
            {history ? 'Notes on this copy' : 'Changed by'}
          </h2>
          <div className="policy-body">
            {history ? null : <p>The edition prints these notes of the Acts that changed this {kind}.</p>}
            <ul>
              {unit.notes.map((note, at) => (
                <li key={at}>{noteText(note)}</li>
              ))}
            </ul>
          </div>
        </section>
      ) : null}

      <section id="about-this-copy" className="policy-section" aria-labelledby="about-this-copy-heading">
        <h2 id="about-this-copy-heading" className="section-title">
          About this copy
        </h2>
        <div className="policy-body">
          <AboutCopy source={source} unit={unit} />
        </div>
      </section>

      {prev || next ? (
        <nav aria-label="Previous and next" className="source-pager no-print">
          {prev ? <Neighbour source={source.id} unit={prev} rel="prev" /> : null}
          {next ? <Neighbour source={source.id} unit={next} rel="next" /> : null}
        </nav>
      ) : null}

      <footer className="policy-footer">
        <SourcesFooter source={source} />
      </footer>
    </article>
  )
}

/** A paragraph, set in by its label if it has one; a schedule's paragraph title, if any, sits above it, apart from the words. */
function TextLine({ line }: { line: ReturnType<typeof textLines>[number] }) {
  const paragraph = <p className={line.level === 2 ? 'is-sub-sub' : line.level === 1 ? 'is-sub' : undefined}>{line.text}</p>
  if (!line.title) return paragraph
  return (
    <>
      <h3 className="source-paragraph-title">{line.title}</h3>
      {paragraph}
    </>
  )
}

function Neighbour({ source, unit, rel }: { source: string; unit: UnitLink; rel: 'prev' | 'next' }) {
  return (
    <Link href={unitHref(source, unit.slug)} rel={rel} className={`source-pager-link is-${rel}`}>
      <span className="source-pager-label">{rel === 'prev' ? 'Previous' : 'Next'}</span>
      <span className="source-pager-title">{unitHeading(unit)}</span>
    </Link>
  )
}
