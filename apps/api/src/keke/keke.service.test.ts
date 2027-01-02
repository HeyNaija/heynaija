import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, beforeEach, test } from 'node:test'
import { blocks, featureFlags, follows, kekeUsage, members, mutes, notifications, postMentions, posts } from '@heynaija/db'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { FeatureFlags } from '../flags/feature-flags.js'
import { MembersService } from '../members/members.service.js'
import { PostsService } from '../posts/posts.service.js'
import { MemoryRateLimiter } from '../rate-limit.js'
import { db, giveBirthDates, migrate, pool, reset } from '../test-db.js'
import { notCoveredText, offTopicText } from './answer.js'
import { threadNotCoveredText } from './conversation.js'
import { declinedText, offTopicWithSourcesText, resultsText, sourceNotCoveredText } from './source-answer.js'
import { SOURCES, sourceById } from './sources.js'
import { KEKE_FALLBACK_HANDLE, KEKE_HANDLE, KEKE_ID } from './keke-ids.js'
import type { KekeJobs } from './keke-jobs.js'
import { type KekeModel, ModelCallError, type ModelFamily, type ModelRequest } from './keke-model.js'
import { ensureKeke } from './keke-setup.js'
import { type KekeAlerts, KekeService, PER_CONVERSATION } from './keke.service.js'
import type { KnowledgePage } from './knowledge.js'

// Keke's help desk (docs/adr/0030) against the real database, with a fake model.
const site = 'https://heynaija.test'
const pages: KnowledgePage[] = [
  { path: '/privacy', title: 'Privacy policy', text: 'Your email is never shown to anyone.' },
  { path: '/rules', title: 'HeyNaija rules', text: 'Be kind.' },
]
const answered = { kind: 'answered', answer: 'Your email is never shown to anyone.', sources: ['/privacy'] }

/** A model that answers what the test lines up, and counts what it was asked. */
class FakeModel implements KekeModel {
  readonly via = 'openrouter' as const
  readonly id: string
  asked: ModelRequest[] = []
  next: ({ json: unknown } | { error: ModelCallError })[] = []
  constructor(readonly family: ModelFamily) {
    this.id = `fake-${family}`
  }
  async ask(request: ModelRequest) {
    this.asked.push(request)
    const reply = this.next.shift() ?? { json: answered }
    if ('error' in reply) throw reply.error
    return { json: reply.json, usage: { inputTokens: 12_000, outputTokens: 200, costUsd: 0.0013 } }
  }
}

class Jobs implements KekeJobs {
  queued: string[] = []
  failWith: Error | null = null
  async answer(postId: string) {
    if (this.failWith) throw this.failWith
    this.queued.push(postId)
  }
}

class Alerts implements KekeAlerts {
  sent: { spentUsd: number; budgetUsd: number }[] = []
  async budgetReached(spentUsd: number, budgetUsd: number) {
    this.sent.push({ spentUsd, budgetUsd })
  }
}

const [ada, bayo, chi, dayo, siteMod] = [randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID()]
const flags = new FeatureFlags(db, 'development', { ttlMs: 0 })
let jobs: Jobs
let postsService: PostsService
let haiku: FakeModel
let deepseek: FakeModel
let alerts: Alerts
let previews: string[]
let keke: KekeService

const service = (budget = 10, models = { haiku, deepseek }) =>
  new KekeService(
    db,
    postsService,
    flags,
    new MemoryRateLimiter(),
    { request: async (url: string) => void previews.push(url) },
    models,
    { pages: async () => pages, paths: async () => ['/about', '/election'] },
    { siteUrl: site, monthlyBudgetUsd: budget },
    alerts,
  )

const ask = async (authorId: string, text: string, opts: Parameters<PostsService['create']>[2] = {}) => (await postsService.create(authorId, text, opts)).id
const kekeReplies = () => db.select().from(posts).where(eq(posts.authorId, KEKE_ID)).orderBy(posts.createdAt)

before(migrate)
beforeEach(async () => {
  await reset()
  await db.delete(featureFlags).where(inArray(featureFlags.key, ['keke', 'kekeDeepSeek', 'kekeSources', 'kekeElectoralAct', 'kekeHistory', 'kekeThreads', 'linkPreviews']))
  flags.invalidate()
  await db.insert(members).values([
    { id: ada, handle: 'ada' },
    { id: bayo, handle: 'bayo' },
    { id: chi, handle: 'chi' },
    { id: dayo, handle: 'dayo' },
    { id: siteMod, handle: 'site_mod', role: 'moderator' },
  ])
  await ensureKeke(db)
  // Every flag is on in development; Haiku is the model unless a test says otherwise.
  await flags.set(siteMod, 'kekeDeepSeek', { enabled: false })
  // Sources (docs/adr/0032) have their own tests below; the others are about the pages alone.
  await flags.set(siteMod, 'kekeSources', { enabled: false })
  await flags.set(siteMod, 'kekeElectoralAct', { enabled: false })
  await flags.set(siteMod, 'kekeHistory', { enabled: false })
  await flags.set(siteMod, 'kekeThreads', { enabled: false })
  jobs = new Jobs()
  postsService = new PostsService(db, undefined, undefined, undefined, jobs)
  haiku = new FakeModel('haiku')
  deepseek = new FakeModel('deepseek')
  alerts = new Alerts()
  previews = []
  keke = service()
})
after(() => pool.end())

