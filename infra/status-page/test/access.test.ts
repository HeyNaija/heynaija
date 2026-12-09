// The owner's view (ops.heynaija.ng) is refused without a valid Access token for a
// person, even if Access itself were switched off.

import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { forgetAccessKeys } from '../src/access'
import worker from '../src/worker'
import { OPS, TEAM, accessKey, accessToken, asked, clearOutside, fetchWorker, publishAccessKeys, stubOutside } from './helpers'

beforeEach(async () => {
  forgetAccessKeys()
  stubOutside()
  await publishAccessKeys()
})
afterEach(() => {
  clearOutside()
  vi.useRealTimers()
})

const asOwner = async (token: string | null, path = '/data') =>
  fetchWorker(`${OPS}${path}`, { headers: token === null ? {} : { 'Cf-Access-Jwt-Assertion': token } })
const refusal = async (res: Response) => [res.status, (await res.text()).trim()]

describe("the owner's view", () => {
  it('is given to a person Access let in, and is never kept or indexed', async () => {
    const res = await asOwner(await accessToken())
    expect(res.status).toBe(200)
    expect((await res.json<{ view: string }>()).view).toBe('owner')
    expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow')
    expect(res.headers.get('cache-control')).toBe('no-store')
  })

  it('is refused without a token, or with something that is not one', async () => {
    expect(await refusal(await asOwner(null))).toEqual([401, 'Refused: no Access token.'])
    expect(await refusal(await asOwner('not.a.token!'))).toEqual([401, 'Refused: no Access token.'])
    expect(await refusal(await asOwner('e30.e30.e30'))).toEqual([401, 'Refused: not an Access token.'])
  })

  it('is refused for a token signed by any other key', async () => {
    const other = await accessKey('test-key')
    expect(await refusal(await asOwner(await accessToken({}, { key: other.privateKey })))).toEqual([401, 'Refused: a wrong signature.'])
    expect(await refusal(await asOwner(await accessToken({}, { kid: 'unknown-key' })))).toEqual([401, 'Refused: signed with a key Access does not have.'])
  })

  it('is refused for another Access team or application, or a token out of date', async () => {
    const now = Math.floor(Date.now() / 1000)
    expect(await refusal(await asOwner(await accessToken({ iss: 'https://someone-else.cloudflareaccess.com' })))).toEqual([401, 'Refused: from another Access team.'])
    expect(await refusal(await asOwner(await accessToken({ aud: ['another-application'] })))).toEqual([401, 'Refused: for another Access application.'])
    expect(await refusal(await asOwner(await accessToken({ exp: now - 120 })))).toEqual([401, 'Refused: expired.'])
    expect(await refusal(await asOwner(await accessToken({ nbf: now + 600 })))).toEqual([401, 'Refused: not valid yet.'])
  })

  it("is refused to a server's service token: those are for sending reports", async () => {
    const token = await accessToken({ email: undefined, type: 'app', common_name: 'abc123.access' })
    expect(await refusal(await asOwner(token))).toEqual([403, 'Refused: a service token, not a person.'])
  })

  it('and its history need the same', async () => {
    expect((await asOwner(null, '/history?server=staging')).status).toBe(401)
    expect((await asOwner(await accessToken(), '/history?server=staging')).status).toBe(200)
  })

  it("is refused when the Worker does not know Access's team or application (fails shut)", async () => {
    const ctx = createExecutionContext()
    const request = new Request(`${OPS}/data`, { headers: { 'Cf-Access-Jwt-Assertion': await accessToken() } })
    const res = await worker.fetch(request as Parameters<typeof worker.fetch>[0], { ...env, ACCESS_AUD: undefined }, ctx)
    await waitOnExecutionContext(ctx)
    expect(res.status).toBe(503)
  })
})

describe("Access's keys", () => {
  const certs = () => asked.filter((url) => url === `https://${TEAM}/cdn-cgi/access/certs`).length

  it('are read once and kept', async () => {
    for (let i = 0; i < 3; i++) expect((await asOwner(await accessToken())).status).toBe(200)
    expect(certs()).toBe(1)
  })

  it('are read again for a new key, at most once a minute', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.parse('2027-02-01T10:00:00Z'))
    expect((await asOwner(await accessToken())).status).toBe(200)
    const rotated = await accessKey('new-key')
    await publishAccessKeys(rotated.jwk)
    const token = () => accessToken({}, { key: rotated.privateKey, kid: 'new-key' })
    expect((await asOwner(await token())).status).toBe(401)
    vi.setSystemTime(Date.parse('2027-02-01T10:01:01Z'))
    expect((await asOwner(await token())).status).toBe(200)
    expect(certs()).toBe(2)
  })
})
