// What the Worker reads from GitHub, replayed from saved answers (test/github), and how
// it marks each server's release: deployed by a run or by hand, up to date or behind.

import { abortAllDurableObjects } from 'cloudflare:test'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import compareBehind from './github/compare-back.json'
import jobsStaging from './github/jobs-staging.json'
import runsStaging from './github/runs-staging.json'
import { GITHUB, HEADS, answer, asked, clearOutside, githubAdds, githubAnswer, ownerData, publishAccessKeys, sampleReport, send, serverIn, stubOutside } from './helpers'

let now = Date.parse('2026-12-09T00:30:00Z')
const later = (ms: number) => {
  now += ms
  vi.setSystemTime(now)
}

beforeEach(async () => {
  // A fresh object each time: nothing of GitHub's kept from the test before.
  await abortAllDurableObjects()
  vi.useFakeTimers({ toFake: ['Date'] })
  later(3600_000)
  stubOutside()
  await publishAccessKeys()
})
afterEach(() => {
  clearOutside()
  vi.useRealTimers()
})

const githubAsked = () => asked.filter((url) => url.startsWith('https://api.github.com/')).map((url) => new URL(url).pathname.replace('/repos/HeyNaija/heynaija/', ''))

describe("GitHub's answers", () => {
  it('give each deploy workflow its latest run with its jobs in order, and the last 5 that ended', async () => {
    const { github } = await ownerData()
    expect(github.error).toBe(null)
    expect(github.checkedAt).toBe(now)
    const staging = github.workflows.staging
    expect(staging.current).toMatchObject({
      number: 227,
      status: 'completed',
      conclusion: 'success',
      event: 'push',
      sha: HEADS.staging,
      pull: 270,
      title: 'feat(deploy): send the infrastructure page signed reports from a status container',
      url: 'https://github.com/HeyNaija/heynaija/actions/runs/48181148138',
    })
    expect(staging.current.jobs.map((job: { name: string; conclusion: string }) => [job.name, job.conclusion])).toEqual([
      ['check / images', 'skipped'],
      ['check / check', 'success'],
      ['check / e2e', 'success'],
      ['images / build', 'success'],
      ['Deploy to staging', 'success'],
      ['Mark the images as running on staging', 'success'],
    ])
    expect(staging.recent.map((run: { number: number }) => run.number)).toEqual([227, 226, 225, 224, 223])
    expect(staging.waiting).toBe(0)
    expect(github.workflows.production.current).toMatchObject({ number: 73, pull: 268, title: 'Staging', sha: HEADS.main })
    expect(github.heads).toEqual(HEADS)
    expect(github.token).toEqual({ expiresAt: '2027-12-08T12:00:00Z', warn: false, rateRemaining: 4990 })
  })

  it('say what staging has that production lacks, and the open pull request into main', async () => {
    const { github } = await ownerData()
    expect(github.comingNext).toEqual({
      aheadBy: 4,
      pulls: [
        { number: 270, title: 'feat(deploy): send the infrastructure page signed reports from a status container', mergedAt: expect.stringMatching(/^2026-12-08T22:5/) },
        { number: 269, title: 'feat(deploy): write a status file for the infrastructure page', mergedAt: expect.stringMatching(/^2026-12-08T22:0/) },
      ],
      // main's 16 commits that staging lacks are all merges of staging into main.
      mainOnly: [],
      openPull: { number: 271, title: 'Staging', url: 'https://github.com/HeyNaija/heynaija/pull/271' },
    })
  })

  it('show a fix made on main, which must come back to staging', async () => {
    const fix = {
      sha: 'f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1',
      parents: [{ sha: 'ab9c87c6992220a87952340b1b4e70363d62140b' }],
      commit: { message: 'fix(web): a fix made straight on main', committer: { date: '2026-12-09T00:10:00Z' } },
    }
    answer((url, request) =>
      url.pathname.endsWith('/compare/staging...main') ? githubAnswer(request, { ...compareBehind, commits: [...compareBehind.commits, fix] }) : undefined,
    )
    const { github } = await ownerData()
    expect(github.comingNext.mainOnly).toEqual([{ sha: fix.sha, title: 'fix(web): a fix made straight on main', at: '2026-12-09T00:10:00Z' }])
  })

  it('show the run going on, its jobs, and how many wait behind it', async () => {
    const [newest, ...rest] = runsStaging.workflow_runs
    const going = { ...newest!, status: 'in_progress', conclusion: null }
    const queued = { ...newest!, id: 48181148999, run_number: 228, status: 'queued', conclusion: null, head_sha: 'c'.repeat(40) }
    const jobs = {
      ...jobsStaging,
      jobs: jobsStaging.jobs.map((job) => (job.name.startsWith('Deploy') || job.name.startsWith('Mark') ? { ...job, status: 'queued', conclusion: null, started_at: null, completed_at: null } : job)),
    }
    answer((url, request) => {
      if (url.pathname.endsWith('/deploy-staging.yml/runs')) return githubAnswer(request, { total_count: 8, workflow_runs: [queued, going, ...rest] })
      if (url.pathname.endsWith(`/runs/${newest!.id}/jobs`)) return githubAnswer(request, jobs)
      return undefined
    })
    const staging = (await ownerData()).github.workflows.staging
    expect([staging.current.number, staging.current.status, staging.waiting]).toEqual([227, 'in_progress', 1])
    expect(staging.current.jobs.slice(-2).map((job: { name: string; status: string; startedAt: null }) => [job.name, job.status, job.startedAt])).toEqual([
      ['Deploy to staging', 'queued', null],
      ['Mark the images as running on staging', 'queued', null],
    ])
    expect(staging.recent.map((run: { number: number }) => run.number)).toEqual([226, 225, 224, 223, 222])
  })

  it('are asked for at most every 15 seconds for the runs, and with their ETag: an unchanged answer costs nothing', async () => {
    const seen: [string, string | null][] = []
    answer((url, request) => {
      if (url.hostname === 'api.github.com') seen.push([url.pathname.replace('/repos/HeyNaija/heynaija/', ''), request.headers.get('if-none-match')])
      return undefined
    })
    await ownerData()
    const first = githubAsked().length
    expect(first).toBe(9)
    later(10_000)
    await ownerData()
    expect(githubAsked().length).toBe(first)
    later(6_000)
    const before = seen.length
    const data = await ownerData()
    // The two workflows' runs again, with If-None-Match; a run that ended keeps its jobs.
    expect(seen.slice(before).map(([path, etag]) => [path, Boolean(etag)])).toEqual([
      ['actions/workflows/deploy-staging.yml/runs', true],
      ['actions/workflows/deploy-production.yml/runs', true],
    ])
    expect(data.github.workflows.staging.current.number).toBe(227)
    expect(data.github.checkedAt).toBe(now)
    // A minute on, the rest too.
    later(60_000)
    await ownerData()
    expect(new Set(githubAsked().slice(first + 2))).toEqual(
      new Set(['actions/workflows/deploy-staging.yml/runs', 'actions/workflows/deploy-production.yml/runs', 'compare/main...staging', 'compare/staging...main', 'pulls', 'commits/main', 'commits/staging']),
    )
  })

  it('are waited for by every request that comes while they are being asked', async () => {
    answer(async (url) => {
      if (url.hostname === 'api.github.com') await new Promise((resolve) => setTimeout(resolve, 50))
      return undefined
    })
    const [one, two] = await Promise.all([ownerData(), ownerData()])
    expect([one.github.checkedAt, two.github.checkedAt]).toEqual([now, now])
    expect(two.github.workflows.staging.current.number).toBe(227)
    expect(githubAsked().length).toBe(9)
  })

  it('keep the last good answer when GitHub fails, and say why to the owner', async () => {
    await ownerData()
    later(16_000)
    answer((url) => (url.pathname.endsWith('/deploy-staging.yml/runs') ? new Response('{"message":"Server Error"}', { status: 500 }) : undefined))
    const { github } = await ownerData()
    expect(github.error).toBe('GitHub answered 500 for actions/workflows/deploy-staging.yml/runs')
    expect(github.workflows.staging.current.number).toBe(227)
    expect(github.checkedAt).toBe(now - 16_000)
  })

  it('warn the owner 14 days before the token ends', async () => {
    githubAdds({ 'github-authentication-token-expiration': '2026-12-20 00:00:00 UTC' })
    const { github } = await ownerData()
    expect(github.token).toMatchObject({ expiresAt: '2026-12-20T00:00:00Z', warn: true })
  })

  it('are asked with the token, as a named client', async () => {
    const headers: Headers[] = []
    answer((url, request) => {
      if (url.hostname === 'api.github.com') headers.push(request.headers)
      return undefined
    })
    await ownerData()
    expect(headers.every((h) => h.get('authorization') === 'Bearer github-test-token' && h.get('user-agent') === 'heynaija-status-page')).toBe(true)
    expect(Object.keys(GITHUB).length).toBe(9)
  })
})