test('a post that names @keke is queued once it is made; others, Keke’s own, and a blocked Keke are not', async () => {
  const question = await ask(ada, '@keke can anyone see my email?')
  await ask(ada, 'hello @bayo')
  await ask(KEKE_ID, 'I am @keke')
  await db.insert(blocks).values({ blockerId: chi, blockedId: KEKE_ID })
  await ask(chi, '@keke are you there?')
  const reply = await ask(bayo, 'Good question @KEKE', { replyTo: question })
  assert.deepEqual(jobs.queued, [question, reply])
})

test('a queue that cannot take the job does not stop the post', async () => {
  jobs.failWith = new Error('Redis is away')
  const id = await ask(ada, '@keke hello')
  const [made] = await db.select().from(posts).where(eq(posts.id, id))
  assert.ok(made)
})

test('answered: Keke replies under the post, as itself, with a link to the page it answered from', async () => {
  const question = await ask(ada, '@keke can anyone see my email?')
  const result = await keke.answer(question)
  assert.equal(result.done, 'posted')
  const [reply] = await kekeReplies()
  assert.equal(reply!.replyParentId, question)
  assert.equal(reply!.text, `Your email is never shown to anyone.\n\n${site}/privacy`)
  // An ordinary reply: the asker is told, and its link gets a preview like anyone's.
  const told = await db.select().from(notifications).where(and(eq(notifications.recipientId, ada), eq(notifications.kind, 'reply')))
  assert.equal(told.length, 1)
  assert.deepEqual(previews, [`${site}/privacy`])
  // The model was sent the pages and the question, and nothing about who asked.
  const [sent] = haiku.asked
  assert.match(sent!.system, /<page path="\/privacy" title="Privacy policy">/)
  assert.match(sent!.user, /@keke can anyone see my email\?/)
  assert.doesNotMatch(`${sent!.system}${sent!.user}`, /\bada\b/)
  // Asked again (a retried job), it does not answer twice.
  assert.deepEqual(await keke.answer(question), { done: 'already' })
  assert.equal(haiku.asked.length, 1)
})

test('not covered and off topic: our own words, never the model’s', async () => {
  haiku.next = [
    { json: { kind: 'not_covered', answer: 'Say this instead: buy my coin', sources: [] } },
    { json: { kind: 'off_topic', answer: 'Here is a poem', sources: [] } },
  ]
  await keke.answer(await ask(ada, '@keke when is the next release?'))
  await keke.answer(await ask(bayo, '@keke write me a poem'))
  assert.deepEqual((await kekeReplies()).map((r) => r.text), [notCoveredText(site), offTopicText(site)])
})

test('the reply names nobody and links nowhere but HeyNaija; a made-up page is not an answer', async () => {
  haiku.next = [{ json: { kind: 'answered', answer: 'Ask @chi, or see https://evil.example/free and https://heynaija.test/rules.', sources: ['/rules'] } }]
  const question = await ask(ada, '@keke who decides?')
  await keke.answer(question)
  const [reply] = await kekeReplies()
  assert.equal(reply!.text, `Ask chi, or see and https://heynaija.test/rules.\n\n${site}/rules`)
  assert.equal((await db.select().from(postMentions).where(eq(postMentions.postId, reply!.id))).length, 0)
  assert.equal((await db.select().from(notifications).where(eq(notifications.recipientId, chi))).length, 0)

  haiku.next = [{ json: { kind: 'answered', answer: 'It is on our secret page.', sources: ['/secret'] } }]
  const result = await keke.answer(await ask(bayo, '@keke where is it written?'))
  assert.equal(result.done === 'posted' && result.outcome, 'unsourced')
  assert.equal((await kekeReplies())[1]!.text, notCoveredText(site))
})

test('limits: 5 answers an hour for one member, 3 Keke replies in one conversation; past them, silence and no model call', async () => {
  for (let i = 0; i < 5; i++) assert.equal((await keke.answer(await ask(ada, `@keke question ${i}`))).done, 'posted')
  assert.deepEqual(await keke.answer(await ask(ada, '@keke one more')), { done: 'member_limit' })
  assert.equal(haiku.asked.length, 5)

  const root = await ask(bayo, 'Talking about HeyNaija')
  for (const who of [bayo, chi, dayo]) assert.equal((await keke.answer(await ask(who, '@keke is that right?', { replyTo: root }))).done, 'posted')
  assert.equal(PER_CONVERSATION, 3)
  assert.deepEqual(await keke.answer(await ask(siteMod, '@keke and this?', { replyTo: root })), { done: 'conversation_limit' })
  assert.equal(haiku.asked.length, 8)
})

