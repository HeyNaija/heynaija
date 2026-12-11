import { createPrivateKey } from 'node:crypto'
import { z } from 'zod'
import { videoEnvShape } from './video/video-config.js'

/**
 * A switch for work that is not allowed to run yet. It must be absent or
 * "false": the API refuses to start with it set to "true", so a stray variable on
 * a server cannot switch on identity checks, binding votes or under-18 accounts
 * before the approvals listed in docs/governance/open-items.md exist. Turning
 * one on means building the feature and changing this line, in review.
 */
const lockedOff = (name: string) =>
  z
    .enum(['false', 'true'])
    .default('false')
    .transform((value) => value === 'true')
    .refine((on) => !on, { error: `${name} cannot be enabled yet; see docs/governance/open-items.md` })

/** An optional setting that may also be given empty (compose passes `${NAME:-}`), which means unset. */
const optional = <T extends z.ZodType>(type: T) => z.preprocess((value) => (value === '' ? undefined : value), type.optional())

const isPrivateKey = (pem: string) => {
  try {
    createPrivateKey(pem)
    return true
  } catch {
    return false
  }
}

/**
 * A Google service account key in base64, kept to what sending through Firebase
 * Cloud Messaging needs. Its project is where the app's own google-services.json
 * comes from.
 */
const fcmServiceAccount = z
  .string()
  .transform((value): unknown => {
    try {
      return JSON.parse(Buffer.from(value, 'base64').toString('utf8'))
    } catch {
      return null
    }
  })
  .pipe(
    z.object(
      {
        type: z.literal('service_account'),
        project_id: z.string().regex(/^[a-z][a-z0-9-]{4,29}$/, 'a Firebase project ID'),
        client_email: z.email(),
        private_key: z.string().refine(isPrivateKey, 'a private key in PEM'),
      },
      { error: 'a service account key (the JSON file) in base64' },
    ),
  )
  .transform((key) => ({ projectId: key.project_id, clientEmail: key.client_email, privateKey: key.private_key }))

export type FcmServiceAccount = z.infer<typeof fcmServiceAccount>

/** An Apple key (the .p8 file Apple's developer site downloads once) in base64, for ES256. */
const applePrivateKey = z
  .string()
  .transform((value) => Buffer.from(value, 'base64').toString('utf8'))
  .refine((pem) => pem.includes('PRIVATE KEY') && isPrivateKey(pem), 'an Apple key (the .p8 file) in base64')

/** Apple's IDs for a team and a key: ten capital letters and digits. */
const appleId = (what: string) => z.string().regex(/^[A-Z0-9]{10}$/, `a 10-character Apple ${what}`)

/** HeyNaija's Apple key and the iOS app it is for: what pushing to it and revoking Sign in with Apple need. */
export type AppleKey = { teamId: string; keyId: string; privateKey: string; bundleId: string }

export const APP_ENVS = ['development', 'staging', 'production'] as const
export type AppEnv = (typeof APP_ENVS)[number]

/**
 * A whole number of days with a default, where empty means the default. Plain
 * coercion would read compose's empty `${NAME:-}` as 0, which for the deletion
 * grace period would mean erasing accounts at once.
 */
const days = (fallback: number, min: number, max: number) =>
  z.preprocess((value) => (value === '' ? undefined : value), z.coerce.number().int().min(min).max(max).default(fallback))

/** A GIF provider's client key. Blank means unset, as the web app reads it (apps/web/lib/gif/settings.ts). */
const gifKey = z
  .string()
  .transform((value) => value.trim() || undefined)
  .optional()

