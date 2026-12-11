import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { assertKratosSettings, type Docker, kratosSettingsProblem, RECREATE_KRATOS } from './kratos-settings.ts'

const COMMAND = ['serve', '-c', '/etc/config/kratos/kratos.yml', '-c', '/etc/config/kratos-hooks.yml', '--dev', '--watch-courier']
// Shaped like the dev compose file's: before docs/adr/0035 it had no courier section.
const HOOKS_BEFORE_0035 = `selfservice:
  flows:
    registration:
      after:
        code:
          hooks:
            - hook: web_hook
              config:
                url: http://host.docker.internal:4000/internal/kratos/registration
`
const HOOKS = `${HOOKS_BEFORE_0035}# Every email Kratos writes goes to the API on :4000 (docs/adr/0035).
courier:
  delivery_strategy: http
  http:
    request_config:
      url: http://host.docker.internal:4000/internal/kratos/courier
clients:
  web_hook:
    header_allowlist: [Accept, X-Real-Ip]
`
const KRATOS_URL = 'http://127.0.0.1:4533'

/** A config folder like infra/kratos, with one file that can be changed. */
function configFolder(courier = 'function(ctx) { visitor: null }') {
  const dir = mkdtempSync(join(tmpdir(), 'kratos-settings-'))
  writeFileSync(join(dir, 'kratos.yml'), 'courier:\n  smtp: {}\n')
  writeFileSync(join(dir, 'courier.jsonnet'), courier)
  mkdirSync(join(dir, 'courier-templates', 'login_code', 'valid'), { recursive: true })
  writeFileSync(join(dir, 'courier-templates', 'login_code', 'valid', 'email.subject.gotmpl'), 'Your HeyNaija sign-in code')
  return dir
}

/** Docker as it answers for the dev stack: this checkout's compose file, and a running Kratos made as `kratos` says. */
function fakeDocker(checkout: string, kratos: { hooks?: string; command?: string[]; mount?: string; running?: boolean } = {}): Docker & { calls: string[][] } {
  const calls: string[][] = []
  const run = (args: string[]) => {
    calls.push(args)
    const line = args.join(' ')
    if (line.endsWith('config --format json')) {
      return JSON.stringify({
        services: {
          kratos: {
            command: COMMAND,
            ports: [{ target: 4433, published: '4533' }, { target: 4434, published: '4534' }],
            volumes: [{ type: 'bind', source: checkout, target: '/etc/config/kratos' }],
            configs: [{ source: 'kratos-hooks', target: '/etc/config/kratos-hooks.yml' }],
          },
        },
        configs: { 'kratos-hooks': { content: HOOKS } },
      })
    }
    if (line.endsWith('ps -q kratos')) return kratos.running === false ? '\n' : 'c0ffee\n'
    if (line === 'inspect c0ffee') {
      return JSON.stringify([{ Config: { Cmd: kratos.command ?? COMMAND }, Mounts: [{ Type: 'bind', Source: kratos.mount ?? checkout, Destination: '/etc/config/kratos' }] }])
    }
    if (line === 'exec c0ffee cat /etc/config/kratos-hooks.yml') return kratos.hooks ?? HOOKS
    throw new Error(`unexpected docker ${line}`)
  }
  return Object.assign(run, { calls })
}

test('a Kratos made from this checkout passes, and is asked about only through Docker Compose and the container', (t) => {
  const checkout = configFolder()
  t.after(() => rmSync(checkout, { recursive: true }))
  const docker = fakeDocker(checkout)
  assert.equal(kratosSettingsProblem(docker, KRATOS_URL), null)
  assert.ok(docker.calls.every((args) => args[0] === 'compose' || args[1] === 'c0ffee'), JSON.stringify(docker.calls))
})

test('a Kratos made before sign-in emails went through the API is caught, naming the missing sections', (t) => {
  const checkout = configFolder()
  t.after(() => rmSync(checkout, { recursive: true }))
  const problem = kratosSettingsProblem(fakeDocker(checkout, { hooks: HOOKS_BEFORE_0035 }), KRATOS_URL)
  assert.equal(problem, "Kratos's /etc/config/kratos-hooks.yml was written from another compose file (these parts differ: courier, clients)")
})

