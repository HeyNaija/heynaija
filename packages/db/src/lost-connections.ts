import type pg from 'pg'

// When Postgres stops (a restart, a new image, a crash), it ends every connection, and
// pg reports each as an 'error' event: on the pool for an idle connection, on the
// client itself for one in use (a transaction, the job lock). Node.js stops a process
// whose 'error' event nobody listens to, so without these listeners a restart of
// Postgres also stopped every API process and the video worker, with whatever they
// were doing (production, 28 December 2026). The pool drops a lost connection and opens
// a new one for the next query, and the query that was running fails on its own.

/** After saying that a connection was lost, how long the next ones go unsaid: a stop of Postgres ends them all at once. */
export const QUIET_MS = 10_000

/** Keeps the process running when Postgres ends the pool's connections, and says so. */
export function surviveLostConnections(pool: pg.Pool, log: (message: string) => void = (message) => console.error(message)): void {
  let quietUntil = 0
  pool.on('connect', (client) => {
    client.on('error', (err) => {
      const now = Date.now()
      if (now < quietUntil) return
      quietUntil = now + QUIET_MS
      log(`packages/db: lost a connection to Postgres (${err.message}); the next query opens a new one`)
    })
  })
  // An idle client's error, which its own listener above has said already.
  pool.on('error', () => undefined)
}