const schema = z.object({
  // Which deployment this is; it picks each feature flag's default (docs/feature-flags.md).
  // Unset or empty is production, so a server that forgets it can never switch on a
  // feature that is only meant for staging. The dev scripts, CI and the staging
  // server set their own.
  APP_ENV: z.preprocess((value) => (value === '' ? undefined : value), z.enum(APP_ENVS).default('production')),
  DATABASE_URL: z.string().min(1),
  // Ory Kratos public API, reached server-to-server to validate sessions.
  KRATOS_PUBLIC_URL: z.url().transform((u) => u.replace(/\/$/, '')),
  // Shared secret Kratos presents when it calls our registration webhook.
  KRATOS_WEBHOOK_SECRET: z.string().min(32),
  // Origin browsers use for the web app; the only origin allowed to make writes.
  WEB_PUBLIC_URL: z
    .url()
    .default('http://127.0.0.1:3000')
    .transform((u) => u.replace(/\/$/, '')),
  API_PORT: z.coerce.number().default(4000),
  // Loopback in development. In a container it must be 0.0.0.0 so the web app and
  // Kratos can reach it; the port is never published outside the Docker network.
  API_HOST: z.string().default('127.0.0.1'),
  // Background jobs (image processing) run on BullMQ over this Redis.
  REDIS_URL: z.url(),
  // How long a Kratos whoami answer is reused for the same session cookie, in
  // seconds (see KratosService). 0 asks Kratos on every request.
  WHOAMI_CACHE_TTL_S: z.coerce.number().int().min(0).max(300).default(30),
  // Object storage for media: MinIO locally, Cloudflare R2 in production.
  S3_ENDPOINT: z.url().transform((u) => u.replace(/\/$/, '')),
  S3_REGION: z.string().min(1),
  S3_ACCESS_KEY_ID: z.string().min(1),
  S3_SECRET_ACCESS_KEY: z.string().min(1),
  S3_UPLOADS_BUCKET: z.string().min(1),
  S3_MEDIA_BUCKET: z.string().min(1),
  // Optional NIN identity verification through an authorised NINAuth provider.
  NIN_VERIFICATION_ENABLED: lockedOff('NIN_VERIFICATION_ENABLED'),
  // Voting membership registration and binding governance ballots.
  BINDING_GOVERNANCE_VOTING_ENABLED: lockedOff('BINDING_GOVERNANCE_VOTING_ENABLED'),
  // Accounts for people under 18. The 18+ beta rule is temporary; this stays off
  // until docs/governance/under-18-rollout.md is approved and built.
  UNDER_18_ACCOUNTS_ENABLED: lockedOff('UNDER_18_ACCOUNTS_ENABLED'),
  // Asking for a date of birth: at signup instead of the "I am 18 or older" box,
  // and once from every member who has none on record (ADR 0020, section 1). Off
  // since 8 November 2026 (owner): the beta stays 18+ with the box. The code and
  // the dates already given are kept, so turning it back on is this line, in
  // review, with /rules and /privacy saying so again.
  BIRTH_DATE_ENABLED: lockedOff('BIRTH_DATE_ENABLED'),
  // Key for deriving private person keys from a provider's identifier
  // (governance/rules.ts). Only needed once NIN verification exists.
  IDENTITY_KEY_SECRET: z.string().min(32).optional(),
  // Notification emails. They go out over the same SMTP account Kratos uses for
  // sign-in codes (Resend in staging and production, Mailpit locally, see
  // docs/deployment), under the same variable names as infra/deploy/.env.example.
  // Without SMTP_CONNECTION_URI no email is sent: notifications stay in the app.
  SMTP_CONNECTION_URI: z.string().min(1).optional(),
  // A second account, used for any email the first one fails to send, except
  // promotional ones (email/mailer.ts). ZeptoMail in production, alongside Resend Free.
  // Compose passes it empty when unset.
  SMTP_BACKUP_CONNECTION_URI: optional(z.string().min(1)),
  SMTP_FROM_ADDRESS: z.email().optional(),
  SMTP_FROM_NAME: z.string().min(1).default('HeyNaija'),
  // Sign-in and sign-up codes (docs/adr/0035): Kratos hands each email to the API,
  // which sends it through this account, ZeptoMail in production (compose fills it
  // from KRATOS_SMTP_CONNECTION_URI). Without it, codes go through
  // SMTP_CONNECTION_URI. Compose passes it empty when unset.
  SIGN_IN_SMTP_CONNECTION_URI: optional(z.string().min(1)),
  // The most sign-in emails sent in a minute, across the site. More wait their turn,
  // and one still waiting when its code expires is dropped.
  // Compose passes it empty when unset.
  SIGN_IN_CODES_PER_MINUTE: z.preprocess((value) => (value === '' ? undefined : value), z.coerce.number().int().min(1).max(100_000).default(600)),
  // Kratos's admin API, on the private network only: the one place a member's
  // email address is kept, read when an email is about to be sent. Also how an
  // account being deleted is signed out everywhere and its sign-in removed.
  KRATOS_ADMIN_URL: z.url().transform((u) => u.replace(/\/$/, '')),
  // Account deletion (docs/adr/0016). Days between asking for deletion and the
  // erase, during which the member can sign in and cancel; 0 erases within the hour.
  ACCOUNT_DELETION_GRACE_DAYS: days(14, 0, 30),
  // Days HeyNaija gives itself to answer a privacy request (counsel to confirm:
  // docs/governance/counsel-log.md, C-02). Requests past it are flagged.
  PRIVACY_REQUEST_DUE_DAYS: days(30, 1, 90),
  // How long what is kept for moderation and accountability is kept, as /privacy#keep
  // says (set by the operator on 8 November 2026; counsel to confirm, C-04, C-06, C-07
  // and C-09 in docs/governance/counsel-log.md). Change the page with any of them.
  // Days the text of a deleted post is kept for moderation records before it is blanked.
  DELETED_CONTENT_RETENTION_DAYS: days(90, 1, 3650),
  // Days the private copies of images moderators took down (or kept as evidence) are
  // kept before they are deleted, unless a report about them is still open.
  TAKEN_DOWN_MEDIA_RETENTION_DAYS: days(365, 1, 3650),
  // Days an erased account's age and verification audit trail (the record that it
  // said it was 18 or older, and when) is kept after the erase.
  ERASED_AGE_RECORD_RETENTION_DAYS: days(730, 1, 3650),
  // Days the record of a privacy request is kept after it was closed.
  PRIVACY_REQUEST_RETENTION_DAYS: days(730, 1, 3650),
  // How long a notification waits for company before it is emailed, and the least
  // time between two emails to the same member, in seconds (docs/adr/0009).
  EMAIL_DIGEST_DELAY_S: z.coerce.number().int().min(0).max(3600).default(300),
  EMAIL_DIGEST_GAP_S: z.coerce.number().int().min(0).max(86_400).default(1800),
  // How often the job that finds due emails runs, in seconds.
  EMAIL_SWEEP_EVERY_S: z.coerce.number().int().min(1).max(3600).default(60),
  // Weekly highlights (docs/adr/0027). When the week's run starts: the day of the
  // week (0 is Sunday) and the hour, both in UTC. The default is Sunday at 17:00
  // UTC, 6pm in Nigeria. And how often the job that finds who is due runs, in
  // seconds. Sent only while the weeklyHighlights flag is on (docs/feature-flags.md).
  HIGHLIGHTS_WEEKDAY: z.coerce.number().int().min(0).max(6).default(0),
  HIGHLIGHTS_HOUR_UTC: z.coerce.number().int().min(0).max(23).default(17),
  HIGHLIGHTS_SWEEP_EVERY_S: z.coerce.number().int().min(10).max(3600).default(300),
  // Push notifications (docs/adr/0011): the VAPID key pair browsers subscribe
  // with, both base64url (infra/scripts/gen-dev-env.sh and infra/deploy/gen-env.sh
  // make one). Without them nothing is pushed and Settings does not offer push.
  // Changing them cuts off every browser that has subscribed until it subscribes again.
  PUSH_VAPID_PUBLIC_KEY: optional(z.string().regex(/^[\w-]{87}$/, 'a P-256 public key in base64url')),
  PUSH_VAPID_PRIVATE_KEY: optional(z.string().regex(/^[\w-]{43}$/, 'a P-256 private key in base64url')),
  // How push services can reach us about our traffic: a mailto: or https: address.
  // Defaults to WEB_PUBLIC_URL, which is enough wherever that is https.
  PUSH_CONTACT: optional(z.string().regex(/^(mailto:|https:\/\/)\S+$/, 'a mailto: or https:// address')),
  // How often the job that pushes new notifications runs, in seconds.
  PUSH_SWEEP_EVERY_S: z.coerce.number().int().min(1).max(600).default(10),
  // Push to the Android app (docs/adr/0023): the Firebase project's service
  // account key, the JSON file its console downloads, in base64 so that it is one
  // line. Without it the app is not offered push; browsers are unaffected.
  FCM_SERVICE_ACCOUNT: optional(fcmServiceAccount),
  // The iOS app (docs/adr/0026): HeyNaija's Apple developer team, and one key made in
  // its account with Apple Push Notifications service and Sign in with Apple
  // switched on, the .p8 file in base64. With them the server pushes to the iOS app
  // and revokes Sign in with Apple when an account is erased; without them the iOS
  // app is not offered push. Set all three, or none.
  APPLE_TEAM_ID: optional(appleId('team ID')),
  APPLE_KEY_ID: optional(appleId('key ID')),
  APPLE_PRIVATE_KEY: optional(applePrivateKey),
  // The iOS app's bundle ID: where APNs delivers, and Sign in with Apple's client.
  APPLE_BUNDLE_ID: z.preprocess((value) => (value === '' ? undefined : value), z.string().regex(/^[\w-]+(\.[\w-]+)+$/, 'a bundle ID').default('ng.heynaija.app')),
  // Safety (docs/safety/abuse-material-scanning.md). Where alerts about matched
  // uploads and reports of illegal content are emailed; without it they are only
  // logged. Needs the SMTP settings above.
  SAFETY_ALERT_EMAIL: optional(z.email()),
  // The upload scanners: with either, every upload is hash-matched before it is
  // published; with both, both are asked; with neither every image passes and
  // every video is held. Arachnid Shield (the Canadian Centre for Child Protection's
  // free API): the API username and password from shield.projectarachnid.com.
  ARACHNID_SHIELD_USERNAME: optional(z.string().min(1)),
  ARACHNID_SHIELD_PASSWORD: optional(z.string().min(1)),
  // Only if Shield gives a different address.
  ARACHNID_SHIELD_URL: optional(z.url().transform((u) => u.replace(/\/$/, ''))),
  // PhotoDNA's key, once Microsoft has approved us.
  PHOTODNA_SUBSCRIPTION_KEY: optional(z.string().min(1)),
  // Only if Microsoft's documentation gives a different Match address.
  PHOTODNA_MATCH_URL: optional(z.url()),
  // Purging taken-down images from Cloudflare's cache: the heynaija.ng zone and an
  // API token allowed only Zone → Cache Purge. Without them nothing is purged.
  CLOUDFLARE_ZONE_ID: optional(z.string().regex(/^[0-9a-f]{32}$/, 'a Cloudflare zone ID')),
  CLOUDFLARE_PURGE_TOKEN: optional(z.string().min(1)),
  // The media bucket's public custom domain (nginx serves it under /media too), so
  // a purge also clears copies cached under that address.
  MEDIA_ORIGIN: optional(z.url().transform((u) => u.replace(/\/$/, ''))),
  // Video posts (docs/adr/0019): limits and trust rules, defaults as the ADR recommends.
  ...videoEnvShape,
  // Gists (docs/adr/0017) are switched by the `gists` feature flag
  // (docs/feature-flags.md), and only ever on with LiveKit configured.
  // The LiveKit server. The URL is what browsers connect to (ws:// or wss://), and
  // the key and secret sign tokens and server calls. Webhooks may be signed with a
  // key of their own; without one the API key is used. Empty means Gists are off.
  LIVEKIT_URL: optional(z.string().regex(/^wss?:\/\/\S+$/, 'a ws:// or wss:// address').transform((u) => u.replace(/\/$/, ''))),
  LIVEKIT_API_KEY: optional(z.string().min(1)),
  LIVEKIT_API_SECRET: optional(z.string().min(32)),
  LIVEKIT_WEBHOOK_KEY: optional(z.string().min(1)),
  LIVEKIT_WEBHOOK_SECRET: optional(z.string().min(32)),
  // Gists limits (docs/adr/0017 section 4a); a load test sets the real numbers.
  GISTS_MAX_COHOSTS: z.coerce.number().int().min(0).max(10).default(2),
  GISTS_MAX_SPEAKERS: z.coerce.number().int().min(0).max(50).default(10),
  GISTS_LISTENER_CAP: z.coerce.number().int().min(1).max(10_000).default(200),
  // Games, chess (docs/adr/0028). The key that encrypts members' Lichess tokens at
  // rest: 32 bytes as 64 hex characters (`openssl rand -hex 32`). Without it linking
  // a Lichess account is not available. Losing it means everyone links again.
  GAMES_TOKEN_KEY: optional(z.string().regex(/^[0-9a-f]{64}$/i, '64 hex characters')),
  // Where Lichess is; the end-to-end tests point it at a stand-in.
  LICHESS_URL: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z
      .url()
      .default('https://lichess.org')
      .transform((u) => u.replace(/\/$/, '')),
  ),
  // Games, Keno (docs/adr/0028, phase 4): how often the shared draw is made, and
  // how many free tokens (one ticket each) a member gets a day, Lagos time.
  KENO_DRAW_EVERY_MS: z.coerce.number().int().min(10_000).max(3_600_000).default(300_000),
  KENO_DAILY_TOKENS: z.coerce.number().int().min(1).max(500).default(20),
  // Games, chess tournaments (docs/adr/0028, phase 6): how often a live Lichess
  // tournament's standings are read. Two minutes; the end-to-end tests make it shorter.
  CHESS_STANDINGS_EVERY_MS: z.coerce.number().int().min(5_000).max(3_600_000).default(120_000),
  // The sitemap (docs/adr/0045): how long where its pages end, and each page, are
  // kept before they are worked out again. An hour; the end-to-end tests make it shorter.
  SITEMAP_KEPT_MS: z.coerce.number().int().min(1_000).max(86_400_000).default(3_600_000),
  // Keke, HeyNaija's help bot (docs/adr/0030). Either key turns it on; with neither
  // it is off everywhere, whatever the keke flag says. With ANTHROPIC_API_KEY,
  // Claude Haiku 5.5 is asked directly at Anthropic; with OPENROUTER_API_KEY,
  // DeepSeek V4.1 Flash (the kekeDeepSeek flag) and, without an Anthropic key,
  // Claude Haiku 5.5 go through OpenRouter. The base URLs are for tests' stand-ins.
  ANTHROPIC_API_KEY: optional(z.string().min(1)),
  ANTHROPIC_BASE_URL: optional(z.url().transform((u) => u.replace(/\/$/, ''))),
  OPENROUTER_API_KEY: optional(z.string().min(1)),
  OPENROUTER_BASE_URL: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z
      .url()
      .default('https://openrouter.ai/api/v1')
      .transform((u) => u.replace(/\/$/, '')),
  ),
  // What Keke may spend on its model in a calendar month (UTC), in US dollars. At
  // the cap it stops answering until the next month, and the operators are emailed once.
  KEKE_MONTHLY_BUDGET_USD: z.preprocess((value) => (value === '' ? undefined : value), z.coerce.number().min(0).max(1000).default(10)),
  // Who is emailed when Keke reaches its cap. Without it, SAFETY_ALERT_EMAIL; without
  // either it is only logged. Needs the SMTP settings above.
  KEKE_ALERT_EMAIL: optional(z.email()),
  // GIF providers' client keys (docs/deployment/gifs.md), handed to the mobile apps at
  // GET /v1/gifs/settings. The web app reads the same two settings for browsers. The API
  // never calls a provider itself.
  GIPHY_API_KEY: gifKey,
  KLIPY_API_KEY: gifKey,
  // Lets browsers subscribe with an http://127.0.0.1 address, for the end-to-end
  // tests' stand-in push service. Only allowed while WEB_PUBLIC_URL is on this machine.
  PUSH_ALLOW_LOOPBACK: z
    .enum(['false', 'true'])
    .default('false')
    .transform((value) => value === 'true'),
})

