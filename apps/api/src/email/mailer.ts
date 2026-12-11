import { Logger } from '@nestjs/common'
import nodemailer, { type Transporter } from 'nodemailer'
import type { Env } from '../env.js'

export const MAILER = Symbol('MAILER')

export type Mail = {
  to: string
  subject: string
  text: string
  html: string
  /**
   * Where the List-Unsubscribe header points: one request turns the emails off.
   * Left out for messages to the people running the service, which are not optional.
   */
  unsubscribeUrl?: string
  /**
   * Sent because we chose to write to the member (weekly highlights), not because of
   * something they or someone else did. Never goes through the backup account
   * (`SMTP_BACKUP_CONNECTION_URI`): in production the backup is ZeptoMail, which
   * takes transactional email only and blocks accounts that send promotions.
   */
  promotional?: boolean
}

/** Somewhere to send a message. */
export interface Mailer {
  send(mail: Mail): Promise<void>
}

/** The mail server refused this message for good; sending it again would fail the same way. */
export class PermanentMailError extends Error {}

// Authentication problems are ours to fix (and the message is fine), so they are
// retried like any other trouble; every other 5xx is about the message or the address.
const NOT_THE_MESSAGES_FAULT = new Set([530, 534, 535])

export class SmtpMailer implements Mailer {
  constructor(
    private readonly transport: Pick<Transporter, 'sendMail'>,
    private readonly from: { name: string; address: string },
  ) {}

  async send(mail: Mail): Promise<void> {
    try {
      await this.transport.sendMail({
        from: this.from,
        to: mail.to,
        subject: mail.subject,
        text: mail.text,
        // Left out when empty, so a message with no HTML version goes as plain text.
        html: mail.html || undefined,
        headers: {
          // RFC 8058: the address is a link a mail program may POST to without
          // showing anything, which is how "Unsubscribe" buttons in inboxes work.
          ...(mail.unsubscribeUrl
            ? { 'List-Unsubscribe': `<${mail.unsubscribeUrl}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' }
            : {}),
          // Nobody reads replies, so out-of-office programs should not send any.
          'Auto-Submitted': 'auto-generated',
        },
      })
    } catch (error) {
      const code = (error as { responseCode?: number }).responseCode
      if (typeof code === 'number' && code >= 500 && code < 600 && !NOT_THE_MESSAGES_FAULT.has(code)) {
        throw new PermanentMailError(error instanceof Error ? error.message : `SMTP ${code}`)
      }
      throw error
    }
  }
}

/**
 * The main account, and the backup when the main one fails. Any failure counts: the
 * main account's refusals are not taken to be about the message, because Resend
 * Free's daily limit is a refusal too. The backup's answer then decides what the
 * caller does, so a backup that refuses the message for good makes the failure
 * permanent, and one that cannot be reached leaves it to be tried again.
 * Promotional mail never goes to the backup (see `Mail.promotional`).
 */
export class MailerWithBackup implements Mailer {
  private readonly log = new Logger('Mailer')

  constructor(
    private readonly main: Mailer,
    private readonly backup: Mailer,
  ) {}

  async send(mail: Mail): Promise<void> {
    try {
      await this.main.send(mail)
    } catch (error) {
      if (mail.promotional) throw error
      this.log.warn(`the main mail account failed, sending through the backup: ${(error as Error).message}`)
      await this.backup.send(mail)
    }
  }
}

// Short enough that a mail server that stops answering frees its worker in good time.
const TIMEOUTS = { connectionTimeout: '10000', greetingTimeout: '10000', socketTimeout: '20000' }

/**
 * A transport for a connection string like Kratos's (smtps://user:key@host:465/).
 * `options` are more of nodemailer's settings, such as a pool of connections; a
 * setting already in the connection string wins.
 */
function transport(connectionUri: string, options: Record<string, string> = {}): Transporter {
  const url = new URL(connectionUri)
  for (const [name, value] of Object.entries({ ...TIMEOUTS, ...options })) if (!url.searchParams.has(name)) url.searchParams.set(name, value)
  return nodemailer.createTransport(url.toString())
}

/**
 * A mailer for the SMTP account in the environment, or null when none is set. With
 * `SMTP_BACKUP_CONNECTION_URI` too, the backup takes what the main account fails to send.
 */
export function smtpMailer(
  env: Pick<Env, 'SMTP_CONNECTION_URI' | 'SMTP_BACKUP_CONNECTION_URI' | 'SMTP_FROM_ADDRESS' | 'SMTP_FROM_NAME'>,
): Mailer | null {
  if (!env.SMTP_CONNECTION_URI || !env.SMTP_FROM_ADDRESS) return null
  const from = { name: env.SMTP_FROM_NAME, address: env.SMTP_FROM_ADDRESS }
  const main = new SmtpMailer(transport(env.SMTP_CONNECTION_URI), from)
  if (!env.SMTP_BACKUP_CONNECTION_URI) return main
  return new MailerWithBackup(main, new SmtpMailer(transport(env.SMTP_BACKUP_CONNECTION_URI), from))
}

export const SIGN_IN_MAILER = Symbol('SIGN_IN_MAILER')

/** How many sign-in emails go out at once, each over its own pooled connection. */
export const SIGN_IN_CONNECTIONS = 10

/**
 * A mailer for sign-in and sign-up codes (docs/adr/0035), or null when no SMTP
 * account is set. It sends through `SIGN_IN_SMTP_CONNECTION_URI` (ZeptoMail in
 * production), or the main account when that is unset, over up to
 * `SIGN_IN_CONNECTIONS` connections kept open between emails. When the sign-in
 * account fails, the main account (`SMTP_CONNECTION_URI`) is the backup.
 */
export function signInMailer(
  env: Pick<Env, 'SIGN_IN_SMTP_CONNECTION_URI' | 'SMTP_CONNECTION_URI' | 'SMTP_FROM_ADDRESS' | 'SMTP_FROM_NAME'>,
): Mailer | null {
  const account = env.SIGN_IN_SMTP_CONNECTION_URI ?? env.SMTP_CONNECTION_URI
  if (!account || !env.SMTP_FROM_ADDRESS) return null
  const from = { name: env.SMTP_FROM_NAME, address: env.SMTP_FROM_ADDRESS }
  const main = new SmtpMailer(transport(account, { pool: 'true', maxConnections: String(SIGN_IN_CONNECTIONS) }), from)
  if (!env.SMTP_CONNECTION_URI || env.SMTP_CONNECTION_URI === account) return main
  return new MailerWithBackup(main, new SmtpMailer(transport(env.SMTP_CONNECTION_URI), from))
}
