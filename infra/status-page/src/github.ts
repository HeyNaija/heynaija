// What the Worker reads from GitHub (docs/adr/0042): the deploy workflows' runs and the
// jobs of the one going on, what `staging` has that `main` lacks (and the other way),
// the open pull requests into `main`, and the head of each branch.
//
// With a read-only token (GITHUB_TOKEN). Each answer is kept with its ETag and asked
// for again with If-None-Match: GitHub does not count a 304 against the token's 5,000
// requests an hour. The runs are read at most every 15 seconds, the rest every minute.

import { WORKFLOW_FILES, type Workflow } from './servers'
import { COMMIT, GITHUB_URL, ISO_TIME, int, list, obj, oneOf, str, text } from './read'

export const RUNS_EVERY_MS = 15_000
export const REST_EVERY_MS = 60_000
/** The page warns when the token has fewer days than this left. */
export const TOKEN_WARN_DAYS = 14

const RUN_STATES = ['queued', 'waiting', 'pending', 'requested', 'in_progress', 'completed'] as const
const CONCLUSIONS = ['success', 'failure', 'cancelled', 'skipped', 'timed_out', 'action_required', 'neutral', 'stale', 'startup_failure'] as const
const WAITING = new Set(['queued', 'waiting', 'pending', 'requested'])

export interface Job {
  name: string
  status: (typeof RUN_STATES)[number] | null
  conclusion: (typeof CONCLUSIONS)[number] | null
  startedAt: string | null
  completedAt: string | null
  url: string | null
}

export interface Run {
  id: number
  number: number
  status: (typeof RUN_STATES)[number] | null
  conclusion: (typeof CONCLUSIONS)[number] | null
  /** push, or workflow_dispatch for Run workflow. */
  event: string | null
  sha: string
  /** The pull request the commit merged, if it is a merge commit, and its title. */
  pull: number | null
  title: string | null
  createdAt: string | null
  startedAt: string | null
  updatedAt: string | null
  url: string | null
  /** For the run going on (or the last one): its jobs, in the order they started. */
  jobs: Job[] | null
}

export interface WorkflowRuns {
  /** The run going on, or else the newest. */
  current: Run | null
  /** Runs waiting behind it. */
  waiting: number
  /** The last 5 that ended. */
  recent: Run[]
}

export interface PullAhead {
  number: number
  title: string | null
  /** When it was merged into staging. */
  mergedAt: string | null
}

export interface ComingNext {
  /** Commits staging has that main lacks. */
  aheadBy: number
  /** The pull requests merged into staging and not yet in production, newest first. */
  pulls: PullAhead[]
  /**
   * Commits main has that staging lacks, other than the merges of staging into main.
   * A fix made on main must come back to staging (docs/adr/0042).
   */
  mainOnly: { sha: string; title: string | null; at: string | null }[]
  /** The open pull request from staging into main, if there is one. */
  openPull: { number: number; title: string | null; url: string | null } | null
}

export interface GitHubSummary {
  /** When GitHub last answered every question, in ms. */
  checkedAt: number | null
  /** What went wrong on the last try, for the owner; null when it all worked. */
  error: string | null
  workflows: Record<Workflow, WorkflowRuns | null>
  heads: { main: string | null; staging: string | null }
  comingNext: ComingNext | null
  token: { expiresAt: string | null; warn: boolean; rateRemaining: number | null }
}

interface Kept {
  etag: string | null
  body: unknown
}

const MERGE = /^Merge pull request #(\d{1,7}) from (\S+)/

/** A merge commit's pull request and title: GitHub puts the title on the third line. */
function merged(message: unknown): { pull: number | null; title: string | null; from: string | null } {
  if (typeof message !== 'string') return { pull: null, title: null, from: null }
  const lines = message.split('\n')
  const match = MERGE.exec(lines[0] ?? '')
  if (!match) return { pull: null, title: text(lines[0]), from: null }
  return { pull: Number(match[1]), title: text(lines[2]) ?? text(lines[0]), from: match[2] ?? null }
}