// A deletion is a privacy request too: erasing after its answer is due would be late every time.
const graceWithinDue = (
  env: { ACCOUNT_DELETION_GRACE_DAYS: number; PRIVACY_REQUEST_DUE_DAYS: number },
  ctx: z.RefinementCtx,
) => {
  if (env.ACCOUNT_DELETION_GRACE_DAYS > env.PRIVACY_REQUEST_DUE_DAYS) {
    ctx.addIssue({ code: 'custom', path: ['ACCOUNT_DELETION_GRACE_DAYS'], message: 'ACCOUNT_DELETION_GRACE_DAYS must not be more than PRIVACY_REQUEST_DUE_DAYS' })
  }
}

const checked = schema.superRefine((env, ctx) => {
  graceWithinDue(env, ctx)
  if (env.SMTP_CONNECTION_URI && !env.SMTP_FROM_ADDRESS) {
    ctx.addIssue({ code: 'custom', path: ['SMTP_FROM_ADDRESS'], message: 'SMTP_FROM_ADDRESS is required when SMTP_CONNECTION_URI is set' })
  }
  if (env.SMTP_BACKUP_CONNECTION_URI && !env.SMTP_CONNECTION_URI) {
    ctx.addIssue({ code: 'custom', path: ['SMTP_BACKUP_CONNECTION_URI'], message: 'SMTP_BACKUP_CONNECTION_URI needs SMTP_CONNECTION_URI: it is only a backup' })
  }
  if (Boolean(env.ARACHNID_SHIELD_USERNAME) !== Boolean(env.ARACHNID_SHIELD_PASSWORD)) {
    ctx.addIssue({ code: 'custom', path: ['ARACHNID_SHIELD_PASSWORD'], message: 'set both ARACHNID_SHIELD_USERNAME and ARACHNID_SHIELD_PASSWORD, or neither' })
  }
  if (Boolean(env.PUSH_VAPID_PUBLIC_KEY) !== Boolean(env.PUSH_VAPID_PRIVATE_KEY)) {
    ctx.addIssue({ code: 'custom', path: ['PUSH_VAPID_PRIVATE_KEY'], message: 'set both PUSH_VAPID_PUBLIC_KEY and PUSH_VAPID_PRIVATE_KEY, or neither' })
  }
  if (env.PUSH_VAPID_PUBLIC_KEY && !env.PUSH_CONTACT && !env.WEB_PUBLIC_URL.startsWith('https://')) {
    ctx.addIssue({ code: 'custom', path: ['PUSH_CONTACT'], message: 'PUSH_CONTACT is required when WEB_PUBLIC_URL is not https' })
  }
  if (Boolean(env.CLOUDFLARE_ZONE_ID) !== Boolean(env.CLOUDFLARE_PURGE_TOKEN)) {
    ctx.addIssue({ code: 'custom', path: ['CLOUDFLARE_PURGE_TOKEN'], message: 'set both CLOUDFLARE_ZONE_ID and CLOUDFLARE_PURGE_TOKEN, or neither' })
  }
  if (env.KEKE_ALERT_EMAIL && !env.SMTP_CONNECTION_URI) {
    ctx.addIssue({ code: 'custom', path: ['KEKE_ALERT_EMAIL'], message: 'KEKE_ALERT_EMAIL needs SMTP_CONNECTION_URI to send anything' })
  }
  if (env.SAFETY_ALERT_EMAIL && !env.SMTP_CONNECTION_URI) {
    ctx.addIssue({ code: 'custom', path: ['SAFETY_ALERT_EMAIL'], message: 'SAFETY_ALERT_EMAIL needs SMTP_CONNECTION_URI to send anything' })
  }
  if (Boolean(env.LIVEKIT_WEBHOOK_KEY) !== Boolean(env.LIVEKIT_WEBHOOK_SECRET)) {
    ctx.addIssue({ code: 'custom', path: ['LIVEKIT_WEBHOOK_SECRET'], message: 'set both LIVEKIT_WEBHOOK_KEY and LIVEKIT_WEBHOOK_SECRET, or neither' })
  }
  const apple = [env.APPLE_TEAM_ID, env.APPLE_KEY_ID, env.APPLE_PRIVATE_KEY].filter(Boolean).length
  if (apple !== 0 && apple !== 3) {
    ctx.addIssue({ code: 'custom', path: ['APPLE_PRIVATE_KEY'], message: 'set APPLE_TEAM_ID, APPLE_KEY_ID and APPLE_PRIVATE_KEY together, or none of them' })
  }
  if (Boolean(env.LIVEKIT_API_KEY) !== Boolean(env.LIVEKIT_API_SECRET)) {
    ctx.addIssue({ code: 'custom', path: ['LIVEKIT_API_SECRET'], message: 'set both LIVEKIT_API_KEY and LIVEKIT_API_SECRET, or neither' })
  }
  // A 13 to 17 year old is admitted by their date of birth; the box says only "18 or older".
  if (env.UNDER_18_ACCOUNTS_ENABLED && !env.BIRTH_DATE_ENABLED) {
    ctx.addIssue({ code: 'custom', path: ['UNDER_18_ACCOUNTS_ENABLED'], message: 'UNDER_18_ACCOUNTS_ENABLED needs BIRTH_DATE_ENABLED' })
  }
  if (env.PUSH_ALLOW_LOOPBACK && new URL(env.WEB_PUBLIC_URL).hostname !== '127.0.0.1') {
    ctx.addIssue({ code: 'custom', path: ['PUSH_ALLOW_LOOPBACK'], message: 'PUSH_ALLOW_LOOPBACK is only for a WEB_PUBLIC_URL on 127.0.0.1' })
  }
})

