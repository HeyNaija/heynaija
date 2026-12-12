// The Kratos the tests sign in with must run with this checkout's settings.
// A Kratos container keeps the settings Compose gave it when it was made, and
// the dev stack is shared by every checkout and worktree. So a Kratos made from
// an older or another copy of infra/compose/docker-compose.dev.yml can quietly
// test something else. One made before docs/adr/0035 sends sign-in emails
// itself, past the API's limits by email address; on 2026-12-11 that let a
// fifth code through in auth.spec.ts.
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { env, root } from './env.ts'

/** Docker Compose for the dev stack, run from this checkout's root (as `pnpm infra:up` runs it). */
export const COMPOSE = ['compose', '--env-file', '.env', '-f', 'infra/compose/docker-compose.dev.yml']

/** Runs `docker` with these arguments from this checkout's root, and returns what it printed. */
export type Docker = (args: string[]) => string

const docker: Docker = (args) =>
  execFileSync('docker', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000 })

/** Makes Kratos again from this checkout. Its data is in Postgres, so nothing is lost. */
export const RECREATE_KRATOS = `docker ${[...COMPOSE, 'up', '-d', '--no-deps', '--force-recreate', 'kratos'].join(' ')}`

type Service = {
  command?: string[]
  ports?: { target: number; published?: string }[]
  volumes?: { type: string; source?: string; target: string }[]
  configs?: { source: string; target?: string }[]
}
type ComposeConfig = { services: { kratos: Service }; configs?: Record<string, { content?: string }> }
type Container = { Config: { Cmd: string[] | null }; Mounts: { Type: string; Source: string; Destination: string }[] }

/**
 * Why the running Kratos does not have this checkout's settings, or null when
 * it does. It compares what Compose fixed when the container was made (the
 * command and the settings files Compose writes into it) and the folders it
 * reads its other settings from. `kratosUrl` is the Kratos the tests use: if
 * it is not the dev stack's, there is nothing to compare.
 */
export function kratosSettingsProblem(run: Docker = docker, kratosUrl = env.kratosPublicUrl): string | null {
  const compose = JSON.parse(run([...COMPOSE, 'config', '--format', 'json'])) as ComposeConfig
  const want = compose.services.kratos
  const port = new URL(kratosUrl).port
  if (!want.ports?.some((p) => p.published === port)) return null

  const id = run([...COMPOSE, 'ps', '-q', 'kratos']).trim()
  if (!id) return 'Kratos is not running from infra/compose/docker-compose.dev.yml'
  const [container] = JSON.parse(run(['inspect', id])) as Container[]
  if (!container) return 'Kratos is not running from infra/compose/docker-compose.dev.yml'

  const command = (container.Config.Cmd ?? []).join(' ')
  if (command !== (want.command ?? []).join(' ')) {
    return `Kratos runs \`${command}\`, not \`${(want.command ?? []).join(' ')}\` (a Google sign-in run stopped half way, for example, leaves its test issuer in)`
  }

  for (const config of want.configs ?? []) {
    const content = compose.configs?.[config.source]?.content
    if (content === undefined) continue
    const target = config.target ?? `/${config.source}`
    let have: string
    try {
      have = run(['exec', id, 'cat', target])
    } catch {
      return `Kratos has no ${target}`
    }
    // The file holds secrets, so only the names of the parts that differ are told.
    const differ = differentSections(have, content)
    if (differ.length) return `Kratos's ${target} was written from another compose file (these parts differ: ${differ.join(', ')})`
  }

  for (const volume of want.volumes ?? []) {
    if (volume.type !== 'bind' || !volume.source) continue
    const mount = container.Mounts.find((m) => m.Destination === volume.target)
    if (!mount) return `Kratos has nothing at ${volume.target}`
    if (mount.Source === volume.source) continue
    if (!existsSync(mount.Source)) return `Kratos reads ${volume.target} from ${mount.Source}, which is gone`
    const differ = differentFiles(mount.Source, volume.source)
    if (differ.length) return `Kratos reads ${volume.target} from ${mount.Source}, whose files differ from this checkout's (${differ.slice(0, 3).join(', ')}${differ.length > 3 ? ', …' : ''})`
  }
  return null
}

/** Throws, saying what to run, unless the running Kratos has this checkout's settings. */
export function assertKratosSettings(run: Docker = docker) {
  const problem = kratosSettingsProblem(run)
  if (!problem) return
  throw new Error(`${problem}.
The tests would run against another Kratos than this code expects. Make Kratos again from this checkout (its data is in Postgres, so nothing is lost), then run the tests again:

  cd ${JSON.stringify(root)}
  ${RECREATE_KRATOS}
`)
}

/** The names of the top-level YAML sections that differ between two files, comments aside. */
function differentSections(a: string, b: string): string[] {
  const sections = (yaml: string) => {
    const found = new Map<string, string>()
    let name = '(start)'
    for (const line of yaml.split('\n')) {
      if (/^\s*(#|$)/.test(line)) continue
      name = /^([A-Za-z_][\w-]*):/.exec(line)?.[1] ?? name
      found.set(name, `${found.get(name) ?? ''}${line}\n`)
    }
    return found
  }
  const [x, y] = [sections(a), sections(b)]
  return [...new Set([...x.keys(), ...y.keys()])].filter((name) => x.get(name) !== y.get(name))
}

/**
 * The files, by path inside the folder, that one folder has and the other lacks
 * or holds differently. Hidden files (Finder's .DS_Store) are not settings.
 */
function differentFiles(a: string, b: string): string[] {
  const list = (dir: string, under = ''): string[] =>
    readdirSync(join(dir, under), { withFileTypes: true })
      .filter((entry) => !entry.name.startsWith('.'))
      .flatMap((entry) =>
        entry.isDirectory() ? list(dir, join(under, entry.name)) : entry.isFile() ? [join(under, entry.name)] : [],
      )
  const paths = [...new Set([...list(a), ...list(b)])].sort()
  return paths.filter((path) => {
    const [x, y] = [join(a, path), join(b, path)]
    return !existsSync(x) || !existsSync(y) || !readFileSync(x).equals(readFileSync(y))
  })
}