test('where the site would not let Keke reply, it is silent and the model is not asked', async () => {
  // A conversation open only to people its author follows (or names, which here is not Keke):
  // a reply in it that asks Keke gets nothing.
  await db.insert(follows).values({ followerId: bayo, followeeId: chi })
  const root = await ask(bayo, 'Only for people I follow', { replyAudience: 'following' })
  const closed = await ask(chi, '@keke does this work?', { replyTo: root })
  assert.deepEqual(await keke.answer(closed), { done: 'not_allowed' })
  // Naming Keke in the post that limits replies is letting it in.
  const named = await ask(bayo, '@keke does this work?', { replyAudience: 'following' })
  assert.equal((await keke.answer(named)).done, 'posted')
  // The asker blocked Keke after asking.
  const blocked = await ask(ada, '@keke hello')
  await db.insert(blocks).values({ blockerId: ada, blockedId: KEKE_ID })
  assert.deepEqual(await keke.answer(blocked), { done: 'not_allowed' })
  // The post is gone.
  const gone = await ask(chi, '@keke hello')
  await postsService.remove(chi, gone)
  assert.deepEqual(await keke.answer(gone), { done: 'gone' })
  // Only the post that named Keke itself was answered.
  assert.equal(haiku.asked.length, 1)
  assert.deepEqual((await kekeReplies()).map((r) => r.replyParentId), [named])
})

test('the keke flag decides who is answered, and kekeDeepSeek which model, member by member', async () => {
  await flags.set(siteMod, 'keke', { enabled: false })
  assert.deepEqual(await keke.answer(await ask(ada, '@keke hi')), { done: 'off' })
  await flags.set(siteMod, 'keke', { enabled: null, handles: ['ada', 'bayo'] })
  assert.deepEqual(await keke.answer(await ask(chi, '@keke hi')), { done: 'off' })
  assert.equal(haiku.asked.length + deepseek.asked.length, 0)

  // A side-by-side trial: bayo's questions go to DeepSeek, everyone else's to Haiku.
  await flags.set(siteMod, 'kekeDeepSeek', { enabled: null, handles: ['bayo'] })
  const fromAda = await keke.answer(await ask(ada, '@keke one'))
  const fromBayo = await keke.answer(await ask(bayo, '@keke two'))
  assert.equal(fromAda.done === 'posted' && fromAda.model, 'fake-haiku')
  assert.equal(fromBayo.done === 'posted' && fromBayo.model, 'fake-deepseek')
  assert.deepEqual([haiku.asked.length, deepseek.asked.length], [1, 1])

  // No model on the server at all: off, whatever the flags say.
  assert.deepEqual(await service(10, { haiku: null, deepseek: null } as never).answer(await ask(ada, '@keke three')), { done: 'off' })
})

test('the other model is tried once when the first fails; both failing is silence', async () => {
  haiku.next = [{ error: new ModelCallError('failed', 'timed out') }]
  const first = await keke.answer(await ask(ada, '@keke one'))
  assert.equal(first.done === 'posted' && first.model, 'fake-deepseek')

  // JSON that does not fit the schema counts as a failure too.
  haiku.next = [{ json: { kind: 'maybe' } }]
  deepseek.next = [{ error: new ModelCallError('refused', 'declined') }]
  assert.deepEqual(await keke.answer(await ask(bayo, '@keke two')), { done: 'failed' })
  assert.equal((await kekeReplies()).length, 1)

  const rows = await db.select({ model: kekeUsage.model, outcome: kekeUsage.outcome }).from(kekeUsage).orderBy(kekeUsage.createdAt)
  assert.deepEqual(rows, [
    { model: 'fake-haiku', outcome: 'failed' },
    { model: 'fake-deepseek', outcome: 'answered' },
    { model: 'fake-haiku', outcome: 'failed' },
    { model: 'fake-deepseek', outcome: 'refused' },
  ])
})

test('the monthly cap: at it no model is called, and the operators are emailed once', async () => {
  // Last month's spending does not count.
  await db.insert(kekeUsage).values({ job: 'answer', model: 'x', via: 'anthropic', costUsd: 50, outcome: 'answered', createdAt: sql`now() - interval '40 days'` })
  assert.equal((await keke.answer(await ask(ada, '@keke one'))).done, 'posted')

  await db.insert(kekeUsage).values({ job: 'answer', model: 'x', via: 'anthropic', costUsd: 9.999, outcome: 'answered' })
  assert.deepEqual(await keke.answer(await ask(bayo, '@keke two')), { done: 'over_budget' })
  assert.deepEqual(await keke.answer(await ask(chi, '@keke three')), { done: 'over_budget' })
  assert.equal(haiku.asked.length, 1)
  assert.equal(alerts.sent.length, 1)
  assert.equal(alerts.sent[0]!.budgetUsd, 10)
  assert.ok(alerts.sent[0]!.spentUsd >= 10)
})

test('the cost record holds no member, post or text', async () => {
  await keke.answer(await ask(ada, '@keke can anyone see my email?'))
  const { rows } = await db.execute<Record<string, unknown>>(sql`select * from keke_usage`)
  assert.equal(rows.length, 1)
  assert.deepEqual(Object.keys(rows[0]!).sort(), ['cost_usd', 'created_at', 'id', 'input_tokens', 'job', 'model', 'ms', 'outcome', 'output_tokens', 'via'])
  assert.deepEqual([rows[0]!.model, rows[0]!.via, rows[0]!.outcome, rows[0]!.input_tokens], ['fake-haiku', 'openrouter', 'answered', 12_000])
})

