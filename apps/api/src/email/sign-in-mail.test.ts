import assert from 'node:assert/strict'
import { test } from 'node:test'
import { HttpException } from '@nestjs/common'
import { UnrecoverableError } from 'bullmq'
import type { Env } from '../env.js'
import { MemoryRateLimiter } from '../rate-limit.js'
import { type Mail, type Mailer, MailerWithBackup, PermanentMailError, SmtpMailer, signInMailer } from './mailer.js'
import { addressKey, type SignInMail, SignInMailController, sendSignInMail } from './sign-in-mail.js'

const secret = 's'.repeat(32)
const env = { KRATOS_WEBHOOK_SECRET: secret } as Env
const someMailer: Mailer = { send: async () => {} }

/** What infra/kratos/courier.jsonnet posts for a sign-in code. */
const message = (over: Record<string, unknown> = {}) => ({
  recipient: 'Ada@Example.test',
  subject: 'Your HeyNaija sign-in code',
  body: 'Your code is 123456',
  html_body: '<p>Your code is 123456</p>',
  template_type: 'login_code_valid',
  expires_in_minutes: 15,
  visitor: '198.51.100.1',
  ...over,
})

function setUp({ mailer = someMailer as Mailer | null, add }: { mailer?: Mailer | null; add?: (mail: SignInMail) => Promise<void> } = {}) {
  const queued: SignInMail[] = []
  const controller = new SignInMailController(
    env,
    new MemoryRateLimiter(),
    { add: add ?? (async (mail) => void queued.push(mail)) },
    mailer,
  )
  // `given` null: the request carries no secret at all.
  const post = (body: unknown, given: string | null = secret) => controller.courier(given ?? undefined, body)
  return { queued, post }
}

const status = async (promise: Promise<unknown>) => {
  try {
    await promise
    return 'ok'
  } catch (error) {
    return error instanceof HttpException ? error.getStatus() : error
  }
}

test('Kratos hands over a code email: it is queued as written, to be sent before its code expires', async () => {
  const { queued, post } = setUp()
  const before = Date.now()
  assert.deepEqual(await post(message()), { queued: true })
  assert.equal(queued.length, 1)
  const [mail] = queued
  assert.equal(mail!.to, 'Ada@Example.test')
  assert.equal(mail!.subject, 'Your HeyNaija sign-in code')
  assert.equal(mail!.text, 'Your code is 123456')
  assert.equal(mail!.html, '<p>Your code is 123456</p>')
  assert.ok(mail!.notAfter >= before + 15 * 60_000 && mail!.notAfter <= Date.now() + 15 * 60_000)
})

test('an email with no HTML or expiry is still sent: plain text, within 15 minutes', async () => {
  const { queued, post } = setUp()
  await post(message({ html_body: null, expires_in_minutes: undefined }))
  assert.equal(queued[0]!.html, '')
  assert.ok(queued[0]!.notAfter <= Date.now() + 15 * 60_000)
})

test('only Kratos may hand over emails: a wrong or missing secret is refused', async () => {
  const { queued, post } = setUp()
  assert.equal(await status(post(message(), null)), 401)
  assert.equal(await status(post(message(), 'x'.repeat(32))), 401)
  assert.equal(queued.length, 0)
})

test('a body that is not an email from Kratos is refused', async () => {
  const { post } = setUp()
  assert.equal(await status(post({ recipient: 'ada@example.test' })), 400)
  assert.equal(await status(post(message({ subject: 5 }))), 400)
})

test('5 codes an hour to one inbox from one visitor address; the sixth is dropped, and Kratos is told it is done', async () => {
  const { queued, post } = setUp()
  for (let i = 0; i < 5; i++) assert.deepEqual(await post(message()), { queued: true })
  assert.deepEqual(await post(message()), { queued: false })
  // The same inbox however it is written.
  assert.deepEqual(await post(message({ recipient: ' ada@example.TEST ' })), { queued: false })
  assert.equal(queued.length, 5)
  // Another inbox from the same address is not affected.
  assert.deepEqual(await post(message({ recipient: 'bayo@example.test' })), { queued: true })
})

