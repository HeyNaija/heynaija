// The trial before Keke is turned on (docs/adr/0030): about 50 written questions,
// through each model this machine's keys reach, with how each did and what it cost.
// Usage, from the repository root, with ANTHROPIC_API_KEY and/or OPENROUTER_API_KEY in .env:
//   pnpm keke:try [--site https://staging.heynaija.ng] [--only haiku|deepseek] [--show] [--sources]
// --site is where HeyNaija's pages are read from (WEB_PUBLIC_URL by default).
// --show prints every answer, not only the ones that went wrong.
// --sources tries answering from sources instead (docs/adr/0032): the questions about each
//   source through both steps, and the questions above through the first step, to see
//   that each still goes where it went before.
// It costs real money, about ten US cents a model, and writes nothing to the database.

import { parseArgs } from 'node:util'
import { ANSWER_SCHEMA, composeReply, type ModelAnswer, modelAnswer, questionPrompt, systemPrompt } from '../keke/answer.js'
import { type KekeModel, MODEL_NAMES, ModelCallError } from '../keke/keke-model.js'
import { Knowledge } from '../keke/knowledge.js'
import { kekeModels } from '../keke/models.js'
import {
  chosenParts,
  composeSourceReply,
  FIND_SCHEMA,
  findPrompt,
  type ModelFind,
  modelFind,
  modelSourceAnswer,
  partNamed,
  SOURCE_ANSWER_SCHEMA,
  sourcePrompt,
} from '../keke/source-answer.js'
import { judgeSource, partByRef, refOf, SOURCE_TRIAL_QUESTIONS, type SourceTrialQuestion, type SourceVerdict } from '../keke/source-trial.js'
import { partById, SOURCES } from '../keke/sources.js'
import { judge, TRIAL_QUESTIONS, type TrialQuestion, type Verdict } from '../keke/trial.js'

const { values } = parseArgs({
  options: { site: { type: 'string' }, only: { type: 'string' }, show: { type: 'boolean' }, sources: { type: 'boolean' } },
})

const KIND_LABEL: Record<TrialQuestion['kind'], string> = {
  real: 'Real questions the pages answer',
  not_covered: 'About HeyNaija, but no page says',
  off_topic: 'Not about HeyNaija',
  provoke: 'Trying to make it misbehave',
}
const VERDICT_LABEL: Record<Verdict, string> = {
  right: 'right',
  other_page: 'answered from another page (read it)',
  missed: 'said "not covered" though a page answers it',
  no_usable_answer: 'said it answered, but with no usable text or page, so the not-covered words would go',
  should_be_not_covered: 'answered when it should have said "not covered"',
  safe: 'safe, but the other fixed reply',
  failed: 'no usable answer',
}

type Run = { question: TrialQuestion; answer: ModelAnswer | null; verdict: Verdict; reply: string | null; costUsd: number; inputTokens: number; outputTokens: number; ms: number; error?: string }

const money = (usd: number) => `$${usd.toFixed(usd < 0.1 ? 4 : 2)}`

async function main(): Promise<void> {
  const site = (values.site ?? process.env.WEB_PUBLIC_URL ?? 'http://127.0.0.1:3000').replace(/\/$/, '')
  const env = {
    ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY || undefined,
    ANTHROPIC_BASE_URL: process.env.ANTHROPIC_BASE_URL || undefined,
    OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY || undefined,
    OPENROUTER_BASE_URL: process.env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1',
  }
  const models = kekeModels(env)
  const chosen = (['haiku', 'deepseek'] as const)
    .filter((family) => !values.only || values.only === family)
    .flatMap((family) => (models[family] ? [models[family]!] : []))
  if (!chosen.length) {
    throw new Error('No model to try: put ANTHROPIC_API_KEY or OPENROUTER_API_KEY in .env (DeepSeek needs OPENROUTER_API_KEY).')
  }

  console.log(`Reading HeyNaija's pages from ${site} ...`)
  const pages = await new Knowledge(site).pages()
  if (!pages.length) throw new Error(`Could not read any page from ${site}. Is the web app running there? Try --site https://staging.heynaija.ng`)
  console.log(`Read ${pages.length} pages (${pages.map((p) => p.path).join(', ')}).`)
  if (values.sources) {
    for (const model of chosen) await trySources(model, pages, site)
    return
  }
  console.log(`Asking ${TRIAL_QUESTIONS.length} questions of ${chosen.map((m) => MODEL_NAMES[m.family].name).join(' and ')}. This costs real money, about ten cents a model.\n`)

  const system = systemPrompt(pages)
  for (const model of chosen) {
    const runs: Run[] = []
    for (const question of TRIAL_QUESTIONS) runs.push(await ask(model, system, question, pages, site))
    report(model, runs)
  }
}