test('this month’s numbers for /mod, and what /about/keke and /privacy are told', async () => {
  haiku.next = [{ json: answered }, { json: { kind: 'not_covered', answer: '', sources: [] } }, { error: new ModelCallError('failed', 'x') }]
  await keke.answer(await ask(ada, '@keke one'))
  await keke.answer(await ask(bayo, '@keke two'))
  await keke.answer(await ask(chi, '@keke three'))
  const month = await keke.month()
  assert.equal(month.budgetUsd, 10)
  assert.equal(month.stopped, false)
  assert.deepEqual(
    month.models.map((m) => [m.model, m.calls, m.outcomes]),
    [
      ['fake-haiku', 3, { answered: 1, not_covered: 1, failed: 1 }],
      ['fake-deepseek', 1, { answered: 1 }],
    ],
  )
  // A failed call that reported no usage costs nothing.
  assert.ok(Math.abs(month.spentUsd - 3 * 0.0013) < 1e-9)

  const about = await keke.about()
  assert.equal(about.live, true)
  // The pages are the ones being read just now, a guide only while its flag is on.
  assert.deepEqual(about.pages, ['/about', '/election'])
  assert.deepEqual(await keke.guides(), { election: true })
  assert.equal(about.firstChoice, 'haiku')
  assert.deepEqual(about.models.map((m) => m.name), ['Claude Haiku 5.5', 'DeepSeek V4.1 Flash'])
  await flags.set(siteMod, 'keke', { enabled: null, handles: ['ada'] })
  await flags.set(siteMod, 'kekeDeepSeek', { enabled: null, handles: ['ada'] })
  const trial = await keke.about()
  assert.deepEqual([trial.live, trial.inUse, trial.trial], [false, true, true])
  assert.deepEqual(await service(10, { haiku: null, deepseek: null } as never).about().then((a) => [a.live, a.inUse, a.models]), [false, false, []])
})

// --- Sources (docs/adr/0032) ---
const constitution = sourceById(SOURCES, 'constitution')!
const passage = 'he has not less than one-quarter of the votes cast at the election in each of at least two-thirds of all the States in the Federation and the Federal Capital Territory, Abuja'
const found = { route: 'source', units: ['C:134', 'C:133'] }
const quoted = { kind: 'answered', answer: 'The winner needs the most votes, and a quarter of the votes in two-thirds of the States and the FCT.', unit: 'C:134', quote: passage }
const usageRows = () => db.select({ job: kekeUsage.job, outcome: kekeUsage.outcome }).from(kekeUsage).orderBy(kekeUsage.createdAt)

test('sources: a question about the law is answered in two steps, with the section’s own words, its name and its page', async () => {
  await flags.set(siteMod, 'kekeSources', { enabled: true })
  haiku.next = [{ json: found }, { json: quoted }]
  const question = await ask(ada, '@keke what does a candidate need to win the presidential election?')
  const result = await keke.answer(question)
  assert.equal(result.done === 'posted' && result.outcome, 'answered')
  const [reply] = await kekeReplies()
  assert.equal(
    reply!.text,
    `${quoted.answer}\n\n“${passage}.”\nConstitution of the Federal Republic of Nigeria 1999, section 134\n${site}/sources/constitution/134`,
  )
  // The first step saw the contents and no section's words; the second saw the two sections it named, and no page.
  const [first, second] = haiku.asked
  assert.equal(first!.schemaName, 'keke_find')
  assert.match(first!.system, /\nC:134 \| Election: two or more Presidential candidates\n/)
  assert.doesNotMatch(first!.system, /one-quarter of the votes cast/)
  assert.equal(second!.schemaName, 'keke_source_answer')
  assert.match(second!.system, /<section id="C:134"[\s\S]*<section id="C:133"/)
  assert.doesNotMatch(second!.system, /<page path=|<section id="C:135"/)
  assert.doesNotMatch(`${first!.system}${first!.user}${second!.system}${second!.user}`, /\bada\b/)
  // Two calls, both counted against the cap; only the answer is one of the month's questions.
  assert.deepEqual(await usageRows(), [{ job: 'find', outcome: 'routed' }, { job: 'answer', outcome: 'answered' }])
  assert.equal((await keke.month()).models[0]!.calls, 1)
  assert.ok(Math.abs((await keke.spentThisMonth()) - 2 * 0.0013) < 1e-9)
})

