import { MODERATOR_LABELS } from '@heynaija/db'

export type ModeratorLabelKind = (typeof MODERATOR_LABELS)[number]

/**
 * A moderator's label on a post as readers see it (docs/adr/0049). The website and
 * the apps draw these words as the API sends them, in one box under the post, so
 * the wording can change, or a label be added, without a new app build.
 */
export type ModeratorLabel = {
  kind: ModeratorLabelKind
  /** The first line, in bold. Where a card has room for one line only, this is all it shows. */
  title: string
  /** One or two plain sentences under the title. */
  text: string
  /** Where to check, the words for the link, and the site, shown after the words as for links in posts. */
  link: { text: string; url: string; site: string }
}

const WORDS: Record<ModeratorLabelKind, Omit<ModeratorLabel, 'kind'>> = {
  // Election figures nobody has checked, kept up rather than removed (the Ushahidi
  // practice of marking credible but unchecked reports as unverified). IReV is
  // INEC's Result Viewing Portal, the page the election guide (/election) links.
  unverified_result: {
    title: 'Unverified result: check INEC’s IReV',
    text: 'HeyNaija’s moderators have not checked these figures. Only INEC declares results.',
    link: { text: 'Look up the result forms on IReV', url: 'https://inecelectionresults.ng/', site: 'inecelectionresults.ng' },
  },
}

/** Whether `value` is a label kind this API knows. */
export const isModeratorLabel = (value: unknown): value is ModeratorLabelKind =>
  (MODERATOR_LABELS as readonly unknown[]).includes(value)

/** The label a post's `moderator_label` stands for, with its words; null for none. */
export function moderatorLabel(kind: string | null | undefined): ModeratorLabel | null {
  if (!isModeratorLabel(kind)) return null
  return { kind, ...WORDS[kind], link: { ...WORDS[kind].link } }
}
