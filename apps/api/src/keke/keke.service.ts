import { type Db, KEKE_OUTCOMES, kekeBudgetAlerts, kekeUsage, posts } from '@heynaija/db'
import { HttpException, Inject, Injectable, Logger } from '@nestjs/common'
import { and, eq, gte, sql } from 'drizzle-orm'
import { FeatureFlags } from '../flags/feature-flags.js'
import { LinksService } from '../links/links.service.js'
import { type ConversationTake, ParentNotFoundError, PostsService, ReplyNotAllowedError } from '../posts/posts.service.js'
import { LIMITS, RateLimiter } from '../rate-limit.js'
import { DB } from '../tokens.js'
import type { z } from 'zod'
import { ANSWER_MAX, ANSWER_SCHEMA, composeReply, modelAnswer, questionPrompt, type ReplyOutcome, systemPrompt } from './answer.js'
import { composeThreadReply, CONVERSATION_TAKE, modelThreadAnswer, THREAD_PROMPT, THREAD_SCHEMA, type Thread, threadHint, threadNotCoveredText, threadOf, threadQuestion } from './conversation.js'
import { KEKE_ID } from './keke-ids.js'
import { chooseModels, KEKE_MODELS, type KekeModel, type KekeModels, MODEL_NAMES, ModelCallError, type ModelUsage } from './keke-model.js'
import { Knowledge, type KnowledgePage } from './knowledge.js'
import {
  chosenParts,
  composeSourceReply,
  declinedText,
  FIND_SCHEMA,
  FIND_WITH_THREAD_SCHEMA,
  findPrompt,
  modelFind,
  modelSourceAnswer,
  offTopicWithSourcesText,
  resultsText,
  SOURCE_ANSWER_SCHEMA,
  sourcePrompt,
} from './source-answer.js'
import { SOURCES, type Source, type SourceSummary, sourceById, summary, unitLink, unitWithNeighbours } from './sources.js'

/** Most replies Keke writes in one conversation, whoever asks. */
export const PER_CONVERSATION = 3

/** Room for the answer and the model's thinking, which on these models is billed as output. */
const MAX_TOKENS = 8000

export const KEKE_SETTINGS = Symbol('KEKE_SETTINGS')
export type KekeSettings = { siteUrl: string; monthlyBudgetUsd: number }

export const KEKE_ALERTS = Symbol('KEKE_ALERTS')
/** Tells the operators about Keke. Never throws. */
export interface KekeAlerts {
  budgetReached(spentUsd: number, budgetUsd: number): Promise<void>
}

export type Outcome = (typeof KEKE_OUTCOMES)[number]

/** What became of a mention. Every one but the first four is silence; `posted` says what was posted. */
export type AnswerResult =
  | { done: 'posted'; outcome: ReplyOutcome; replyId: string; model: string }
  | { done: 'gone' | 'already' | 'off' | 'not_allowed' | 'conversation_limit' | 'member_limit' | 'over_budget' | 'no_pages' | 'failed' }

/** This calendar month, UTC: where Keke's spending is counted from. */
const monthStart = sql`(date_trunc('month', now() at time zone 'utc') at time zone 'utc')`

/**
 * Keke's help desk (docs/adr/0030). A post that names @keke is queued by
 * PostsService; this reads it, decides whether Keke may and should answer, asks
 * the model, and posts the reply as Keke. Whenever it may not, or something
 * fails, Keke says nothing and the post is left as it is.
 */