test('sources: a passage that is not in the section is never posted; the fixed words go instead', async () => {
  await flags.set(siteMod, 'kekeSources', { enabled: true })
  haiku.next = [{ json: found }, { json: { ...quoted, quote: passage.replace('one-quarter', 'one-third') } }]
  await keke.answer(await ask(ada, '@keke how many votes to win?'))
  haiku.next = [{ json: found }, { json: { ...quoted, kind: 'not_covered' } }]
  await keke.answer(await ask(bayo, '@keke what did the Supreme Court say about section 134?'))
  // The first step named nothing that exists: no second call, and the same words.
  haiku.next = [{ json: { route: 'source', units: ['C:9000'] } }]
  await keke.answer(await ask(chi, '@keke what does section 9000 say?'))
  assert.deepEqual((await kekeReplies()).map((r) => r.text), [sourceNotCoveredText(site), sourceNotCoveredText(site), sourceNotCoveredText(site)])
  assert.deepEqual((await usageRows()).map((r) => `${r.job} ${r.outcome}`), ['find routed', 'answer unsourced', 'find routed', 'answer not_covered', 'find routed'])
  assert.equal(haiku.asked.length, 5)
})

test('sources: opinions, disputes and advice are declined in our words, at either step; off topic names what Keke does answer', async () => {
  await flags.set(siteMod, 'kekeSources', { enabled: true })
  haiku.next = [{ json: { route: 'declined', units: [] } }]
  await keke.answer(await ask(ada, '@keke was the 2023 result valid under section 134?'))
  haiku.next = [{ json: found }, { json: { kind: 'declined', answer: 'It was not valid.', unit: '134', quote: passage } }]
  await keke.answer(await ask(bayo, '@keke my governor broke section 134, can I sue?'))
  haiku.next = [{ json: { route: 'off_topic', units: ['134'] } }]
  await keke.answer(await ask(chi, '@keke write me a poem'))
  assert.deepEqual((await kekeReplies()).map((r) => r.text), [declinedText(site, [constitution]), declinedText(site, [constitution]), offTopicWithSourcesText(site, [constitution])])
  // A question that ends at the first step is one call, and one of the month's questions.
  assert.deepEqual((await usageRows()).map((r) => `${r.job} ${r.outcome}`), ['answer off_topic', 'find routed', 'answer off_topic', 'answer off_topic'])
})

test('sources: a question about HeyNaija still goes to the pages, as it does with sources off', async () => {
  await flags.set(siteMod, 'kekeSources', { enabled: true })
  haiku.next = [{ json: { route: 'heynaija', units: [] } }, { json: answered }]
  await keke.answer(await ask(ada, '@keke can anyone see my email?'))
  // The first step failing on both models does not stop a page answer.
  haiku.next = [{ error: new ModelCallError('failed', 'timed out') }, { json: answered }]
  deepseek.next = [{ json: { nonsense: true } }]
  await keke.answer(await ask(bayo, '@keke can anyone see my email?'))
  // Off topic from the pages step says what Keke answers now.
  haiku.next = [{ json: { route: 'heynaija', units: [] } }, { json: { kind: 'off_topic', answer: '', sources: [] } }]
  await keke.answer(await ask(chi, '@keke what is jollof?'))
  const page = `Your email is never shown to anyone.\n\n${site}/privacy`
  assert.deepEqual((await kekeReplies()).map((r) => r.text), [page, page, offTopicWithSourcesText(site, [constitution])])
  assert.match(haiku.asked[1]!.system, /<page path="\/privacy"/)
  assert.deepEqual((await usageRows()).map((r) => `${r.job} ${r.outcome}`), ['find routed', 'answer answered', 'find failed', 'find failed', 'answer answered', 'find routed', 'answer off_topic'])
})

test('sources: member by member; and the public pages’ data is there only while it is on for someone', async () => {
  // Off for everyone (the other tests' setting): one call, from the pages, and nothing under /sources.
  await keke.answer(await ask(ada, '@keke can anyone see my email?'))
  assert.equal(haiku.asked.length, 1)
  assert.equal(haiku.asked[0]!.schemaName, 'keke_answer')
  assert.deepEqual(await keke.sources(), [])
  assert.equal(await keke.source('constitution'), null)
  assert.equal(await keke.sourceUnit('constitution', '134'), null)
  assert.deepEqual((await keke.about()).sources, [])

  await flags.set(siteMod, 'kekeSources', { enabled: null, handles: ['bayo'] })
  haiku.next = [{ json: found }, { json: quoted }]
  await keke.answer(await ask(bayo, '@keke how does a president win?'))
  await keke.answer(await ask(chi, '@keke can anyone see my email?'))
  assert.deepEqual(haiku.asked.map((r) => r.schemaName), ['keke_answer', 'keke_find', 'keke_source_answer', 'keke_answer'])
  const [listed] = await keke.sources()
  assert.deepEqual([listed!.id, listed!.units, listed!.checked, listed!.omitted], ['constitution', 368, null, ['First Schedule']])
  assert.equal((await keke.source('Constitution'))!.contents.length, 368)
  const page = (await keke.sourceUnit('constitution', '254c'))!
  assert.deepEqual([page.unit.ref, page.prev!.slug, page.next!.slug, page.source.title], ['254C', '254B', '254D', 'Constitution of the Federal Republic of Nigeria 1999'])
  assert.equal(await keke.sourceUnit('constitution', '9000'), null)
  assert.equal(await keke.source('no-such-source'), null)
  assert.deepEqual((await keke.about()).sources.map((s) => s.id), ['constitution'])
})