test('comments in the settings file do not count', (t) => {
  const checkout = configFolder()
  t.after(() => rmSync(checkout, { recursive: true }))
  const reworded = HOOKS.replace('# Every email Kratos writes goes to the API on :4000 (docs/adr/0035).', '# Sign-in emails go through the API.\n')
  assert.equal(kratosSettingsProblem(fakeDocker(checkout, { hooks: reworded }), KRATOS_URL), null)
})

test('the settings file holds secrets, so the message never quotes it', (t) => {
  const checkout = configFolder()
  t.after(() => rmSync(checkout, { recursive: true }))
  const secret = HOOKS.replace('X-Real-Ip]', 'X-Real-Ip]\n          value: not-this-secret')
  const problem = kratosSettingsProblem(fakeDocker(checkout, { hooks: secret }), KRATOS_URL)
  assert.match(problem ?? '', /\(these parts differ: clients\)$/)
  assert.doesNotMatch(problem ?? '', /not-this-secret/)
})

test('a Kratos left with the Google tests\' issuer is caught by its command', (t) => {
  const checkout = configFolder()
  t.after(() => rmSync(checkout, { recursive: true }))
  const command = [...COMMAND.slice(0, 5), '-c', '/etc/config/google-test-provider.yml', ...COMMAND.slice(5)]
  assert.match(kratosSettingsProblem(fakeDocker(checkout, { command }), KRATOS_URL) ?? '', /google-test-provider\.yml/)
})

test('a Kratos reading another checkout\'s infra/kratos passes when the files match, and is caught when one differs or the folder is gone', (t) => {
  const checkout = configFolder()
  const same = configFolder()
  const older = configFolder('function(ctx) {}')
  t.after(() => [checkout, same, older].forEach((dir) => rmSync(dir, { recursive: true, force: true })))
  assert.equal(kratosSettingsProblem(fakeDocker(checkout, { mount: same }), KRATOS_URL), null)
  writeFileSync(join(same, '.DS_Store'), 'Finder')
  assert.equal(kratosSettingsProblem(fakeDocker(checkout, { mount: same }), KRATOS_URL), null, 'hidden files are not settings')
  assert.equal(
    kratosSettingsProblem(fakeDocker(checkout, { mount: older }), KRATOS_URL),
    `Kratos reads /etc/config/kratos from ${older}, whose files differ from this checkout's (courier.jsonnet)`,
  )
  writeFileSync(join(same, 'extra.jsonnet'), '{}')
  assert.match(kratosSettingsProblem(fakeDocker(checkout, { mount: same }), KRATOS_URL) ?? '', /differ from this checkout's \(extra\.jsonnet\)/)
  rmSync(same, { recursive: true })
  assert.equal(kratosSettingsProblem(fakeDocker(checkout, { mount: same }), KRATOS_URL), `Kratos reads /etc/config/kratos from ${same}, which is gone`)
})

test('no Kratos running from the compose file is caught; tests pointed at another Kratos are not checked', (t) => {
  const checkout = configFolder()
  t.after(() => rmSync(checkout, { recursive: true }))
  assert.equal(kratosSettingsProblem(fakeDocker(checkout, { running: false }), KRATOS_URL), 'Kratos is not running from infra/compose/docker-compose.dev.yml')
  assert.equal(kratosSettingsProblem(fakeDocker(checkout, { hooks: HOOKS_BEFORE_0035 }), 'http://127.0.0.1:4633'), null)
})

test('the error says what is wrong and how to make Kratos again from this checkout', (t) => {
  const checkout = configFolder()
  t.after(() => rmSync(checkout, { recursive: true }))
  assert.throws(
    () => assertKratosSettings(fakeDocker(checkout, { hooks: HOOKS_BEFORE_0035 })),
    (error: Error) => error.message.startsWith("Kratos's /etc/config/kratos-hooks.yml was written from another compose file") &&
      error.message.includes(RECREATE_KRATOS),
  )
  assert.equal(RECREATE_KRATOS, 'docker compose --env-file .env -f infra/compose/docker-compose.dev.yml up -d --no-deps --force-recreate kratos')
})
