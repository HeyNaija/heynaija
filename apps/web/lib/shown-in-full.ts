// The long posts a reader opened in place with Show more (apps/web/DESIGN.md, "Long
// posts"). A post stays whole for the rest of the visit: scrolled away and back, drawn
// again after a refresh or with older posts, or brought back by Back, so the page is as
// tall as when it was left and lands in the same place. Kept in memory, in this tab
// only: a reload starts afresh. Never written on the server, where it would be shared
// by every visitor.

/** Plenty for one visit; past it, the post opened longest ago is shortened again. */
export const SHOWN_IN_FULL_MAX = 500

export type ShownInFull = {
  has: (id: string) => boolean
  show: (id: string) => void
  subscribe: (listener: () => void) => () => void
}

export function shownInFullList(max = SHOWN_IN_FULL_MAX): ShownInFull {
  const ids = new Set<string>()
  const listeners = new Set<() => void>()
  return {
    has: (id) => ids.has(id),
    show(id) {
      if (ids.has(id)) return
      ids.add(id)
      // A Set keeps the order things went in, so the first is the oldest.
      if (ids.size > max) ids.delete(ids.values().next().value as string)
      for (const listener of listeners) listener()
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}

/** This tab's list. */
export const shownInFull = shownInFullList()
