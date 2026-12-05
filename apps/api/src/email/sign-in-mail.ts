import { createHash } from 'node:crypto'
import {
  BadRequestException,
  Body,
  Controller,
  Headers,
  HttpCode,
  HttpException,
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  Optional,
  Post,
  ServiceUnavailableException,
} from '@nestjs/common'
import { type ConnectionOptions, Queue, UnrecoverableError, Worker } from 'bullmq'
import { z } from 'zod'
import { assertFromKratos } from '../auth/kratos-webhook.js'
import type { Env } from '../env.js'
import type { JobRunner } from '../jobs/job-lock.js'
import { processorFor, stopWorker } from '../jobs/worker.js'
import { RateLimiter, visitor } from '../rate-limit.js'
import { ENV } from '../tokens.js'
import { type Mailer, PermanentMailError, SIGN_IN_CONNECTIONS, SIGN_IN_MAILER } from './mailer.js'

/*
 * Sign-in and sign-up codes (docs/adr/0035). Kratos makes each code and renders
 * its email, then hands the email to POST /internal/kratos/courier
 * (infra/kratos/courier.jsonnet) instead of sending it itself. The API counts it
 * against the limits for its address, queues it and sends several at once.
 */

const QUEUE = 'sign-in-mail'

/** What Kratos posts for each email (infra/kratos/courier.jsonnet). */
const courierMessage = z.object({
  recipient: z.string().trim().min(3).max(320),
  subject: z.string().max(1000),
  body: z.string().max(100_000),
  html_body: z.string().max(1_000_000).nullish(),
  template_type: z.string().max(100),
  // Every code email has it; a code lasts 15 minutes (infra/kratos/kratos.yml).
  expires_in_minutes: z.number().int().min(0).max(24 * 60).nullish(),
  // X-Real-IP from the request that asked for the email, when there was one.
  visitor: z.string().max(100).nullish(),
})

/** One email waiting to be sent. Holds a code: kept in Redis only until it is sent. */
export type SignInMail = { to: string; subject: string; text: string; html: string; notAfter: number }

export const SIGN_IN_MAIL_JOBS = Symbol('SIGN_IN_MAIL_JOBS')

export interface SignInMailJobs {
  add(mail: SignInMail): Promise<void>
}

const connection = (env: Env): ConnectionOptions => ({
  url: env.REDIS_URL,
  // Workers block on Redis; BullMQ requires retries to be left to it.
  maxRetriesPerRequest: null,
})

/**
 * Who a limit counts by: the address in a form that is not kept in Redis as
 * written. Kratos keeps addresses in lower case, and so does this.
 */
export const addressKey = (address: string) => createHash('sha256').update(address.trim().toLowerCase()).digest('base64url').slice(0, 22)

@Controller()
export class SignInMailController {
  private readonly log = new Logger('SignInMail')

  constructor(
    @Inject(ENV) private readonly env: Env,
    @Inject(RateLimiter) private readonly limits: RateLimiter,
    @Inject(SIGN_IN_MAIL_JOBS) private readonly jobs: SignInMailJobs,
    @Optional() @Inject(SIGN_IN_MAILER) private readonly mailer: Mailer | null = null,
  ) {}