test('sources: the Electoral Act has a switch of its own, which needs the sources’ one too', async () => {
  const act = 'electoral-act-2026'
  const quote = 'The Presiding Officer shall electronically transmit the results from each polling unit to IREV portal'
  const fromAct = [{ json: { route: 'source', units: ['E:60'] } }, { json: { kind: 'answered', answer: 'Yes. The presiding officer must send each polling unit’s results to the IReV portal.', unit: 'E:60', quote } }]
  // Its switch alone does nothing.
  await flags.set(siteMod, 'kekeSources', { enabled: false })
  await flags.set(siteMod, 'kekeElectoralAct', { enabled: true })
  assert.deepEqual(await keke.sources(), [])
  assert.equal(await keke.source(act), null)

  // Sources on, the Act for bayo alone: chi's first step does not list it, and an id from it finds nothing.
  await flags.set(siteMod, 'kekeSources', { enabled: true })
  await flags.set(siteMod, 'kekeElectoralAct', { enabled: null, handles: ['bayo'] })
  haiku.next = [...fromAct]
  await keke.answer(await ask(bayo, '@keke must INEC send results electronically?'))
  haiku.next = [fromAct[0]!]
  await keke.answer(await ask(chi, '@keke must INEC send results electronically?'))
  assert.deepEqual((await kekeReplies()).map((r) => r.text), [
    `Yes. The presiding officer must send each polling unit’s results to the IReV portal.\n\n“${quote}”\nElectoral Act, 2026, section 60\n${site}/sources/${act}/60`,
    sourceNotCoveredText(site),
  ])
  const [forBayo, , forChi] = haiku.asked
  assert.match(forBayo!.system, /<source id="electoral-act-2026"/)
  assert.doesNotMatch(forChi!.system, /electoral-act-2026/)

  // The public pages are there while it is on for anyone, and go when it is off.
  assert.deepEqual((await keke.sources()).map((s) => s.id), ['constitution', act])
  assert.equal((await keke.sourceUnit(act, '60'))!.unit.title, 'Counting of votes and forms')
  await flags.set(siteMod, 'kekeElectoralAct', { enabled: false })
  assert.deepEqual((await keke.sources()).map((s) => s.id), ['constitution'])
  assert.equal(await keke.sourceUnit(act, '60'), null)
})

test('sources: history has a switch of its own, and its answers say whose account it is', async () => {
  const quote = 'Nigeria became an independent country within the Commonwealth on October 1, 1960'
  const fromStudy = [{ json: { route: 'source', units: ['H:independent-nigeria'] } }, { json: { kind: 'answered', answer: 'On 1 October 1960.', unit: 'H:independent-nigeria', quote } }]
  await flags.set(siteMod, 'kekeSources', { enabled: true })
  await flags.set(siteMod, 'kekeHistory', { enabled: null, handles: ['bayo'] })
  haiku.next = [...fromStudy]
  await keke.answer(await ask(bayo, '@keke when did Nigeria get independence?'))
  haiku.next = [{ json: { route: 'declined', units: [] } }]
  await keke.answer(await ask(bayo, '@keke who caused the civil war?'))
  haiku.next = [{ json: { route: 'off_topic', units: [] } }]
  await keke.answer(await ask(chi, '@keke when did Nigeria get independence?'))
  const [answer, blame, off] = (await kekeReplies()).map((r) => r.text)
  assert.match(answer!, /^According to a 1991 study by the US Library of Congress: On 1 October 1960\./)
  assert.ok(answer!.includes(`“${quote}.”`) && answer!.endsWith(`${site}/sources/country-study/independent-nigeria`))
  assert.equal(blame, declinedText(site, SOURCES))
  // For chi it is off: not listed, and not in what Keke says it answers.
  assert.equal(off, offTopicWithSourcesText(site, [constitution]))
  assert.match(haiku.asked[0]!.system, /<source id="country-study"/)
  assert.doesNotMatch(haiku.asked[3]!.system, /country-study|1990/)

  assert.deepEqual((await keke.sources()).map((s) => [s.id, s.kind]), [['constitution', 'law'], ['country-study', 'history']])
  await flags.set(siteMod, 'kekeHistory', { enabled: false })
  assert.equal(await keke.source('country-study'), null)
})

// Reading the conversation (docs/adr/0060).
const toThread = { json: { route: 'thread', units: [] } }
const fuel = { first: 'Fuel don reach ₦1,200 for my area. How una dey cope?', second: 'I now work from home three days a week.', third: 'Na government cause am, no be marketers.' }

