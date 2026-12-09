// Reports in: what is taken, and each refusal (docs/adr/0042, "How it is signed").

import { abortAllDurableObjects } from 'cloudflare:test'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { KEYS, OPS, STATUS, clearOutside, fetchWorker, nextSeq, ownerData, publishAccessKeys, sampleReport, send, serverIn, stubOutside } from './helpers'

beforeEach(async () => {
  stubOutside()
  await publishAccessKeys()
})
afterEach(clearOutside)

describe('a signed report', () => {
  it('is taken, and the owner sees it as sent', async () => {
    const report = sampleReport('staging')
    const res = await send('staging', report)
    expect(res.status).toBe(204)
    const staging = serverIn(await ownerData(), 'staging')
    expect(staging.heard.state).toBe('ok')
    expect(staging.report).toEqual(report)
    expect(staging.serving).toBe('main')
    expect(staging.keySet).toBe(true)
  })

  it('is taken from each of the three servers, each with its own key', async () => {
    for (const server of ['production', 'video-worker', 'staging']) {
      expect((await send(server, sampleReport(server))).status).toBe(204)
    }
    const data = await ownerData()
    expect(data.servers.map((s: { name: string; heard: { state: string } }) => [s.name, s.heard.state])).toEqual([
      ['production', 'ok'],
      ['video-worker', 'ok'],
      ['staging', 'ok'],
    ])
  })
})

describe('a report is refused', () => {
  const refusedWith = async (res: Response) => [res.status, (await res.text()).trim()]

  it('from a server the Worker has no key for', async () => {
    expect(await refusedWith(await send('elsewhere', sampleReport('elsewhere'), { key: 'a'.repeat(64) }))).toEqual([403, 'refused: unknown server'])
  })

  it('with a wrong signature', async () => {
    expect(await refusedWith(await send('staging', sampleReport('staging'), { key: 'f'.repeat(64) }))).toEqual([401, 'refused: bad signature'])
  })

  it("when a staging key speaks for production: a stolen key cannot", async () => {
    const res = await send('production', sampleReport('production'), { key: KEYS.staging })
    expect(await refusedWith(res)).toEqual([401, 'refused: bad signature'])
  })

  it('when it was changed after it was signed', async () => {
    const body = JSON.stringify(sampleReport('staging'))
    const seq = nextSeq()
    const time = Math.floor(Date.now() / 1000)
    const { signedHeaders } = await import('../../deploy/status/sign.mjs')
    const headers = await signedHeaders(KEYS.staging!, 'staging', time, seq, body)
    const res = await fetchWorker(`${OPS}/ingest`, { method: 'POST', headers, body: body.replace('"main"', '"standin"') })
    expect(await refusedWith(res)).toEqual([401, 'refused: bad signature'])
  })

  it('when its time is more than 60 seconds from the Worker\'s clock, either way', async () => {
    const now = Math.floor(Date.now() / 1000)
    expect(await refusedWith(await send('staging', sampleReport('staging'), { time: now - 61 }))).toEqual([400, 'refused: bad time'])
    expect(await refusedWith(await send('staging', sampleReport('staging'), { time: now + 61 }))).toEqual([400, 'refused: bad time'])
    expect((await send('staging', sampleReport('staging'), { time: now - 59 })).status).toBe(204)
  })

  it('when its seq is not above the last one taken: a copied report cannot be sent again', async () => {
    const seq = nextSeq()
    const body = JSON.stringify(sampleReport('staging'))
    expect((await send('staging', null, { seq, body })).status).toBe(204)
    expect(await refusedWith(await send('staging', null, { seq, body }))).toEqual([409, 'refused: old seq'])
    expect(await refusedWith(await send('staging', null, { seq: seq - 5, body }))).toEqual([409, 'refused: old seq'])
    expect((await send('staging', null, { body })).status).toBe(204)
  })

  it('when sent again after the object restarted: the last seq is kept on disk', async () => {
    const seq = nextSeq()
    const body = JSON.stringify(sampleReport('staging'))
    expect((await send('staging', null, { seq, body })).status).toBe(204)
    await abortAllDurableObjects()
    expect(await refusedWith(await send('staging', null, { seq, body }))).toEqual([409, 'refused: old seq'])
  })

  it('over 64 KB, whether it says its length or not', async () => {
    const big = sampleReport('staging', { padding: 'x'.repeat(65 * 1024) })
    expect(await refusedWith(await send('staging', big))).toEqual([413, 'refused: too big'])
    // Sent in pieces, with no Content-Length: the Worker stops reading past 64 KB.
    const body = JSON.stringify(big)
    const { signedHeaders } = await import('../../deploy/status/sign.mjs')
    const headers = await signedHeaders(KEYS.staging!, 'staging', Math.floor(Date.now() / 1000), nextSeq(), body)
    const pieces = new TextEncoder().encode(body)
    const stream = new ReadableStream({
      start(controller) {
        for (let at = 0; at < pieces.length; at += 8192) controller.enqueue(pieces.slice(at, at + 8192))
        controller.close()
      },
    })
    const res = await fetchWorker(`${OPS}/ingest`, { method: 'POST', headers, body: stream })
    expect(await refusedWith(res)).toEqual([413, 'refused: too big'])
  })

  it("when its body is another server's report, or not a report", async () => {
    expect(await refusedWith(await send('staging', sampleReport('production')))).toEqual([400, 'refused: bad body'])
    expect(await refusedWith(await send('staging', null, { body: 'not json' }))).toEqual([400, 'refused: bad body'])
    expect(await refusedWith(await send('staging', null, { body: '[1,2]' }))).toEqual([400, 'refused: bad body'])
  })

  it('without the signing headers', async () => {
    const res = await fetchWorker(`${OPS}/ingest`, { method: 'POST', body: JSON.stringify(sampleReport('staging')) })
    expect(res.status).toBe(403)
  })

  it('sent with GET, or to the public address', async () => {
    expect((await fetchWorker(`${OPS}/ingest`)).status).toBe(405)
    const body = JSON.stringify(sampleReport('staging'))
    const { signedHeaders } = await import('../../deploy/status/sign.mjs')
    const headers = await signedHeaders(KEYS.staging!, 'staging', Math.floor(Date.now() / 1000), nextSeq(), body)
    expect((await fetchWorker(`${STATUS}/ingest`, { method: 'POST', headers, body })).status).toBe(405)
    expect((await fetchWorker(`${STATUS}/ingest`)).status).toBe(404)
  })
})

describe('refused reports', () => {
  it('are counted for each server, with the last reason, and for names not known', async () => {
    const before = await ownerData()
    const count = (data: Record<string, any>, name: string) => serverIn(data, name).refused?.count ?? 0
    await send('production', sampleReport('production'), { key: 'f'.repeat(64) })
    await send('production', sampleReport('production'), { time: Math.floor(Date.now() / 1000) - 600 })
    await send('nobody', sampleReport('nobody'), { key: 'a'.repeat(64) })
    const after = await ownerData()
    expect(count(after, 'production') - count(before, 'production')).toBe(2)
    expect(serverIn(after, 'production').refused.lastReason).toBe('bad time')
    expect(after.refusedUnknown.count - (before.refusedUnknown?.count ?? 0)).toBe(1)
  })
})
