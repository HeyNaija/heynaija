import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { SITE_WIDE_FLAG_SPECS, SITE_WIDE_FLAGS } from './site-wide.ts'

const tests = fileURLToPath(new URL('../tests/', import.meta.url))
const specs = readdirSync(tests).filter((file) => file.endsWith('.spec.ts'))

test('every spec that switches a feature flag runs in the flags project, after the rest', () => {
  const switching = specs.filter((file) => readFileSync(join(tests, file), 'utf8').includes('/admin/flags'))
  assert.deepEqual(switching.sort(), [...SITE_WIDE_FLAG_SPECS].sort())
})

test('the flags project takes exactly those specs, whatever folder the checkout is in', () => {
  for (const file of specs) {
    const path = join('/Users/a/heynaija/.claude/worktrees/games-dark/e2e/tests', file)
    assert.equal(SITE_WIDE_FLAGS.test(path), (SITE_WIDE_FLAG_SPECS as readonly string[]).includes(file), file)
  }
  assert.equal(SITE_WIDE_FLAGS.test('C:\\work\\e2e\\tests\\games-dark.spec.ts'), true)
  assert.equal(SITE_WIDE_FLAGS.test('/work/e2e/tests/more-games-dark.spec.ts'), false)
})