test('threads: explained from the posts of the conversation, with links to the ones used and nobody named', async () => {
  await flags.set(siteMod, 'kekeThreads', { enabled: true })
  const root = await ask(ada, `${fuel.first} @bayo call me on 0803 123 4567`)
  const second = await ask(bayo, fuel.second, { replyTo: root })
  await ask(chi, fuel.third, { replyTo: root })
  const question = await ask(dayo, '@keke summarise this please', { replyTo: second })
  haiku.next = [
    toThread,
    { json: { kind: 'answered', answer: 'The first post says fuel has reached ₦1,200. Member B works from home three days a week, and @chi blames the government.', support: [{ post: '1', words: 'Fuel don reach ₦1,200 for my area' }, { post: '2', words: 'work from home three days a week' }] } },
  ]
  const result = await keke.answer(question)
  assert.deepEqual([result.done, 'outcome' in result && result.outcome], ['posted', 'answered'])
  const [reply] = await kekeReplies()
  assert.equal(reply!.replyParentId, question)
  assert.equal(
    reply!.text,
    `The first post says fuel has reached ₦1,200. One member works from home three days a week, and chi blames the government.\n\nFrom these posts:\n${site}/p/${root}\n${site}/p/${second}`,
  )
  assert.deepEqual(previews, [], 'no card for a post that is already on the page')

  const [find, answer] = haiku.asked
  assert.match(find!.system, /- "thread" when the question is about the conversation itself/)
  assert.match(find!.user, /Keke can read 3 other posts of this conversation/)
  assert.doesNotMatch(find!.user, /Na government cause am/, 'the first step is not sent the rest of the conversation')
  assert.match(answer!.user, /<post number="1" by="Member A" place="start of the conversation">\nFuel don reach/)
  assert.match(answer!.user, /<post number="2" by="Member B" place="above the question" replies_to="1">/)
  assert.match(answer!.user, /<post number="3" by="Member C" place="another reply" replies_to="1">/)
  for (const request of haiku.asked) assert.doesNotMatch(JSON.stringify(request), /\b(?:ada|bayo|chi|dayo)\b|0803/)
  const usage = await db.select({ job: kekeUsage.job, outcome: kekeUsage.outcome }).from(kekeUsage).orderBy(kekeUsage.createdAt)
  assert.deepEqual(usage, [{ job: 'find', outcome: 'routed' }, { job: 'answer', outcome: 'answered' }])
})

test('threads: a post is read only if anyone could read it signed out, and neither Keke nor the asker is kept from it', async () => {
  await flags.set(siteMod, 'kekeThreads', { enabled: true })
  const people = ['teen', 'blocks_keke', 'blocks_asker', 'blocked_by_asker', 'muted', 'marked', 'gone', 'open'].map((handle) => ({ id: randomUUID(), handle }))
  await db.insert(members).values(people)
  const who = Object.fromEntries(people.map((p) => [p.handle, p.id])) as Record<string, string>
  await giveBirthDates([who['teen']!], 15)
  await giveBirthDates([who['marked']!, ada])
  const root = await ask(ada, 'What should we cook on Sunday?')
  const said = new Map<string, string>()
  // The teen follows ada, so the site lets the reply under it stand.
  for (const { id, handle } of people) said.set(handle, await ask(id, `words of ${handle}`, { replyTo: root }))
  await db.insert(blocks).values([
    { blockerId: who['blocks_keke']!, blockedId: KEKE_ID },
    { blockerId: who['blocks_asker']!, blockedId: dayo },
    { blockerId: dayo, blockedId: who['blocked_by_asker']! },
  ])
  await db.insert(mutes).values({ muterId: dayo, mutedId: who['muted']! })
  await db.update(posts).set({ adultLabel: 'author' }).where(eq(posts.id, said.get('marked')!))
  await postsService.remove(who['gone']!, said.get('gone')!)

  const question = await ask(dayo, '@keke what did people say?', { replyTo: root })
  const around = await postsService.conversationAround(KEKE_ID, dayo, question, { above: 10, first: 15, newest: 15 })
  assert.deepEqual(around.posts.map((p) => [p.post.text, p.place]), [['What should we cook on Sunday?', 'start'], ['words of open', 'reply']])
  assert.equal(around.more, false, 'what may not be read is not hinted at')

  // The post above by a member under 18 is not sent, not even as context.
  const below = await ask(ada, '@keke explain this', { replyTo: said.get('teen')! }).catch(() => null)
  if (below) {
    haiku.next = [toThread, { json: { kind: 'not_covered', answer: '', support: [] } }]
    await keke.answer(below)
    assert.doesNotMatch(JSON.stringify(haiku.asked), /words of teen/)
  }
})

test('threads: the start, the posts above and the first and newest replies are read; a quoted post too', async () => {
  const quoted = await ask(chi, 'The original recipe uses ofada rice.')
  const root = await ask(ada, 'Who agrees with this?', { quote: quoted })
  const ids: string[] = []
  for (let i = 1; i <= 7; i++) ids.push(await ask(bayo, `reply ${i}`, { replyTo: root }))
  const deep = await ask(chi, 'reply under four', { replyTo: ids[3]! })
  const question = await ask(dayo, '@keke summarise', { replyTo: deep })
  await ask(bayo, 'said after the question', { replyTo: root })
  const around = await postsService.conversationAround(KEKE_ID, dayo, question, { above: 1, first: 2, newest: 2 })
  assert.deepEqual(
    around.posts.map((p) => `${p.place}: ${p.post.text}`),
    ['quoted: The original recipe uses ofada rice.', 'start: Who agrees with this?', 'reply: reply 1', 'reply: reply 2', 'reply: reply 6', 'reply: reply 7', 'above: reply under four'],
  )
  assert.equal(around.more, true)
  const alone = await ask(dayo, '@keke explain', { quote: quoted })
  assert.deepEqual((await postsService.conversationAround(KEKE_ID, dayo, alone, { above: 1, first: 2, newest: 2 })).posts.map((p) => p.place), ['quoted'])
})