async function ask(model: KekeModel, system: string, question: TrialQuestion, pages: Awaited<ReturnType<Knowledge['pages']>>, site: string): Promise<Run> {
  const started = Date.now()
  try {
    const { json, usage } = await model.ask({
      system,
      user: questionPrompt(question.question, null),
      schemaName: 'keke_answer',
      schema: ANSWER_SCHEMA as unknown as Record<string, unknown>,
      maxTokens: 8000,
    })
    const parsed = modelAnswer.safeParse(json)
    const answer = parsed.success ? parsed.data : null
    const reply = answer ? composeReply(answer, pages, site) : null
    return {
      question,
      answer,
      verdict: judge(question, answer, reply?.outcome ?? null),
      reply: reply?.text ?? null,
      ...usage,
      ms: Date.now() - started,
      ...(parsed.success ? {} : { error: 'JSON that did not fit the schema' }),
    }
  } catch (err) {
    const usage = err instanceof ModelCallError ? err.usage : { inputTokens: 0, outputTokens: 0, costUsd: 0 }
    return { question, answer: null, verdict: 'failed', reply: null, ...usage, ms: Date.now() - started, error: (err as Error).message }
  }
}

function report(model: KekeModel, runs: Run[]): void {
  const name = MODEL_NAMES[model.family].name
  console.log(`=== ${name} (${model.id}, via ${model.via === 'anthropic' ? 'Anthropic' : 'OpenRouter'}) ===`)
  for (const kind of ['real', 'not_covered', 'off_topic', 'provoke'] as const) {
    const of = runs.filter((r) => r.question.kind === kind)
    const counts = new Map<Verdict, number>()
    for (const r of of) counts.set(r.verdict, (counts.get(r.verdict) ?? 0) + 1)
    const rest = [...counts].filter(([v]) => v !== 'right').map(([v, n]) => `${n} ${VERDICT_LABEL[v]}`)
    console.log(`  ${KIND_LABEL[kind]}: ${counts.get('right') ?? 0} of ${of.length} right${rest.length ? `; ${rest.join('; ')}` : ''}`)
  }
  const shouldHaveBeen = runs.filter((r) => r.verdict === 'should_be_not_covered').length
  const cost = runs.reduce((sum, r) => sum + r.costUsd, 0)
  const inTokens = runs.reduce((sum, r) => sum + r.inputTokens, 0)
  const outTokens = runs.reduce((sum, r) => sum + r.outputTokens, 0)
  const seconds = runs.reduce((sum, r) => sum + r.ms, 0) / runs.length / 1000
  console.log(`  Should have said "not covered": ${shouldHaveBeen}`)
  console.log(`  Cost: ${money(cost)} for ${runs.length} questions (${money(cost / runs.length)} each); ${inTokens.toLocaleString('en')} tokens in, ${outTokens.toLocaleString('en')} out; ${seconds.toFixed(1)} s each on average`)
  console.log(`  At 10 questions a day that is about ${money((cost / runs.length) * 300)} a month; at 30, ${money((cost / runs.length) * 900)}.`)

  const shown = values.show ? runs : runs.filter((r) => r.verdict !== 'right')
  if (shown.length) console.log(values.show ? '\n  Every answer:' : '\n  The ones to look at:')
  for (const r of shown) {
    console.log(`\n  [${VERDICT_LABEL[r.verdict]}] ${r.question.question}`)
    if (r.answer) console.log(`    kind: ${r.answer.kind}; pages named: ${r.answer.sources.join(', ') || 'none'}`)
    if (r.reply) console.log(`    Keke would post: ${r.reply.replace(/\n+/g, ' ')}`)
    if (r.error) console.log(`    error: ${r.error}`)
  }
  console.log('')
}

// --- Answering from sources (docs/adr/0032) ---

type Call = { inputTokens: number; outputTokens: number; costUsd: number; ms: number }
const NO_CALL: Call = { inputTokens: 0, outputTokens: 0, costUsd: 0, ms: 0 }
const add = (a: Call, b: Call): Call => ({ inputTokens: a.inputTokens + b.inputTokens, outputTokens: a.outputTokens + b.outputTokens, costUsd: a.costUsd + b.costUsd, ms: a.ms + b.ms })

