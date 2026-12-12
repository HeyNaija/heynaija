/**
 * A Trivia round's waiting room on the page (docs/adr/0028): who is waiting to play
 * before the first question. The API keeps it; the page shows it and keeps it current
 * through the round's long-poll. The app does the same (Trivia.kt in heynaija-mobile).
 */

export type Lobby = { stamp: number; waiting: number; people: { handle: string; displayName: string | null; avatar: string | null; you: boolean }[] }

/** What the waits and the page go by: a round as the API sends it. */
export type LobbyRound = {
  id: string
  version: number
  current: { id: string; prompt: string | null } | null
  lobby?: Lobby | null
}

/** "12 waiting", or none yet. */
export const lobbyTitle = (lobby: Lobby) => (lobby.waiting > 0 ? `${lobby.waiting.toLocaleString('en-NG')} waiting` : 'Nobody waiting yet')

/** How many are waiting beyond the faces shown: "+N more". */
export const lobbyMore = (lobby: Lobby) => Math.max(0, lobby.waiting - lobby.people.length)

/** Only the viewer is waiting so far. */
export const justYou = (lobby: Lobby) => lobby.waiting === 1 && lobby.people[0]?.you === true

/**
 * The round to show after a reply. A new version or a question's text replaces it. A newer
 * waiting room alone changes only that, so an answer just sent stays on the page. `have`
 * itself when nothing the page shows has changed.
 */
export function nextRound<R extends LobbyRound>(have: R, next: R): R {
  if (next.version !== have.version || next.current?.prompt !== have.current?.prompt) return next
  // The whole waiting room, not only its stamp: a copy the API read again without a new stamp (after an update was lost) counts too.
  if (JSON.stringify(next.lobby ?? null) !== JSON.stringify(have.lobby ?? null)) return { ...have, lobby: next.lobby ?? null }
  return have
}

/** The long-poll's question: after this version, with this open question and this waiting room on the page. */
export function roundAsk(have: LobbyRound): string {
  // `has`: the open question on screen, so one that opened while the request was on its way comes back at once.
  const showing = have.current?.prompt ? have.current.id : ''
  const lobby = have.lobby ? `&lobby=${have.lobby.stamp}` : ''
  return `/api/v1/games/trivia/rounds/${have.id}?after=${have.version}&has=${encodeURIComponent(showing)}${lobby}`
}

/**
 * Tells the API the member left the round's page, so the others see them go now rather than
 * in 40 seconds. Sent as a beacon, which the browser delivers even as the page closes.
 */
export function leaveLobby(roundId: string): void {
  const url = `/api/v1/games/trivia/rounds/${roundId}/leave`
  if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function' && navigator.sendBeacon(url)) return
  void fetch(url, { method: 'POST', keepalive: true }).catch(() => undefined)
}
