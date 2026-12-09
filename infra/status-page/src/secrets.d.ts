// The Worker's secrets (`wrangler secret put`, docs/deployment/status-page.md). Not in
// wrangler.toml, so `wrangler types` does not know them. Any of them may be missing.

interface StatusPageSecrets {
  STATUS_KEY_STAGING?: string
  STATUS_KEY_PRODUCTION?: string
  STATUS_KEY_VIDEO_WORKER?: string
  /** Fine-grained, read-only, for HeyNaija/heynaija only. */
  GITHUB_TOKEN?: string
  /** Cloudflare Access: the team's domain (<team>.cloudflareaccess.com) and the ops application's AUD tag. */
  ACCESS_TEAM_DOMAIN?: string
  ACCESS_AUD?: string
}

interface Env extends StatusPageSecrets {}

declare namespace Cloudflare {
  interface Env extends StatusPageSecrets {}
}
