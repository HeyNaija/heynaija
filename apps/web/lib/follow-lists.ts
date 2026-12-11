// The lists of people on a profile (docs/adr/0046): their addresses, tabs and
// titles, kept free of Next so tests/follow-lists.test.mjs can check them.

/** Each list as the API names it, in the order of the tabs. */
export const LISTS = ['known', 'followers', 'following'] as const
export type ListKind = (typeof LISTS)[number]

/** The last part of each list page's address: /u/<handle>/<this>. */
export const LIST_PATHS: Record<ListKind, string> = {
  known: 'followers-you-know',
  followers: 'followers',
  following: 'following',
}

/** The tab names, as X's. */
export const LIST_TABS: Record<ListKind, string> = {
  known: 'Followers you know',
  followers: 'Followers',
  following: 'Following',
}

/** A list's page, at `cursor` when given (the next page without JavaScript). */
export const listHref = (handle: string, list: ListKind, cursor?: string) =>
  `/u/${encodeURIComponent(handle)}/${LIST_PATHS[list]}${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`

/** The tabs a viewer gets: Followers you know only on someone else's profile, where it means something. */
export const tabsFor = (isSelf: boolean): ListKind[] => (isSelf ? ['followers', 'following'] : [...LISTS])

type Owner = { handle: string; displayName: string | null }

const named = (p: Owner) => (p.displayName?.trim() ? `${p.displayName.trim()} (@${p.handle})` : `@${p.handle}`)

/** The page's title, as X's: "People following Ada Obi (@ada)". */
export function listTitle(list: ListKind, owner: Owner) {
  switch (list) {
    case 'followers':
      return `People following ${named(owner)}`
    case 'following':
      return `People followed by ${named(owner)}`
    case 'known':
      return `Followers of ${named(owner)} you know`
  }
}

/** What an empty list says: about yourself, or about them. */
export function emptyList(list: ListKind, owner: Owner & { isSelf: boolean }) {
  const who = `@${owner.handle}`
  switch (list) {
    case 'followers':
      return owner.isSelf
        ? { title: 'You have no followers yet', detail: 'When someone follows you, they show here.' }
        : { title: `${who} has no followers yet`, detail: 'When someone follows them, they show here.' }
    case 'following':
      return owner.isSelf
        ? { title: 'You are not following anyone yet', detail: 'When you follow someone, they show here.' }
        : { title: `${who} is not following anyone yet`, detail: 'When they follow someone, that person shows here.' }
    case 'known':
      return { title: `Nobody you follow follows ${who}`, detail: 'Their other followers are under Followers.' }
  }
}
