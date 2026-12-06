import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

/*
 * Every shell script in the repository can be stopped.
 *
 * Found on staging on 6 December 2026: `health-check.sh --show`, typed in a terminal,
 * never finished, and Ctrl-C did nothing. `timeout` runs its command in a process group
 * of its own. A command there that reads the terminal (docker compose exec does, to pass
 * on what is typed) is stopped by the system. It stays stopped when timeout's TERM comes,
 * and Ctrl-C reaches only the script, which waits for it.
 *
 * So each `timeout` in a script must:
 * 1. have -k (--kill-after), so a command that does not stop on TERM is killed;
 * 2. give its command no terminal to read: the script ran `exec < /dev/null` before it,
 *    or the command has input of its own (`< file`, `<<`, `<<<`, a pipe into it), or it
 *    runs with --foreground (it stays where Ctrl-C reaches it).
 */

/** The lines of a script as commands: a line ending in `\` is joined to the next. */
function commands(text) {
  const lines = text.split('\n')
  const out = []
  for (let i = 0; i < lines.length; i++) {
    const line = i + 1
    let joined = lines[i]
    while (/\\$/.test(joined) && i + 1 < lines.length) joined = `${joined.slice(0, -1)} ${lines[++i]}`
    out.push({ line, code: withoutComment(joined) })
  }
  return out
}

/** A command without its comment, and with single-quoted text blanked (nothing runs in it). */
function withoutComment(code) {
  let out = ''
  let quote = ''
  for (let i = 0; i < code.length; i++) {
    const c = code[i]
    if (quote === "'") {
      if (c === "'") quote = ''
      out += c === "'" ? c : ' '
      continue
    }
    if (quote === '"') {
      if (c === '\\') {
        out += c + (code[i + 1] ?? '')
        i++
        continue
      }
      if (c === '"') quote = ''
      out += c
      continue
    }
    if (c === "'" || c === '"') quote = c
    else if (c === '#' && (i === 0 || /\s/.test(code[i - 1]))) break
    out += c
  }
  return out
}

/** Where a command starts: what may come right before a command's name. */
const COMMAND_START = String.raw`(?:^|[;&|({!\x60]|\$\(|\b(?:then|do|else|if|elif|while|until|exec|command|nice|time))\s*(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*`
const TIMEOUT = new RegExp(`(${COMMAND_START})timeout\\s+(.*)$`)

/** What is wrong with each `timeout` in one script: [{ line, problem }]. */
export function problems(text) {
  const found = []
  let quiet = false
  for (const { line, code } of commands(text)) {
    if (/^\s*exec\s*<\s*\/dev\/null\s*$/.test(code)) {
      quiet = true
      continue
    }
    const match = TIMEOUT.exec(code)
    if (!match) continue
    const [, before, after] = match
    const tokens = after.trim().split(/\s+/)
    let kill = false
    let foreground = false
    for (let j = 0; j < tokens.length; j++) {
      const t = tokens[j]
      if (t === '-k' || t === '--kill-after') {
        kill = true
        j++
      } else if (t === '-s' || t === '--signal') {
        if (/^(SIG)?KILL$|^9$/.test(tokens[j + 1] ?? '')) kill = true
        j++
      } else if (/^(-k.+|--kill-after=.+|--signal=((SIG)?KILL|9)|-s((SIG)?KILL|9))$/.test(t)) kill = true
      else if (t === '--foreground') foreground = true
      else if (!t.startsWith('-')) break
    }
    if (!kill) found.push({ line, problem: 'timeout without -k: a command that does not stop on TERM is never killed' })
    // Fed by a pipe: `... | timeout`, not `... || timeout`.
    const piped = before.trimStart().startsWith('|') && code[match.index - 1] !== '|'
    const ownInput = /(^|[^<])<(?![(<]?\()/.test(after) || /<<</.test(after)
    if (!quiet && !foreground && !piped && !ownInput) {
      found.push({ line, problem: 'its command can read the terminal: run `exec < /dev/null` first, or give it `< /dev/null`' })
    }
  }
  return found
}

/** Every shell script git tracks: *.sh, and files that start with a sh or bash #!. */
function scripts(root) {
  const files = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean)
  return files.filter((file) => {
    if (file.endsWith('.sh')) return true
    if (/\.(m?[jt]sx?|json|md|ya?ml|css|sql|png|jpg|svg|ico|woff2?|lock)$/.test(file)) return false
    try {
      return /^#!.*\b(ba|da|z)?sh\b/.test(readFileSync(join(root, file), 'utf8').slice(0, 80))
    } catch {
      return false
    }
  })
}

test('a timeout without -k, whose command can read the terminal, is found twice', () => {
  const text = 'out=$(timeout 30 docker compose exec -T postgres psql -c "select 1")\n'
  assert.deepEqual(
    problems(text).map((p) => p.line),
    [1, 1],
  )
})

test('a pipe into timeout is its input; `||` before it is not', () => {
  assert.deepEqual(problems('printf x | timeout -k 5 3 cat\n'), [])
  assert.deepEqual(
    problems('false || timeout -k 5 3 cat\n').map((p) => p.line),
    [1],
  )
})

test('-k and input from /dev/null, in any of the ways a script can give it, pass', () => {
  for (const text of [
    'exec < /dev/null\nout=$(timeout -k 5 30 docker compose exec -T redis sh -c "x")\n',
    'out=$(timeout -k 5 30 docker compose exec -T redis sh -c "x" < /dev/null)\n',
    'if timeout --kill-after=5 20 docker info > /dev/null 2>&1; then :; fi < /dev/null\n',
    'printf x | timeout -k 5 3 docker compose exec -T postgres psql\n',
    'a || timeout -k 5 3 cat < /dev/null\n',
    'timeout --foreground -k 5 3 docker compose exec -T postgres psql\n',
    'timeout -s KILL 3 cat < /dev/null\n',
    'x=$(timeout -k 5 30 docker compose exec -T redis \\\n  sh -c "y" < /dev/null)\n',
    'timeout -k 5 3 psql <<<"select 1"\n',
  ]) {
    assert.deepEqual(problems(text), [], text)
  }
})

test('what only looks like timeout is left alone', () => {
  for (const text of [
    'curl --connect-timeout 5 -m 10 https://example.com\n',
    'MIGRATE_LOCK_TIMEOUT_MS=5000 node migrate.js\n',
    "psql -c 'set statement_timeout = 5000'\n",
    '# timeout 30 docker compose exec, in a comment\n',
    "echo 'it would timeout 30 times'\n",
    'echo "the request timed out after a timeout"\n',
  ]) {
    assert.deepEqual(problems(text), [], text)
  }
})

test('the line given is where the command starts', () => {
  const text = 'set -e\n\nx=$(timeout -k 5 30 docker compose exec -T redis \\\n  sh -c "y")\n'
  assert.deepEqual(problems(text), [{ line: 3, problem: 'its command can read the terminal: run `exec < /dev/null` first, or give it `< /dev/null`' }])
})

test('every shell script in the repository can be stopped', () => {
  const root = join(import.meta.dirname, '..')
  const files = scripts(root)
  assert.ok(files.includes('infra/deploy/health-check.sh'), 'the scripts were found')
  const bad = files.flatMap((file) => problems(readFileSync(join(root, file), 'utf8')).map((p) => `${file}:${p.line}: ${p.problem}`))
  assert.deepEqual(bad, [], `Each timeout needs -k, and a command that cannot read the terminal (scripts/shell-scripts.test.mjs):\n${bad.join('\n')}`)
})