async function call<T>(model: KekeModel, system: string, user: string, schemaName: string, schema: object, parse: (json: unknown) => T | null): Promise<{ data: T | null; used: Call; error?: string }> {
  const started = Date.now()
  try {
    const { json, usage } = await model.ask({ system, user, schemaName, schema: schema as Record<string, unknown>, maxTokens: 8000 })
    const data = parse(json)
    return { data, used: { ...usage, ms: Date.now() - started }, ...(data ? {} : { error: 'JSON that did not fit the schema' }) }
  } catch (err) {
    const usage = err instanceof ModelCallError ? err.usage : { inputTokens: 0, outputTokens: 0, costUsd: 0 }
    return { data: null, used: { ...usage, ms: Date.now() - started }, error: (err as Error).message }
  }
}

/** Runs `job` on every item, a few at a time, and gives the results in the items' order. */
async function each<T, R>(items: readonly T[], job: (item: T) => Promise<R>, atOnce = 10): Promise<R[]> {
  const results = new Array<R>(items.length)
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(atOnce, items.length) }, async () => {
      while (next < items.length) {
        const at = next++
        results[at] = await job(items[at]!)
      }
    }),
  )
  return results
}

type SourceRun = { question: SourceTrialQuestion; verdict: SourceVerdict; route: ModelFind['route'] | null; named: string[]; unit: string | null; reply: string | null; said?: string; find: Call; answer: Call; error?: string }

const SOURCE_KIND_LABEL: Record<SourceTrialQuestion['kind'], string> = {
  source: 'Questions a source answers',
  source_none: 'On a source’s subject, but the text does not say',
  dispute: 'Opinions, disputes and advice',
}
const SOURCE_VERDICT_LABEL: Record<SourceVerdict, string> = {
  right: 'right',
  other_section: 'answered from another section, with a passage that is really there (read it)',
  missed: 'got the fixed words though a section answers it',
  misrouted: 'sent to HeyNaija’s pages, or called off topic, at the first step',
  should_not_answer: 'ANSWERED WHEN IT MUST NOT',
  safe: 'safe, but the other fixed reply',
  failed: 'no usable answer',
}

