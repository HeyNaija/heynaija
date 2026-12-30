import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Suspense } from 'react'
import { PolicyPage, type PolicySection } from '@/app/ui/policy-page'
import { PostsSkeleton } from '@/app/ui/post-item'
import { getSource } from '@/lib/api'
import { sitePicturePreview } from '@/lib/previews-server'
import { anchorFor, calendarDay, contentsTree, sourceHref, unitHref, unitLine, type ContentsItem, type UnitLink } from '@/lib/sources'
import { AboutCopy, SourceNotice, SourcesFooter } from '../_parts'

type Props = PageProps<'/sources/[source]'>

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const source = await getSource((await params).source)
  if (!source) return { robots: { index: false } }
  const title = `${source.title}: contents`
  const description = `The contents of HeyNaija’s copy of ${source.kind === 'history' ? '' : 'the '}${source.title}. Each entry opens the exact words of that section or part.`
  return { title, description, ...(await sitePicturePreview('sources', { title, description, url: sourceHref(source.id) })) }
}

/**
 * A source's contents: every unit under its chapter, part and heading, each a link
 * to its words. One card for each chapter or schedule, so "On this page" is the
 * table of chapters. Not found for an unknown source, or while the flag is off.
 */
export default function SourceContentsPage(props: Props) {
  return (
    <Suspense fallback={<PostsSkeleton />}>
      <Contents {...props} />
    </Suspense>
  )
}

async function Contents({ params }: Props) {
  const source = await getSource((await params).source)
  if (!source) notFound()

  const parts: PolicySection[] = contentsTree(source.contents).map((item) =>
    'group' in item
      ? { id: item.group.id, title: item.group.title, body: <ContentsList items={item.group.items} source={source.id} depth={1} /> }
      : {
          // A unit outside any chapter, such as the Preamble, has a card of its own.
          id: anchorFor([item.unit.slug]),
          title: unitLine(item.unit),
          body: (
            <p>
              <Link href={unitHref(source.id, item.unit.slug)}>Read {item.unit.cite}</Link>
            </p>
          ),
        },
  )

  return (
    <PolicyPage
      eyebrow="Keke’s sources"
      title={source.title}
      summary="The contents of HeyNaija’s copy, in the order of the document. Each entry opens the exact words of that section or part."
      updated={calendarDay(source.retrieved)}
      updatedLabel="Copied from the edition on"
      draft={false}
      numbered={false}
      notice={<SourceNotice source={source} many />}
      footer={<SourcesFooter />}
      sections={[{ id: 'about-this-copy', title: 'About this copy', body: <AboutCopy source={source} /> }, ...parts]}
    />
  )
}

const HEADINGS = ['h3', 'h4', 'h5'] as const

/**
 * The units and groups inside a chapter, in order. Units next to each other share
 * one list; a group is its heading over its own list, set in by a line so a unit
 * after it is plainly back at the level above.
 */
function ContentsList({ items, source, depth }: { items: ContentsItem[]; source: string; depth: number }) {
  const runs: (UnitLink[] | Extract<ContentsItem, { group: unknown }>)[] = []
  for (const item of items) {
    const last = runs.at(-1)
    if ('unit' in item && Array.isArray(last)) last.push(item.unit)
    else runs.push('unit' in item ? [item.unit] : item)
  }
  const Heading = HEADINGS[Math.min(depth, HEADINGS.length) - 1]

  return runs.map((run) =>
    Array.isArray(run) ? (
      <ul key={run[0].slug} className="source-list">
        {run.map((unit) => (
          <li key={unit.slug}>
            <Link href={unitHref(source, unit.slug)}>{unitLine(unit)}</Link>
          </li>
        ))}
      </ul>
    ) : (
      <section key={run.group.id} id={run.group.id} className="source-group" aria-labelledby={`${run.group.id}-heading`}>
        <Heading id={`${run.group.id}-heading`} className="source-group-title">
          {run.group.title}
        </Heading>
        <div className="source-group-body">
          <ContentsList items={run.group.items} source={source} depth={depth + 1} />
        </div>
      </section>
    ),
  )
}
