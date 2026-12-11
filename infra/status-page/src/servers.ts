// The servers that report, and what the Worker knows of each. Each one's agent signs its
// reports with its own key (infra/deploy/status/sign.mjs), which the Worker has as the
// secret STATUS_KEY_<NAME> (docs/deployment/status-page.md).

export type Branch = 'main' | 'staging'
export type Workflow = 'staging' | 'production'

export interface Server {
  /** As the agent sends it: COMPOSE_PROJECT_NAME without `heynaija-`. */
  name: string
  role: 'app' | 'video-worker'
  /** The branch whose head it should run, and the workflow that deploys it. */
  branch: Branch
  workflow: Workflow
  /** Its site, asked from outside once a minute. The video worker's server has none. */
  site: string | null
  /**
   * The LiveKit server its Gists use (docs/deployment/livekit.md): a server of its own,
   * not behind Cloudflare and with no status container, so the Worker only asks it from
   * outside, once a minute. LiveKit answers "OK" at `/`. null when it has none: the
   * page then shows LiveKit as off for that application.
   */
  livekit: string | null
}

export const SERVERS: readonly Server[] = [
  { name: 'production', role: 'app', branch: 'main', workflow: 'production', site: 'https://heynaija.ng', livekit: 'https://rtc.heynaija.ng' },
  { name: 'video-worker', role: 'video-worker', branch: 'main', workflow: 'production', site: null, livekit: null },
  // Staging's LiveKit server (rtc-staging.heynaija.ng) was taken down to save cost, as
  // the owner said on 9 December 2026. Give it its address again if it comes back.
  { name: 'staging', role: 'app', branch: 'staging', workflow: 'staging', site: 'https://staging.heynaija.ng', livekit: null },
]

export const WORKFLOW_FILES: Record<Workflow, string> = {
  staging: 'deploy-staging.yml',
  production: 'deploy-production.yml',
}

/** The secret that holds a server's key: STATUS_KEY_STAGING, STATUS_KEY_VIDEO_WORKER, ... */
export function keyName(server: string): string {
  return `STATUS_KEY_${server.toUpperCase().replace(/-/g, '_')}`
}

/** Each server's key, for the servers whose secret is set. */
export function serverKeys(env: Env): Record<string, string> {
  const keys: Record<string, string> = {}
  const secrets = env as unknown as Record<string, unknown>
  for (const { name } of SERVERS) {
    const key = secrets[keyName(name)]
    if (typeof key === 'string' && key) keys[name] = key
  }
  return keys
}
