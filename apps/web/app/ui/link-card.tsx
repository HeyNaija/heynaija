import type { LinkKind, LinkPreview } from '@/lib/api'
import { DocumentIcon, MapPinIcon } from './icons'

/** The short name of a file's kind for its badge: "PDF" from "PDF · 1.9 MB", "DOC" from "Word document". */
function fileBadge(description: string | null): string {
  const kind = description?.split(' · ')[0] ?? ''
  return kind.length <= 4 ? kind : ({ 'Word document': 'DOC', Spreadsheet: 'XLS', Slides: 'PPT', Ebook: 'EPUB', 'Text file': 'TXT', 'ZIP file': 'ZIP' }[kind] ?? 'FILE')
}

/**
 * Where each kind of card puts its picture: on top (a video's frame, an event's
 * poster), on the right (an article's, a product's), small on the left (cover art,
 * a book's cover, a profile's avatar) or whole (a picture linked straight to).
 */
const LAYOUT: Record<LinkKind, 'top' | 'right' | 'left' | 'whole'> = {
  video: 'top',
  event: 'top',
  image: 'whole',
  article: 'right',
  product: 'right',
  place: 'right',
  document: 'right',
  music: 'left',
  podcast: 'left',
  book: 'left',
  profile: 'left',
}

/**
 * The page a post links to, as a card. The picture is our own copy, never the
 * linked site's, so showing it tells that site nothing about the reader. The host
 * shown is the one the link really goes to; the title and text are the page's
 * own words and are shown as plain text only.
 *
 * Each kind is drawn its own way (LAYOUT, and globals.css): its title, a line about
 * it (an artist, a venue, an author, a bio), and the one fact it puts forward in
 * the accent colour (a price, a date, an @handle, a running time).
 */
export function LinkCard({ preview, saver = false }: { preview: LinkPreview; saver?: boolean }) {
  // Saving data: the text stays, the picture is left out.
  const image = saver ? null : preview.image
  let host = ''
  try {
    host = new URL(preview.url).hostname.replace(/^www\./, '')
  } catch {
    return null
  }
  const kind = preview.kind ?? 'article'
  const layout = LAYOUT[kind] ?? 'right'
  // A tile stands in for the picture a place or a file does not have.
  const tile =
    kind === 'document' ? (
      <span className="link-card-tile" aria-hidden="true">
        <DocumentIcon size={28} />
        {/* "PDF · 1.9 MB" → "PDF" */}
        <span>{fileBadge(preview.description)}</span>
      </span>
    ) : kind === 'place' && !image ? (
      <span className="link-card-tile" aria-hidden="true">
        <MapPinIcon size={30} />
      </span>
    ) : null
  const highlight = preview.highlight ? <span className="link-card-highlight">{preview.highlight}</span> : null
  return (
    <a href={preview.url} target="_blank" rel="nofollow noopener noreferrer ugc" className={`link-card is-${kind} is-media-${layout}`}>
      {image ? (
        // eslint-disable-next-line @next/next/no-img-element -- already resized to the size we need
        <img
          src={`${image.src}/640.webp`}
          width={image.width}
          height={image.height}
          alt=""
          loading="lazy"
          decoding="async"
          className="link-card-image"
          // A frame on top: wider than 2:1 or taller than square is cropped, keeping the top.
          // A picture linked straight to keeps its own shape; the rest are sized in globals.css.
          style={{ aspectRatio: layout === 'top' ? Math.min(Math.max(image.width / image.height, 1), 2) : layout === 'whole' ? image.width / image.height : undefined }}
        />
      ) : (
        tile
      )}
      {layout === 'top' || layout === 'whole' ? (
        <span className="link-card-body">
          <span className="link-card-host">{host}</span>
          {kind === 'event' ? highlight : null}
          <span className="link-card-title">{preview.title}</span>
          {preview.description ? <span className="link-card-text">{preview.description}</span> : null}
          {kind === 'event' ? null : highlight}
          <span className="sr-only"> (opens in a new tab)</span>
        </span>
      ) : (
        <span className="link-card-body">
          <span className="link-card-title">{preview.title}</span>
          {kind === 'profile' || kind === 'product' ? highlight : null}
          {preview.description ? <span className="link-card-text">{preview.description}</span> : null}
          {kind === 'profile' || kind === 'product' ? null : highlight}
          <span className="link-card-host">{host}</span>
          <span className="sr-only"> (opens in a new tab)</span>
        </span>
      )}
    </a>
  )
}