export function summariseJobs(answer: unknown): Job[] {
  const jobs = list(obj(answer)?.jobs).flatMap((value) => {
    const job = obj(value)
    const name = text(job?.name, 120)
    if (!job || !name) return []
    return [{
      name,
      status: oneOf(job.status, RUN_STATES),
      conclusion: oneOf(job.conclusion, CONCLUSIONS),
      startedAt: str(job.started_at, ISO_TIME),
      completedAt: str(job.completed_at, ISO_TIME),
      url: str(job.html_url, GITHUB_URL),
    }]
  })
  // In the order they started; a job not started yet goes last.
  return jobs.sort((a, b) => (a.startedAt ?? '9').localeCompare(b.startedAt ?? '9'))
}

export function summariseRun(value: unknown): Run | null {
  const run = obj(value)
  const id = int(run?.id, 1)
  const number = int(run?.run_number, 1)
  const sha = str(run?.head_sha, COMMIT)
  if (!run || id === null || number === null || !sha) return null
  const commit = merged(obj(run.head_commit)?.message)
  return {
    id,
    number,
    status: oneOf(run.status, RUN_STATES),
    conclusion: oneOf(run.conclusion, CONCLUSIONS),
    event: str(run.event, /^[a-z_]{1,40}$/),
    sha,
    pull: commit.pull,
    title: commit.title ?? text(run.display_title),
    createdAt: str(run.created_at, ISO_TIME),
    startedAt: str(run.run_started_at, ISO_TIME),
    updatedAt: str(run.updated_at, ISO_TIME),
    url: str(run.html_url, GITHUB_URL),
    jobs: null,
  }
}

export function summariseRuns(answer: unknown): WorkflowRuns {
  const runs = list(obj(answer)?.workflow_runs).map(summariseRun).filter((run): run is Run => run !== null)
  const current = runs.find((run) => run.status === 'in_progress') ?? runs[0] ?? null
  return {
    current,
    waiting: runs.filter((run) => run !== current && run.status !== null && WAITING.has(run.status)).length,
    recent: runs.filter((run) => run.status === 'completed').slice(0, 5),
  }
}

/** compare/main...staging, compare/staging...main and the open pull requests into main. */
export function summariseComingNext(ahead: unknown, behind: unknown, pulls: unknown, owner: string): ComingNext {
  const commits = (answer: unknown) => list(obj(answer)?.commits).map(obj).filter((c): c is Record<string, unknown> => c !== null)
  const aheadPulls: PullAhead[] = []
  for (const commit of commits(ahead)) {
    const info = obj(commit.commit)
    const merge = merged(info?.message)
    if (merge.pull === null || merge.from === `${owner}/main`) continue
    aheadPulls.push({ number: merge.pull, title: merge.title, mergedAt: str(obj(info?.committer)?.date, ISO_TIME) })
  }
  const stagingMerge = new RegExp(`^Merge (pull request #\\d+ from ${owner.replace(/[^A-Za-z0-9-]/g, '')}/staging|branch 'staging')`)
  const mainOnly: ComingNext['mainOnly'] = []
  for (const commit of commits(behind)) {
    const info = obj(commit.commit)
    const message = typeof info?.message === 'string' ? info.message : ''
    if (stagingMerge.test(message)) continue
    const sha = str(commit.sha, COMMIT)
    if (sha) mainOnly.push({ sha, title: text(message.split('\n')[0]), at: str(obj(info?.committer)?.date, ISO_TIME) })
  }
  const open = list(pulls).map(obj).find((pull) => obj(pull?.head)?.ref === 'staging' && obj(pull?.base)?.ref === 'main')
  const openNumber = int(open?.number, 1)
  return {
    aheadBy: int(obj(ahead)?.ahead_by) ?? 0,
    pulls: aheadPulls.reverse(),
    mainOnly: mainOnly.slice(-20).reverse(),
    openPull: open && openNumber !== null ? { number: openNumber, title: text(open.title), url: str(open.html_url, GITHUB_URL) } : null,
  }
}

function emptySummary(): GitHubSummary {
  return {
    checkedAt: null,
    error: null,
    workflows: { staging: null, production: null },
    heads: { main: null, staging: null },
    comingNext: null,
    token: { expiresAt: null, warn: false, rateRemaining: null },
  }
}

export class GitHub {
  readonly summary: GitHubSummary = emptySummary()
  /** When the runs, and the rest, were last asked for (ms). */
  runsAt = 0
  restAt = 0
  readonly #kept = new Map<string, Kept>()
  /** The jobs of each workflow's current run, kept while the run has ended and not changed. */
  readonly #jobs = new Map<Workflow, { id: number; updatedAt: string | null; jobs: Job[] }>()