@Injectable()
export class KekeService {
  private readonly log = new Logger('Keke')

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(PostsService) private readonly posts: PostsService,
    @Inject(FeatureFlags) private readonly flags: FeatureFlags,
    @Inject(RateLimiter) private readonly limits: RateLimiter,
    @Inject(LinksService) private readonly links: Pick<LinksService, 'request'>,
    @Inject(KEKE_MODELS) private readonly models: KekeModels,
    @Inject(Knowledge) private readonly knowledge: Pick<Knowledge, 'pages' | 'paths'>,
    @Inject(KEKE_SETTINGS) private readonly settings: KekeSettings,
    @Inject(KEKE_ALERTS) private readonly alerts: KekeAlerts,
  ) {}

  async answer(postId: string): Promise<AnswerResult> {
    const [post] = await this.db
      .select({ authorId: posts.authorId, text: posts.text, parentId: posts.replyParentId, rootId: posts.rootId, label: posts.moderatorLabel })
      .from(posts)
      .where(and(eq(posts.id, postId), sql`${posts.deletedAt} is null and ${posts.removedAt} is null and ${posts.gistId} is null`))
    if (!post || post.authorId === KEKE_ID) return { done: 'gone' }

    const [already] = await this.db
      .select({ id: posts.id })
      .from(posts)
      .where(and(eq(posts.authorId, KEKE_ID), eq(posts.replyParentId, postId)))
      .limit(1)
    if (already) return { done: 'already' }

    // Off for this member, or no model on this server: nothing at all happens.
    if (!(await this.flags.isEnabled('keke', post.authorId))) return { done: 'off' }
    const order = chooseModels(this.models, await this.flags.isEnabled('kekeDeepSeek', post.authorId))
    if (!order.length) return { done: 'off' }

    // What the site lets Keke do: see the post (no block either way, nothing it may not
    // see) and reply under it (the conversation's reply setting).
    const seen = await this.posts.post(KEKE_ID, postId)
    if (!seen?.viewerCanReply) return { done: 'not_allowed' }

    const [conversation] = await this.db.execute<{ n: number }>(sql`
      select count(*)::int as n from posts where author_id = ${KEKE_ID} and root_id = ${post.rootId ?? postId}`).then((r) => r.rows)
    if ((conversation?.n ?? 0) >= PER_CONVERSATION) return { done: 'conversation_limit' }

    if (await this.overBudget()) return { done: 'over_budget' }
    try {
      await this.limits.hit('kekeAsk', post.authorId)
    } catch (err) {
      if (err instanceof HttpException && err.getStatus() === 429) return { done: 'member_limit' }
      throw err
    }

    const pages = await this.knowledge.pages().catch(() => [])
    if (!pages.length) {
      this.log.warn(`no pages could be read, so Keke did not answer ${postId}`)
      return { done: 'no_pages' }
    }
    // While Keke may read the conversation, the post above is read by the same rules as
    // the rest of it, so one by a member under 18, say, is not sent even as context.
    const around = (await this.flags.isEnabled('kekeThreads', post.authorId))
      ? await this.posts.conversationAround(KEKE_ID, post.authorId, postId, CONVERSATION_TAKE)
      : null
    const thread = around ? threadOf(around, post.authorId) : null
    const parent = around
      ? (around.posts.find((p) => p.post.id === post.parentId)?.post ?? null)
      : post.parentId
        ? await this.posts.post(KEKE_ID, post.parentId)
        : null
    const shownParent = parent && !parent.deleted ? parent : null
    const question = questionPrompt(post.text, shownParent?.text ?? null, { post: post.label, parent: shownParent?.moderatorLabel?.kind })

    // With sources on, or a conversation to read, a first step says where the answer
    // would be found. A question about the law is then answered from the sections it
    // named, one about the conversation from its posts, and neither from the pages.
    const sources = await this.sourcesOn((flag) => this.flags.isEnabled(flag, post.authorId))
    if (sources.length || thread) {
      const found = await this.answerElsewhere(order, question, pages, sources, thread, postId)
      if (found) return found
    }

    const reply = await this.ask(order, { system: systemPrompt(pages), user: question, schemaName: 'keke_answer', schema: ANSWER_SCHEMA }, modelAnswer, postId, 'answer')
    if (reply === 'over_budget') return { done: 'over_budget' }
    if (!reply) return { done: 'failed' }
    const composed = composeReply(reply.data, pages, this.settings.siteUrl, sources.length || thread ? offTopicWithSourcesText(this.settings.siteUrl, sources, thread !== null) : undefined)
    await this.record(reply.model, reply.usage, composed.outcome, reply.started)
    return this.post(postId, composed, reply.model)
  }

  /** The sources that are on, asked flag by flag: `kekeSources` stands for them all, and each added since has one of its own. */
  private async sourcesOn(isOn: (flag: Source['flag']) => Promise<boolean>): Promise<Source[]> {
    if (!(await isOn('kekeSources'))) return []
    const on = await Promise.all(SOURCES.map((s) => s.flag === 'kekeSources' || isOn(s.flag)))
    return SOURCES.filter((_, i) => on[i])
  }

  /**
   * The two steps of an answer from a source (source-answer.ts) or from the
   * conversation itself (conversation.ts). Null when the question is one for
   * HeyNaija's own pages, or the first step gave nothing usable: the pages then
   * answer, as they did before sources.
   */
  private async answerElsewhere(order: KekeModel[], question: string, pages: KnowledgePage[], sources: Source[], thread: Thread | null, postId: string): Promise<AnswerResult | null> {
    const siteUrl = this.settings.siteUrl
    const found = await this.ask(
      order,
      {
        system: findPrompt(pages, sources, thread !== null),
        user: thread ? `${question}\n\n${threadHint(thread)}` : question,
        schemaName: 'keke_find',
        schema: thread ? FIND_WITH_THREAD_SCHEMA : FIND_SCHEMA,
      },
      modelFind,
      postId,
      'find',
    )
    if (found === 'over_budget') return { done: 'over_budget' }
    if (!found || found.data.route === 'heynaija') {
      if (found) await this.record(found.model, found.usage, 'routed', found.started, 'find')
      return null
    }
    // The first step judges by subject and sees little of the conversation, so under a
    // post its "off topic" is often wrong ("any answer for this question?"). The second
    // step can read the posts, and answers from them or says that they do not say.
    const inThread = found.data.route === 'thread' || (found.data.route === 'off_topic' && Boolean(thread?.posts.length))
    if (inThread && thread) {
      await this.record(found.model, found.usage, 'routed', found.started, 'find')
      return this.answerFromThread(order, question, thread, sources, found.model, postId)
    }
    if (found.data.route !== 'source') {
      // The question ends here, with our own words: this call is the answer's record.
      await this.record(found.model, found.usage, 'off_topic', found.started)
      const text =
        found.data.route === 'declined'
          ? declinedText(siteUrl, sources, thread !== null)
          : found.data.route === 'results' && thread
            ? resultsText(siteUrl, pages.some((p) => p.path === '/election'))
            : offTopicWithSourcesText(siteUrl, sources, thread !== null)
      return this.post(postId, { text, outcome: 'off_topic' }, found.model)
    }
    await this.record(found.model, found.usage, 'routed', found.started, 'find')
    const parts = chosenParts(found.data, sources)
    const answer = parts.length
      ? await this.ask(order, { system: sourcePrompt(parts), user: question, schemaName: 'keke_source_answer', schema: SOURCE_ANSWER_SCHEMA }, modelSourceAnswer, postId, 'answer')
      : null
    if (answer === 'over_budget') return { done: 'over_budget' }
    if (!answer && parts.length) return { done: 'failed' }
    // No section it named exists: nothing to read, so the sources do not answer.
    const composed = composeSourceReply(answer?.data ?? { kind: 'not_covered', answer: '', unit: '', quote: '' }, parts, siteUrl)
    if (answer) await this.record(answer.model, answer.usage, composed.outcome, answer.started)
    return this.post(postId, composed, answer?.model ?? found.model)
  }

  /** The second step for a question about the conversation: answered from its posts alone. */
  private async answerFromThread(order: KekeModel[], question: string, thread: Thread, sources: Source[], finder: KekeModel, postId: string): Promise<AnswerResult> {
    const siteUrl = this.settings.siteUrl
    // Nothing above it that may be read: our own words, with no second call.
    if (!thread.posts.length) return this.post(postId, { text: threadNotCoveredText(siteUrl), outcome: 'not_covered' }, finder)
    const answer = await this.ask(order, { system: THREAD_PROMPT, user: threadQuestion(thread, question), schemaName: 'keke_thread_answer', schema: THREAD_SCHEMA }, modelThreadAnswer, postId, 'answer')
    if (answer === 'over_budget') return { done: 'over_budget' }
    if (!answer) return { done: 'failed' }
    const composed = composeThreadReply(answer.data, thread, question, siteUrl, declinedText(siteUrl, sources, true))
    await this.record(answer.model, answer.usage, composed.outcome, answer.started)
    return this.post(postId, composed, answer.model, false)
  }

  /**
   * Asks each model in turn until one gives JSON that fits. A call that fails is
   * recorded here; the one that answers is the caller's to record, with what
   * became of it. The cap is checked before every call but the first, which the
   * caller has checked.
   */
  private async ask<T>(
    order: KekeModel[],
    request: { system: string; user: string; schemaName: string; schema: object },
    shape: z.ZodType<T>,
    postId: string,
    job: 'answer' | 'find',
  ): Promise<{ data: T; model: KekeModel; usage: ModelUsage; started: number } | 'over_budget' | null> {
    for (const [i, model] of order.entries()) {
      if (i > 0 && (await this.overBudget())) return 'over_budget'
      const started = Date.now()
      try {
        const { json, usage } = await model.ask({ ...request, schema: request.schema as Record<string, unknown>, maxTokens: MAX_TOKENS })
        const parsed = shape.safeParse(json)
        if (!parsed.success) throw new ModelCallError('failed', 'the JSON did not fit the schema', usage)
        return { data: parsed.data, model, usage, started }
      } catch (err) {
        const failure = err instanceof ModelCallError ? err : new ModelCallError('failed', (err as Error).message)
        await this.record(model, failure.usage, failure.reason, started, job)
        this.log.warn(`${model.id} via ${model.via} gave no answer for ${postId} (${request.schemaName}): ${failure.message}`)
      }
    }
    return null
  }

  /** Posts Keke's reply under the post that asked, with a card for its link unless that is to a post beside it. */
  private async post(postId: string, reply: { text: string; outcome: ReplyOutcome }, model: KekeModel, card = true): Promise<AnswerResult> {
    try {
      const { id, linkUrl } = await this.posts.create(KEKE_ID, reply.text, { replyTo: postId })
      if (card && linkUrl && (await this.flags.isEnabled('linkPreviews', KEKE_ID))) await this.links.request(linkUrl)
      return { done: 'posted', outcome: reply.outcome, replyId: id, model: model.id }
    } catch (err) {
      // The post went, or its conversation closed to Keke, while the model was thinking.
      if (err instanceof ParentNotFoundError || err instanceof ReplyNotAllowedError) return { done: 'not_allowed' }
      throw err
    }
  }

  /** One call to a model, for the cap and /mod: no member, post or text. */
  async record(model: KekeModel, usage: ModelUsage, outcome: Outcome, started: number, job: 'answer' | 'news' | 'find' = 'answer'): Promise<void> {
    await this.db.insert(kekeUsage).values({
      job,
      model: model.id,
      via: model.via,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      costUsd: usage.costUsd,
      outcome,
      ms: Date.now() - started,
    })
  }

  /** What Keke's model has cost this calendar month (UTC), in dollars. */
  async spentThisMonth(): Promise<number> {
    const [row] = await this.db
      .select({ spent: sql<number>`coalesce(sum(${kekeUsage.costUsd}), 0)::float8` })
      .from(kekeUsage)
      .where(gte(kekeUsage.createdAt, monthStart))
    return row?.spent ?? 0
  }

  /** At or past the month's cap. The first time in a month, the operators are emailed. */
  async overBudget(): Promise<boolean> {
    const spent = await this.spentThisMonth()
    if (spent < this.settings.monthlyBudgetUsd) return false
    const first = await this.db
      .insert(kekeBudgetAlerts)
      .values({ month: sql`(date_trunc('month', now() at time zone 'utc'))::date` })
      .onConflictDoNothing()
      .returning({ month: kekeBudgetAlerts.month })
    if (first.length) await this.alerts.budgetReached(spent, this.settings.monthlyBudgetUsd)
    return true
  }

  /** Which guide pages are open just now: the website shows a guide only while its flag is on. */
  async guides(): Promise<{ election: boolean }> {
    return { election: (await this.knowledge.paths()).includes('/election') }
  }

  /** The sources Keke quotes from, each while it is on for anyone: the public pages under /sources show these. */
  async sources(): Promise<SourceSummary[]> {
    return (await this.sourcesForAnyone()).map(summary)
  }

  private sourcesForAnyone = () => this.sourcesOn((flag) => this.flags.onForAnyone(flag))

  /** One source's contents, or one of its sections with the ones either side. Null while that source is off, or for one that is not there. */
  async source(id: string) {
    const source = sourceById(await this.sourcesForAnyone(), id)
    return source ? { ...summary(source), contents: source.units.map(unitLink) } : null
  }

  async sourceUnit(id: string, slug: string) {
    const source = sourceById(await this.sourcesForAnyone(), id)
    const found = source ? unitWithNeighbours(source, slug) : null
    return source && found ? { source: summary(source), ...found } : null
  }

  /** Whether Keke can answer at all on this server, and who handles a question: for /about/keke and /privacy. */
  async about(): Promise<KekeAbout> {
    const configured = Boolean(this.models.haiku || this.models.deepseek)
    const [everyone, anyone, deepSeekForAll, deepSeekForAny, threads] = await Promise.all([
      this.flags.isEnabled('keke', null),
      this.flags.onForAnyone('keke'),
      this.flags.isEnabled('kekeDeepSeek', null),
      this.flags.onForAnyone('kekeDeepSeek'),
      this.flags.onForAnyone('kekeThreads'),
    ])
    const models = (['haiku', 'deepseek'] as const).flatMap((family) => {
      const model = this.models[family]
      return model ? [{ family, ...MODEL_NAMES[family], via: model.via }] : []
    })
    return {
      live: configured && everyone,
      inUse: configured && anyone,
      models,
      firstChoice: chooseModels(this.models, deepSeekForAll)[0]?.family ?? null,
      trial: Boolean(this.models.haiku && this.models.deepseek) && deepSeekForAny && !deepSeekForAll,
      pages: await this.knowledge.paths(),
      sources: await this.sources(),
      conversation: threads ? CONVERSATION_TAKE : null,
      answerMax: ANSWER_MAX,
      perHour: LIMITS.kekeAsk[0]!.max,
      perDay: LIMITS.kekeAsk[1]!.max,
      perConversation: PER_CONVERSATION,
    }
  }

  /** This month's numbers for /mod: by model, how each question went and what it cost. */
  async month(): Promise<KekeMonth> {
    const rows = await this.db
      .select({
        model: kekeUsage.model,
        via: kekeUsage.via,
        outcome: kekeUsage.outcome,
        calls: sql<number>`count(*)::int`,
        costUsd: sql<number>`coalesce(sum(${kekeUsage.costUsd}), 0)::float8`,
      })
      .from(kekeUsage)
      .where(and(eq(kekeUsage.job, 'answer'), gte(kekeUsage.createdAt, monthStart)))
      .groupBy(kekeUsage.model, kekeUsage.via, kekeUsage.outcome)
    const byModel = new Map<string, KekeMonth['models'][number]>()
    for (const row of rows) {
      const key = `${row.model} ${row.via}`
      const entry = byModel.get(key) ?? { model: row.model, name: modelName(row.model), via: row.via, calls: 0, costUsd: 0, outcomes: {} }
      entry.calls += row.calls
      entry.costUsd += row.costUsd
      entry.outcomes[row.outcome] = (entry.outcomes[row.outcome] ?? 0) + row.calls
      byModel.set(key, entry)
    }
    const spentUsd = await this.spentThisMonth()
    return {
      month: new Date().toISOString().slice(0, 7),
      budgetUsd: this.settings.monthlyBudgetUsd,
      spentUsd,
      stopped: spentUsd >= this.settings.monthlyBudgetUsd,
      models: [...byModel.values()].sort((a, b) => b.calls - a.calls),
    }
  }
}

