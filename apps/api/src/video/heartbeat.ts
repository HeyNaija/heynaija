import { writeFile } from 'node:fs/promises'

/**
 * The video worker's sign of life, for Docker's health check (infra/deploy/compose.yml,
 * docs/adr/0038). The worker serves nothing a check could ask, so it writes `file`
 * now and every `everyMs` while `check` passes (it reaches Redis and Postgres), and
 * the health check looks at how old the file is. A check that does not answer within
 * `timeoutMs` counts as failed, and the file is left to grow old.
 *
 * Returns a function that stops it.
 */
export function startHeartbeat(
  file: string,
  check: () => Promise<unknown>,
  { everyMs = 30_000, timeoutMs = 10_000, log = console.error }: { everyMs?: number; timeoutMs?: number; log?: (line: string) => void } = {},
): () => void {
  let failing = false
  let running = false

  const beat = async () => {
    // A check still waiting on a stuck connection is not stacked up on.
    if (running) return
    running = true
    let timer: NodeJS.Timeout | undefined
    try {
      await Promise.race([
        check(),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error(`no answer within ${timeoutMs / 1000} s`)), timeoutMs)
        }),
      ])
      await writeFile(file, `${new Date().toISOString()}\n`)
      if (failing) log('video worker heartbeat: Redis and Postgres answer again')
      failing = false
    } catch (error) {
      // Said once when it starts failing, not every 30 seconds.
      if (!failing) log(`video worker heartbeat: ${(error as Error).message}; Docker will mark the worker unhealthy`)
      failing = true
    } finally {
      clearTimeout(timer)
      running = false
    }
  }

  void beat()
  const interval = setInterval(() => void beat(), everyMs)
  interval.unref()
  return () => clearInterval(interval)
}