  constructor(
    private readonly token: string | undefined,
    private readonly repo: string,
  ) {}

  /** One answer, from GitHub or, if it has not changed (304), as kept. */
  async #get(path: string, accept = 'application/vnd.github+json'): Promise<unknown> {
    const url = `https://api.github.com/repos/${this.repo}/${path}`
    const kept = this.#kept.get(url)
    const headers: Record<string, string> = {
      Accept: accept,
      'User-Agent': 'heynaija-status-page',
      'X-GitHub-Api-Version': '2022-11-28',
    }
    if (this.token) headers.Authorization = `Bearer ${this.token}`
    if (kept?.etag) headers['If-None-Match'] = kept.etag
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(5000) })
    this.#remember(res.headers)
    if (res.status === 304 && kept) {
      await res.arrayBuffer()
      return kept.body
    }
    if (!res.ok) {
      await res.arrayBuffer()
      throw new Error(`GitHub answered ${res.status} for ${path.split('?')[0]}`)
    }
    const body = accept.endsWith('.sha') ? (await res.text()).trim() : await res.json()
    this.#kept.set(url, { etag: res.headers.get('etag'), body })
    return body
  }

  #remember(headers: Headers): void {
    // "2027-12-08 12:00:00 UTC", only for a token that ends.
    const ends = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) UTC$/.exec(headers.get('github-authentication-token-expiration') ?? '')
    if (ends) this.summary.token.expiresAt = `${ends[1]}T${ends[2]}Z`
    const left = headers.get('x-ratelimit-remaining')
    if (left !== null && /^\d+$/.test(left)) this.summary.token.rateRemaining = Number(left)
  }

  async #runs(workflow: Workflow): Promise<WorkflowRuns> {
    const runs = summariseRuns(await this.#get(`actions/workflows/${WORKFLOW_FILES[workflow]}/runs?per_page=10`))
    const current = runs.current
    if (current) {
      const known = this.#jobs.get(workflow)
      if (known && known.id === current.id && known.updatedAt === current.updatedAt && current.status === 'completed') {
        current.jobs = known.jobs
      } else {
        current.jobs = summariseJobs(await this.#get(`actions/runs/${current.id}/jobs?per_page=50`))
        this.#jobs.set(workflow, { id: current.id, updatedAt: current.updatedAt, jobs: current.jobs })
      }
    }
    return runs
  }

  /**
   * Asks GitHub again: the runs if they are older than 15 seconds, the rest if older than
   * a minute. A question that fails keeps the last answer, and says so in `error`.
   */
  async refresh(now: number): Promise<void> {
    const problems: string[] = []
    const ask = async <T>(question: () => Promise<T>, keep: (answer: T) => void) => {
      try {
        keep(await question())
      } catch (error) {
        problems.push(error instanceof Error && error.name !== 'TimeoutError' ? error.message : 'GitHub did not answer in 5 seconds')
      }
    }
    const jobs: Promise<void>[] = []
    if (now - this.runsAt >= RUNS_EVERY_MS) {
      this.runsAt = now
      for (const workflow of ['staging', 'production'] as const) {
        jobs.push(ask(() => this.#runs(workflow), (runs) => (this.summary.workflows[workflow] = runs)))
      }
    }
    if (now - this.restAt >= REST_EVERY_MS) {
      this.restAt = now
      const owner = this.repo.split('/')[0] ?? ''
      jobs.push(
        ask(
          () => Promise.all([this.#get('compare/main...staging'), this.#get('compare/staging...main'), this.#get('pulls?base=main&state=open&per_page=10')]),
          ([ahead, behind, pulls]) => (this.summary.comingNext = summariseComingNext(ahead, behind, pulls, owner)),
        ),
      )
      for (const branch of ['main', 'staging'] as const) {
        jobs.push(ask(() => this.#get(`commits/${branch}`, 'application/vnd.github.sha'), (sha) => (this.summary.heads[branch] = str(sha, COMMIT))))
      }
    }
    if (!jobs.length) return
    await Promise.all(jobs)
    this.summary.error = problems.length ? [...new Set(problems)].join('; ') : null
    if (!problems.length) this.summary.checkedAt = now
    const ends = this.summary.token.expiresAt ? Date.parse(this.summary.token.expiresAt) : NaN
    this.summary.token.warn = Number.isFinite(ends) && ends - now < TOKEN_WARN_DAYS * 86_400_000
  }
}