  /**
   * Called by Kratos's courier, never by browsers (the web app does not proxy
   * /internal). 202 means Kratos is done with the email: queued, or over a limit
   * and dropped. Any other answer makes Kratos try again a second later, for up to
   * two minutes (courier.message_retries).
   */
  @Post('internal/kratos/courier')
  @HttpCode(202)
  async courier(@Headers('x-webhook-secret') secret: string | undefined, @Body() body: unknown): Promise<{ queued: boolean }> {
    assertFromKratos(secret, this.env.KRATOS_WEBHOOK_SECRET)
    const parsed = courierMessage.safeParse(body)
    if (!parsed.success) throw new BadRequestException('not an email from Kratos')
    const message = parsed.data
    if (!this.mailer) throw new ServiceUnavailableException('no SMTP account for sign-in emails')

    const address = addressKey(message.recipient)
    const from = visitor({ headers: { 'x-real-ip': message.visitor ?? undefined } })
    try {
      // The pair first: an email it refuses counts against nothing else, so asking
      // again and again from one address cannot use up the inbox's own budget.
      await this.limits.hit('signInCodeFrom', `${address}:${from}`)
      await this.limits.hit('signInCodeTo', address)
    } catch (error) {
      if (!(error instanceof HttpException) || error.getStatus() !== 429) throw error
      this.log.warn(`not sending a ${message.template_type} email: too many to one address`)
      return { queued: false }
    }

    try {
      await this.jobs.add({
        to: message.recipient,
        subject: message.subject,
        text: message.body,
        html: message.html_body ?? '',
        notAfter: Date.now() + (message.expires_in_minutes || 15) * 60_000,
      })
    } catch (error) {
      // Redis is away: Kratos keeps the email and tries again.
      this.log.warn(`could not queue a sign-in email: ${(error as Error).message}`)
      throw new ServiceUnavailableException('the sign-in email queue is unavailable')
    }
    return { queued: true }
  }
}

/** The producer side: a BullMQ queue on Redis of its own, apart from notification emails. */
@Injectable()
export class BullSignInMailJobs implements SignInMailJobs, OnModuleDestroy {
  readonly queue: Queue

  constructor(@Inject(ENV) env: Env) {
    this.queue = new Queue(QUEUE, {
      connection: connection(env),
      defaultJobOptions: {
        // Three tries over about 15 seconds: a code is wanted now or not at all.
        attempts: 3,
        backoff: { type: 'exponential', delay: 5_000 },
        // Each job holds a code, so none stays longer than its code would last.
        removeOnComplete: true,
        removeOnFail: { age: 15 * 60 },
      },
    })
  }

  async add(mail: SignInMail): Promise<void> {
    await this.queue.add('send', mail)
  }

  async onModuleDestroy(): Promise<void> {
    await this.queue.close()
  }
}

/** Sends one queued email, unless its code has expired while it waited. */
export async function sendSignInMail(mailer: Mailer, mail: SignInMail, now = Date.now()): Promise<'sent' | 'expired'> {
  if (now > mail.notAfter) return 'expired'
  try {
    await mailer.send({ to: mail.to, subject: mail.subject, text: mail.text, html: mail.html })
  } catch (error) {
    // Refused for good: another try would be refused the same way.
    if (error instanceof PermanentMailError) throw new UnrecoverableError(error.message)
    throw error
  }
  return 'sent'
}

/**
 * The consumer side, in the API process that runs jobs (docs/adr/0036), like the
 * other workers: up to SIGN_IN_CONNECTIONS emails at once, and at most
 * SIGN_IN_CODES_PER_MINUTE a minute across every worker (BullMQ counts that in
 * Redis).
 */
@Injectable()
export class SignInMailWorker implements JobRunner {
  private readonly log = new Logger('SignInMail')
  private worker?: Worker

  constructor(
    @Inject(ENV) private readonly env: Env,
    @Optional() @Inject(SIGN_IN_MAILER) private readonly mailer: Mailer | null = null,
  ) {}

  async startJobs(): Promise<void> {
    const mailer = this.mailer
    if (!mailer) {
      this.log.warn('Sign-in emails cannot be sent: no SMTP account is set (SIGN_IN_SMTP_CONNECTION_URI or SMTP_CONNECTION_URI)')
      return
    }
    this.worker = new Worker(
      QUEUE,
      processorFor(this.log, {
        send: async (mail: SignInMail) => {
          if ((await sendSignInMail(mailer, mail)) === 'expired') this.log.warn('a sign-in email waited until its code expired; not sent')
        },
      }),
      {
        connection: connection(this.env),
        concurrency: SIGN_IN_CONNECTIONS,
        limiter: { max: this.env.SIGN_IN_CODES_PER_MINUTE, duration: 60_000 },
      },
    )
    // The job's data holds the code, so only its ID and the error are logged.
    this.worker.on('failed', (job, err) => this.log.warn(`sign-in email ${job?.id} failed: ${err.message}`))
  }

  async stopJobs(): Promise<void> {
    await stopWorker(this.worker, this.log)
    this.worker = undefined
  }
}
