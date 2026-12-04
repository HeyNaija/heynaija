import assert from 'node:assert/strict'
import { test } from 'node:test'
import nodemailer from 'nodemailer'
import { type Mail, MailerWithBackup, PermanentMailError, SmtpMailer, smtpMailer } from './mailer.js'

const from = { name: 'HeyNaija', address: 'no-reply@heynaija.test' }
const mail: Mail = {
  to: 'ada@example.test',
  subject: '@bayo replied to your post',
  text: 'plain',
  html: '<p>html</p>',
  unsubscribeUrl: 'https://heynaija.test/api/v1/email/unsubscribe/TOKEN',
}

/** Runs the message through nodemailer's own message builder, without sending it anywhere. */
async function built(): Promise<string> {
  const transport = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'unix' })
  let raw = ''
  await new SmtpMailer(
    { sendMail: async (message: Parameters<typeof transport.sendMail>[0]) => void (raw = (await transport.sendMail(message)).message.toString()) } as never,
    from,
  ).send(mail)
  return raw
}

test('every email goes out with the one-click unsubscribe headers, a text part and an HTML part', async () => {
  const raw = await built()
  assert.match(raw, /^From: HeyNaija <no-reply@heynaija\.test>$/m)
  assert.match(raw, /^To: ada@example\.test$/m)
  assert.match(raw, /^Subject: @bayo replied to your post$/m)
  assert.match(raw, /^List-Unsubscribe: <https:\/\/heynaija\.test\/api\/v1\/email\/unsubscribe\/TOKEN>$/m)
  assert.match(raw, /^List-Unsubscribe-Post: List-Unsubscribe=One-Click$/m)
  assert.match(raw, /^Auto-Submitted: auto-generated$/m)
  assert.match(raw, /Content-Type: text\/plain/)
  assert.match(raw, /Content-Type: text\/html/)
})

test('an alert to the people running the service carries no unsubscribe headers', async () => {
  const transport = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'unix' })
  let raw = ''
  await new SmtpMailer(
    { sendMail: async (message: Parameters<typeof transport.sendMail>[0]) => void (raw = (await transport.sendMail(message)).message.toString()) } as never,
    from,
  ).send({ ...mail, unsubscribeUrl: undefined })
  assert.doesNotMatch(raw, /^List-Unsubscribe/m)
  assert.match(raw, /^Auto-Submitted: auto-generated$/m)
})

const failing = (error: unknown) => ({ sendMail: async () => Promise.reject(error) }) as never
const smtp = (code: number) => Object.assign(new Error(`${code} refused`), { responseCode: code })

test('a refusal of the message or the address is permanent; trouble reaching or logging in is not', async () => {
  await assert.rejects(new SmtpMailer(failing(smtp(550)), from).send(mail), PermanentMailError)
  await assert.rejects(new SmtpMailer(failing(smtp(553)), from).send(mail), PermanentMailError)
  for (const error of [smtp(421), smtp(451), smtp(535), smtp(530), Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }), new Error('timeout')]) {
    await assert.rejects(new SmtpMailer(failing(error), from).send(mail), (thrown) => !(thrown instanceof PermanentMailError))
  }
})

test('no SMTP account means no mailer; the same connection string as Kratos is accepted', () => {
  assert.equal(smtpMailer({ SMTP_CONNECTION_URI: undefined, SMTP_FROM_ADDRESS: undefined, SMTP_FROM_NAME: 'HeyNaija' }), null)
  for (const uri of ['smtp://127.0.0.1:1026', 'smtps://resend:re_key@smtp.resend.com:465/', 'smtp://mailpit:1025/?disable_starttls=true']) {
    assert.ok(smtpMailer({ SMTP_CONNECTION_URI: uri, SMTP_FROM_ADDRESS: 'no-reply@mail.heynaija.ng', SMTP_FROM_NAME: 'HeyNaija' }), uri)
  }
  assert.throws(() => smtpMailer({ SMTP_CONNECTION_URI: 'not a url', SMTP_FROM_ADDRESS: 'a@b.test', SMTP_FROM_NAME: 'x' }))
})

/** A mail account that records what it sends, or fails with the error it is given. */
class Account {
  sent: Mail[] = []
  constructor(private readonly error: Error | null = null) {}
  async send(mail: Mail) {
    if (this.error) throw this.error
    this.sent.push(mail)
  }
}

test('the backup is not touched while the main account sends', async () => {
  const main = new Account()
  const backup = new Account()
  await new MailerWithBackup(main, backup).send(mail)
  assert.deepEqual([main.sent.length, backup.sent.length], [1, 0])
})

test('whatever the main account fails with, the same email goes once through the backup', async () => {
  // Resend Free's daily limit is a refusal, so a 5xx goes to the backup too.
  for (const error of [new PermanentMailError('550 5.4.5 daily sending quota exceeded'), smtp(421), new Error('timeout')]) {
    const backup = new Account()
    await new MailerWithBackup(new Account(error), backup).send(mail)
    assert.deepEqual(backup.sent, [mail], error.message)
  }
})

test('when both fail, what the backup answered decides whether to try again', async () => {
  const both = (error: Error) => new MailerWithBackup(new Account(new Error('quota')), new Account(error)).send(mail)
  await assert.rejects(both(new PermanentMailError('550 no such address')), PermanentMailError)
  await assert.rejects(both(new Error('timeout')), (thrown) => !(thrown instanceof PermanentMailError))
})

test('promotional email never goes through the backup', async () => {
  const backup = new Account()
  const refused = new PermanentMailError('550 5.4.5 daily sending quota exceeded')
  await assert.rejects(new MailerWithBackup(new Account(refused), backup).send({ ...mail, promotional: true }), (thrown) => thrown === refused)
  assert.equal(backup.sent.length, 0)
})

test('a backup account in the environment wraps the main one', () => {
  const env = { SMTP_CONNECTION_URI: 'smtps://resend:re_key@smtp.resend.com:465/', SMTP_FROM_ADDRESS: 'no-reply@mail.heynaija.ng', SMTP_FROM_NAME: 'HeyNaija' }
  assert.ok(smtpMailer(env) instanceof SmtpMailer)
  const backup = 'smtps://emailapikey:pass%2Bword%3D@smtp.zeptomail.com:465/'
  assert.ok(smtpMailer({ ...env, SMTP_BACKUP_CONNECTION_URI: backup }) instanceof MailerWithBackup)
  // A backup alone sends nothing: it backs up the main account.
  assert.equal(smtpMailer({ ...env, SMTP_CONNECTION_URI: undefined, SMTP_BACKUP_CONNECTION_URI: backup }), null)
  assert.throws(() => smtpMailer({ ...env, SMTP_BACKUP_CONNECTION_URI: 'not a url' }))
})