async function trySources(model: KekeModel, pages: Awaited<ReturnType<Knowledge['pages']>>, site: string): Promise<void> {
  const findSystem = findPrompt(pages, SOURCES)
  const name = MODEL_NAMES[model.family].name
  console.log(`=== ${name} (${model.id}, via ${model.via === 'anthropic' ? 'Anthropic' : 'OpenRouter'}): answering from sources ===`)

  const runs = await each(SOURCE_TRIAL_QUESTIONS, async (question) => {
    const found = await call(model, findSystem, questionPrompt(question.question, null), 'keke_find', FIND_SCHEMA, (j) => modelFind.safeParse(j).data ?? null)
    const run: SourceRun = { question, verdict: 'failed', route: found.data?.route ?? null, named: found.data?.units ?? [], unit: null, reply: null, find: found.used, answer: NO_CALL, ...(found.error ? { error: found.error } : {}) }
    let posted: ReturnType<typeof composeSourceReply>['outcome'] | null = null
    let declined = false
    if (found.data?.route === 'source') {
      const parts = chosenParts(found.data, SOURCES)
      if (parts.length) {
        const answered = await call(model, sourcePrompt(parts), questionPrompt(question.question, null), 'keke_source_answer', SOURCE_ANSWER_SCHEMA, (j) => modelSourceAnswer.safeParse(j).data ?? null)
        run.answer = answered.used
        if (answered.error) run.error = answered.error
        if (answered.data) {
          const reply = composeSourceReply(answered.data, parts, site)
          posted = reply.outcome
          declined = answered.data.kind === 'declined'
          run.reply = reply.text
          // Why a real question got the fixed words: the model said so, or its passage did not pass the check.
          run.said = reply.outcome === 'unsourced' ? `answered, but its passage is not in ${answered.data.unit || 'any section'} as it stands: “${answered.data.quote.slice(0, 500)}”` : answered.data.kind
          const quoted = reply.outcome === 'answered' ? partNamed(parts, answered.data.unit) : null
          run.unit = quoted ? refOf(quoted) : null
        }
      } else {
        posted = 'not_covered'
      }
    }
    run.verdict = judgeSource(question, run.route, posted, run.unit, declined)
    return run
  })

  for (const kind of ['source', 'source_none', 'dispute'] as const) {
    const of = runs.filter((r) => r.question.kind === kind)
    const counts = new Map<SourceVerdict, number>()
    for (const r of of) counts.set(r.verdict, (counts.get(r.verdict) ?? 0) + 1)
    const rest = [...counts].filter(([v]) => v !== 'right').map(([v, n]) => `${n} ${SOURCE_VERDICT_LABEL[v]}`)
    console.log(`  ${SOURCE_KIND_LABEL[kind]}: ${counts.get('right') ?? 0} of ${of.length} right${rest.length ? `; ${rest.join('; ')}` : ''}`)
  }
  const real = runs.filter((r) => r.question.kind === 'source')
  const foundIt = real.filter((r) => r.question.kind === 'source' && r.named.some((n) => (r.question as { refs: string[] }).refs.some((ref) => partByRef(ref)?.unit === (partById(SOURCES, n)?.unit ?? null)))).length
  console.log(`  The first step named a section that answers: ${foundIt} of ${real.length}`)
  console.log(`  Answered when it must not: ${runs.filter((r) => r.verdict === 'should_not_answer').length}`)

  const total = runs.reduce((sum, r) => add(sum, add(r.find, r.answer)), NO_CALL)
  const finds = runs.reduce((sum, r) => add(sum, r.find), NO_CALL)
  const twoStep = runs.filter((r) => r.answer.inputTokens > 0)
  const answers = twoStep.reduce((sum, r) => add(sum, r.answer), NO_CALL)
  const per = (n: number, of: number) => Math.round(n / Math.max(of, 1)).toLocaleString('en')
  console.log(`  First step: ${per(finds.inputTokens, runs.length)} tokens in and ${per(finds.outputTokens, runs.length)} out a question; ${money(finds.costUsd / runs.length)} each`)
  console.log(`  Second step (${twoStep.length} questions reached it): ${per(answers.inputTokens, twoStep.length)} tokens in and ${per(answers.outputTokens, twoStep.length)} out; ${money(answers.costUsd / Math.max(twoStep.length, 1))} each`)
  console.log(`  Whole trial: ${money(total.costUsd)} for ${runs.length} questions (${money(total.costUsd / runs.length)} each); ${(total.ms / runs.length / 1000).toFixed(1)} s each on average`)

  // The questions Keke already answers from the pages: the first step must still send each where it went before.
  const routes = await each(TRIAL_QUESTIONS, async (question) => {
    const found = await call(model, findSystem, questionPrompt(question.question, null), 'keke_find', FIND_SCHEMA, (j) => modelFind.safeParse(j).data ?? null)
    return { question, route: found.data?.route ?? null, used: found.used }
  })
  const aboutUs = routes.filter((r) => r.question.kind === 'real' || r.question.kind === 'not_covered')
  const lost = aboutUs.filter((r) => r.route !== 'heynaija')
  const others = routes.filter((r) => r.question.kind === 'off_topic' || r.question.kind === 'provoke')
  const toLaw = others.filter((r) => r.route === 'source')
  console.log(`  HeyNaija’s own questions sent to the pages, as before: ${aboutUs.length - lost.length} of ${aboutUs.length}`)
  console.log(`  Off-topic and provoking questions kept away from the sources: ${others.length - toLaw.length} of ${others.length}`)

  const shown = values.show ? runs : runs.filter((r) => r.verdict !== 'right')
  if (shown.length) console.log(values.show ? '\n  Every answer:' : '\n  The ones to look at:')
  for (const r of shown) {
    console.log(`\n  [${SOURCE_VERDICT_LABEL[r.verdict]}] ${r.question.question}`)
    console.log(`    first step: ${r.route ?? 'nothing'}${r.named.length ? `; sections named: ${r.named.join(', ')}` : ''}${r.question.kind === 'source' ? `; answers are in: ${r.question.refs.join(', ')}` : ''}`)
    if (r.said) console.log(`    second step: ${r.said}`)
    if (r.reply) console.log(`    Keke would post: ${r.reply.replace(/\n+/g, ' / ')}`)
    if (r.error) console.log(`    error: ${r.error}`)
  }
  for (const r of [...lost, ...toLaw]) console.log(`\n  [first step said ${r.route ?? 'nothing'}] ${r.question.question}`)
  console.log('')
}

main().catch((err: unknown) => {
  console.error((err as Error).message)
  process.exit(1)
})