test('10 codes an hour to one inbox from anywhere; refusals from one address do not use up the owner’s budget', async () => {
  const { queued, post } = setUp()
  // Someone asks again and again from one address: only 5 go.
  for (let i = 0; i < 20; i++) await post(message({ visitor: '198.51.100.1' }))
  assert.equal(queued.length, 5)
  // The owner, on their own network, still gets theirs, up to the inbox's 10.
  for (let i = 0; i < 5; i++) assert.deepEqual(await post(message({ visitor: '203.0.113.5' })), { queued: true })
  assert.deepEqual(await post(message({ visitor: '192.0.2.9' })), { queued: false })
  assert.equal(queued.length, 10)
})

test('requests with no visitor address share one budget per inbox', async () => {
  const { queued, post } = setUp()
  for (let i = 0; i < 6; i++) await post(message({ visitor: null }))
  for (let i = 0; i < 2; i++) await post(message({ visitor: 'not an address' }))
  assert.equal(queued.length, 5)
})

test('with no SMTP account, or the queue away, Kratos is told to try again', async () => {
  assert.equal(await status(setUp({ mailer: null }).post(message())), 503)
  const down = setUp({ add: async () => Promise.reject(new Error('Connection is closed.')) })
  assert.equal(await status(down.post(message())), 503)
})

test('the limits count the inbox by a hash, the same for any spelling', () => {
  assert.equal(addressKey('Ada@Example.test'), addressKey(' ada@example.test'))
  assert.notEqual(addressKey('ada@example.test'), addressKey('bayo@example.test'))
  assert.doesNotMatch(addressKey('ada@example.test'), /ada|example/)
})

const waiting: SignInMail = { to: 'ada@example.test', subject: 's', text: 't', html: '<p>h</p>', notAfter: 2_000 }

test('a queued email is sent as Kratos wrote it', async () => {
  const sent: Mail[] = []
  assert.equal(await sendSignInMail({ send: async (mail) => void sent.push(mail) }, waiting, 1_000), 'sent')
  assert.deepEqual(sent, [{ to: 'ada@example.test', subject: 's', text: 't', html: '<p>h</p>' }])
})

test('an email still waiting when its code expires is dropped', async () => {
  const sent: Mail[] = []
  assert.equal(await sendSignInMail({ send: async (mail) => void sent.push(mail) }, waiting, 2_001), 'expired')
  assert.equal(sent.length, 0)
})

test('a refusal for good is not tried again; any other failure is', async () => {
  await assert.rejects(sendSignInMail({ send: async () => Promise.reject(new PermanentMailError('550 no such user')) }, waiting, 0), UnrecoverableError)
  await assert.rejects(
    sendSignInMail({ send: async () => Promise.reject(new Error('timeout')) }, waiting, 0),
    (error: unknown) => !(error instanceof UnrecoverableError),
  )
})

test('sign-in emails go through their own account, with the main account as the backup', () => {
  const smtp = { SMTP_FROM_ADDRESS: 'no-reply@heynaija.test', SMTP_FROM_NAME: 'HeyNaija' }
  assert.equal(signInMailer({ ...smtp, SIGN_IN_SMTP_CONNECTION_URI: undefined, SMTP_CONNECTION_URI: undefined }), null)
  assert.equal(signInMailer({ SIGN_IN_SMTP_CONNECTION_URI: 'smtps://u:p@zepto.test:465', SMTP_CONNECTION_URI: undefined, SMTP_FROM_ADDRESS: undefined, SMTP_FROM_NAME: 'HeyNaija' }), null)
  // Only the main account: codes use it, with nothing behind it.
  assert.ok(signInMailer({ ...smtp, SIGN_IN_SMTP_CONNECTION_URI: undefined, SMTP_CONNECTION_URI: 'smtp://mailpit.test:1025' }) instanceof SmtpMailer)
  // The same account twice is no backup.
  assert.ok(signInMailer({ ...smtp, SIGN_IN_SMTP_CONNECTION_URI: 'smtp://mailpit.test:1025', SMTP_CONNECTION_URI: 'smtp://mailpit.test:1025' }) instanceof SmtpMailer)
  assert.ok(signInMailer({ ...smtp, SIGN_IN_SMTP_CONNECTION_URI: 'smtps://u:p@zepto.test:465', SMTP_CONNECTION_URI: 'smtps://u:p@resend.test:465' }) instanceof MailerWithBackup)
})