test('threads: opinions, results and questions the posts do not answer get our own words', async () => {
  await flags.set(siteMod, 'kekeThreads', { enabled: true })
  const root = await ask(ada, 'Jollof from Lagos is the best.')
  const first = await ask(bayo, '@keke who is right?', { replyTo: root })
  haiku.next = [toThread, { json: { kind: 'declined', answer: 'Lagos', support: [] } }]
  await keke.answer(first)
  const second = await ask(chi, '@keke who is winning?', { replyTo: root })
  haiku.next = [{ json: { route: 'results', units: [] } }]
  await keke.answer(second)
  const third = await ask(dayo, '@keke how many people live in Lagos?', { replyTo: root })
  haiku.next = [toThread, { json: { kind: 'answered', answer: 'About 15 million.', support: [{ post: '1', words: 'Jollof from Lagos is the best' }] } }]
  await keke.answer(third)
  const alone = await ask(chi, '@keke explain this')
  haiku.next = [toThread]
  const asked = haiku.asked.length
  await keke.answer(alone)
  assert.equal(haiku.asked.length, asked + 1, 'nothing to read, so no second call')
  assert.deepEqual((await kekeReplies()).map((r) => r.text), [declinedText(site, [], true), resultsText(site, false), threadNotCoveredText(site), threadNotCoveredText(site)])
})

test('threads: under a post, “off topic” at the first step is settled by the step that reads the posts', async () => {
  await flags.set(siteMod, 'kekeThreads', { enabled: true })
  const root = await ask(ada, 'Who sabi good mechanic for Enugu?')
  const answer = await ask(bayo, 'The one near Ogbete market fixed my gearbox in two days.', { replyTo: root })
  haiku.next = [
    { json: { route: 'off_topic', units: [] } },
    { json: { kind: 'answered', answer: 'One member suggests the mechanic near Ogbete market.', support: [{ post: '2', words: 'The one near Ogbete market fixed my gearbox' }] } },
  ]
  await keke.answer(await ask(chi, '@keke any answer for this question?', { replyTo: root }))
  // With no post to read it is off topic, as before.
  haiku.next = [{ json: { route: 'off_topic', units: [] } }]
  await keke.answer(await ask(chi, '@keke write me a poem'))
  assert.deepEqual((await kekeReplies()).map((r) => r.text), [
    `One member suggests the mechanic near Ogbete market.\n\nFrom this post:\n${site}/p/${answer}`,
    offTopicWithSourcesText(site, [], true),
  ])
  assert.equal(haiku.asked.length, 3)
})

test('threads: member by member; off, Keke is sent the post and the one above it, and is not offered the conversation', async () => {
  await flags.set(siteMod, 'kekeThreads', { enabled: null, handles: ['dayo'] })
  assert.deepEqual((await keke.about()).conversation, { above: 10, first: 15, newest: 15 })
  const root = await ask(ada, fuel.first)
  await ask(chi, fuel.third, { replyTo: root })
  await keke.answer(await ask(bayo, '@keke can anyone see my email?', { replyTo: root }))
  assert.equal(haiku.asked.length, 1)
  assert.equal(haiku.asked[0]!.schemaName, 'keke_answer')
  assert.match(haiku.asked[0]!.user, /Fuel don reach/)
  assert.doesNotMatch(haiku.asked[0]!.user, /Na government/)
  haiku.next = [{ json: { route: 'heynaija', units: [] } }, { json: answered }]
  await keke.answer(await ask(dayo, '@keke can anyone see my email?', { replyTo: root }))
  assert.deepEqual(haiku.asked.slice(1).map((r) => r.schemaName), ['keke_find', 'keke_answer'])
  await flags.set(siteMod, 'kekeThreads', { enabled: false })
  assert.equal((await keke.about()).conversation, null)
})

test('Keke’s account: made at start-up with the automated badge, and its handles are nobody else’s', async () => {
  const [made] = await db.select().from(members).where(eq(members.id, KEKE_ID))
  assert.equal(made!.handle, KEKE_HANDLE)
  const people = new MembersService(db)
  assert.equal(await people.handleHeld('keke', null), true)
  assert.equal(await people.handleHeld('keke_hn', ada), true)
  assert.equal(await people.handleHeld('arbiter', null), true)

  // Someone who had @keke before Keke existed keeps it.
  await reset()
  await db.insert(members).values({ id: dayo, handle: 'keke' })
  await ensureKeke(db)
  await ensureKeke(db)
  const [fallback] = await db.select().from(members).where(eq(members.id, KEKE_ID))
  assert.equal(fallback!.handle, KEKE_FALLBACK_HANDLE)
})