export type KekeAbout = {
  /** On for everyone, with a model: Keke answers anyone who asks. */
  live: boolean
  /** On for anyone at all, a list included: someone's questions are being sent to a model. */
  inUse: boolean
  /** The models this server can use, and who each question is sent to. */
  models: { family: 'haiku' | 'deepseek'; name: string; maker: string; via: 'anthropic' | 'openrouter' }[]
  /** Which model answers a member nobody listed. */
  firstChoice: 'haiku' | 'deepseek' | null
  /** Some members' questions go to DeepSeek and everyone else's to Haiku, to compare them. */
  trial: boolean
  pages: readonly string[]
  /** The documents Keke quotes from, section by section. Empty while that is off. */
  sources: SourceSummary[]
  /** How much of the conversation Keke reads when it is mentioned in one. Null while that is off for everyone. */
  conversation: ConversationTake | null
  answerMax: number
  perHour: number
  perDay: number
  perConversation: number
}

export type KekeMonth = {
  /** YYYY-MM, UTC. */
  month: string
  budgetUsd: number
  spentUsd: number
  /** At the cap: Keke is not answering until next month. */
  stopped: boolean
  models: { model: string; name: string; via: string; calls: number; costUsd: number; outcomes: Partial<Record<Outcome, number>> }[]
}

/** A model's ID as recorded, by the name members know it by; an ID it does not know stays as it is. */
const modelName = (id: string): string =>
  /haiku/i.test(id) ? MODEL_NAMES.haiku.name : /deepseek/i.test(id) ? MODEL_NAMES.deepseek.name : id
