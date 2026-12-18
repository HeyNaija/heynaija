// Featured communities: up to five a site moderator puts first in every list of
// communities, so first when a new member chooses some, and first beside the feed.

/** How many may be featured at once: the API's FEATURED_COMMUNITIES_MAX. */
export const FEATURED_MAX = 5

/** What each place is called on the moderation page. */
export const FEATURED_PLACES = ['First', 'Second', 'Third', 'Fourth', 'Fifth'] as const

/** The addresses a form chose, in order: empty places left out, and a community chosen twice kept at its first place. */
export function featuredFromForm(formData: FormData): string[] {
  const chosen = formData.getAll('featured').map((value) => String(value).trim()).filter(Boolean)
  return [...new Set(chosen)].slice(0, FEATURED_MAX)
}

/**
 * The list beside the feed: the featured communities in their order, then the
 * ones with the most members, `count` in all.
 */
export function railCommunities<T extends { featured?: boolean; memberCount: number }>(all: T[], count = 5): T[] {
  const featured = all.filter((c) => c.featured)
  const rest = all.filter((c) => !c.featured).sort((a, b) => b.memberCount - a.memberCount)
  return [...featured, ...rest].slice(0, count)
}