export type Env = z.infer<typeof schema>

/** The Apple key, when all of it is set. */
export const appleKey = (env: Pick<Env, 'APPLE_TEAM_ID' | 'APPLE_KEY_ID' | 'APPLE_PRIVATE_KEY' | 'APPLE_BUNDLE_ID'>): AppleKey | null =>
  env.APPLE_TEAM_ID && env.APPLE_KEY_ID && env.APPLE_PRIVATE_KEY
    ? { teamId: env.APPLE_TEAM_ID, keyId: env.APPLE_KEY_ID, privateKey: env.APPLE_PRIVATE_KEY, bundleId: env.APPLE_BUNDLE_ID }
    : null

export const loadEnv = (source: Record<string, string | undefined> = process.env): Env => checked.parse(source)

const privacyTool = schema
  .pick({
    DATABASE_URL: true,
    REDIS_URL: true,
    KRATOS_ADMIN_URL: true,
    WEB_PUBLIC_URL: true,
    ACCOUNT_DELETION_GRACE_DAYS: true,
    PRIVACY_REQUEST_DUE_DAYS: true,
    SMTP_CONNECTION_URI: true,
    SMTP_BACKUP_CONNECTION_URI: true,
    SMTP_FROM_ADDRESS: true,
    SMTP_FROM_NAME: true,
  })
  .superRefine(graceWithinDue)

export type PrivacyToolEnv = z.infer<typeof privacyTool>

/**
 * What the privacy-request command (src/cli/privacy-request.ts) needs. It asks for
 * erasures but never does one, so it has no storage or CDN keys to be given.
 */
export const loadPrivacyToolEnv = (source: Record<string, string | undefined> = process.env): PrivacyToolEnv =>
  privacyTool.parse(source)