describe("each server's release", () => {
  it('is up to date and deployed by a run when it is the head of its branch', async () => {
    for (const server of ['production', 'video-worker', 'staging']) await send(server, sampleReport(server))
    const data = await ownerData()
    expect(serverIn(data, 'staging').release).toEqual({
      commit: HEADS.staging,
      since: '2026-12-08T23:17:20Z',
      upToDate: true,
      branchHead: HEADS.staging,
      by: 'run',
      run: { number: 227, url: 'https://github.com/HeyNaija/heynaija/actions/runs/48181148138', title: 'feat(deploy): send the infrastructure page signed reports from a status container', pull: 270 },
    })
    expect(serverIn(data, 'production').release).toMatchObject({ upToDate: true, by: 'run', run: { number: 73, pull: 268 } })
    expect(serverIn(data, 'video-worker').release).toMatchObject({ upToDate: true, by: 'run', run: { number: 73 } })
  })

  it('is behind, by a run, when an earlier run deployed it', async () => {
    const commit = '59f2f2cd5a73da63fd41c23c8f3331c6dd53ff01'
    await send('staging', sampleReport('staging', { release: { commit, since: '2026-12-08T22:30:00Z' } }))
    expect(serverIn(await ownerData(), 'staging').release).toMatchObject({ commit, upToDate: false, branchHead: HEADS.staging, by: 'run', run: { number: 226, pull: 269 } })
  })

  it('is by hand when none of the recent runs deployed it (deploy.sh <commit>)', async () => {
    const commit = '0123456789abcdef0123456789abcdef01234567'
    await send('production', sampleReport('production', { release: { commit, since: '2026-12-09T00:20:00Z' } }))
    expect(serverIn(await ownerData(), 'production').release).toMatchObject({ commit, upToDate: false, by: 'hand', run: null })
  })
})
