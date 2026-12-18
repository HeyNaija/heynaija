// Which of a story's updates its page shows before the fold (docs/adr/0024).
// A story is read from the start: its page shows updates 1 to 3 and folds the
// rest after them, unless one more would be all that is folded.

/** How many updates show before the rest fold: the API's STORY_UPDATES_SHOWN. */
export const STORY_UPDATES_SHOWN = 3

/** Whether update `number` (from 1) of a story with `updates` updates waits behind the fold. */
export const updateFolded = (number: number, updates: number) =>
  updates > STORY_UPDATES_SHOWN + 1 && number > STORY_UPDATES_SHOWN

/** A link to one update on its story's page, unfolding the rest first when it is among them. */
export const storyUpdateHref = (storyId: string, update: { id: string; number: number; updates: number }) =>
  `/p/${storyId}${updateFolded(update.number, update.updates) ? '?updates=all' : ''}#post-${update.id}`

/** The fold's words: "Update 5", or "Updates 4 to 9". */
export const foldLabel = (from: number, to: number) => (from >= to ? `Update ${from}` : `Updates ${from} to ${to}`)
