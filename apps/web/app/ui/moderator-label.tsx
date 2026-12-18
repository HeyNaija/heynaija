import type { ModeratorLabel } from '@/lib/api'
import { ShieldIcon } from './icons'

/**
 * A moderator's label on a post (ADR 0049), under its pictures, quote or link card
 * and above its buttons: the title, a sentence, and a link to where to check. The
 * words are the API's, so they read the same on the website and in the apps. It
 * sits above the card-wide link, so its own link can be tapped. Not red: a label
 * is not a removal, and it hides nothing.
 */
export function ModeratorLabelNote({ label }: { label: ModeratorLabel }) {
  return (
    <div className="moderator-label" role="note">
      <p className="moderator-label-title">
        <ShieldIcon size={16} />
        <span>{label.title}</span>
      </p>
      <p className="moderator-label-text">{label.text}</p>
      <a href={label.link.url} target="_blank" rel="noopener noreferrer" className="moderator-label-link post-link">
        {label.link.text}
        <span className="post-link-site"> ({label.link.site})</span>
      </a>
    </div>
  )
}

/**
 * The label's title alone, where the whole card is already a link (a quoted post)
 * or where a moderator only needs to see it is there (the moderation queue).
 */
export function ModeratorLabelLine({ label }: { label: ModeratorLabel }) {
  return (
    <span className="moderator-label-line">
      <ShieldIcon size={14} />
      <span>{label.title}</span>
    </span>
  )
}
