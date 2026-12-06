import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { startHeartbeat } from './heartbeat.js'

async function folder() {
  const dir = await mkdtemp(join(tmpdir(), 'heartbeat-test-'))
  return { file: join(dir, 'heartbeat'), done: () => rm(dir, { recursive: true, force: true }) }
}

const exists = (file: string) => stat(file).then(() => true, () => false)

test('the file is written at once, and again while the check passes', async () => {
  const { file, done } = await folder()
  const stop = startHeartbeat(file, async () => undefined, { everyMs: 20 })
  try {
    await sleep(10)
    const first = await readFile(file, 'utf8')
    assert.match(first, /^\d{4}-\d\d-\d\dT/)
    await sleep(60)
    assert.notEqual(await readFile(file, 'utf8'), first)
  } finally {
    stop()
    await done()
  }
})

test('a failing check leaves the file alone, and says so once until it passes again', async () => {
  const { file, done } = await folder()
  const lines: string[] = []
  let ok = false
  const stop = startHeartbeat(
    file,
    async () => {
      if (!ok) throw new Error('Redis is away')
    },
    { everyMs: 15, log: (line) => lines.push(line) },
  )
  try {
    await sleep(80)
    assert.equal(await exists(file), false)
    assert.deepEqual(lines, ['video worker heartbeat: Redis is away; Docker will mark the worker unhealthy'])
    ok = true
    await sleep(40)
    assert.equal(await exists(file), true)
    assert.deepEqual(lines.slice(1), ['video worker heartbeat: Redis and Postgres answer again'])
  } finally {
    stop()
    await done()
  }
})

test('a check that never answers counts as failed, and is not run again on top of itself', async () => {
  const { file, done } = await folder()
  const lines: string[] = []
  let calls = 0
  const stop = startHeartbeat(
    file,
    () => {
      calls++
      return new Promise(() => undefined)
    },
    { everyMs: 10, timeoutMs: 50, log: (line) => lines.push(line) },
  )
  try {
    await sleep(45)
    // Still waiting on the first: the beats in between were skipped.
    assert.equal(calls, 1)
    await sleep(30)
    assert.equal(await exists(file), false)
    assert.deepEqual(lines, ['video worker heartbeat: no answer within 0.05 s; Docker will mark the worker unhealthy'])
  } finally {
    stop()
    await done()
  }
})
