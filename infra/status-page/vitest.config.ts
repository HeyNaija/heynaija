import { cloudflareTest } from '@cloudflare/vitest-plugin'
import { defineConfig } from 'vitest/config'

// The Worker's tests run in Cloudflare's own runtime (workerd), with the Durable Object,
// its SQLite storage and the cache, as deployed. Every key here is made up for the tests.
export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: './wrangler.toml' },
      remoteBindings: false,
      miniflare: {
        bindings: {
          STATUS_KEY_STAGING: '1'.repeat(64),
          STATUS_KEY_PRODUCTION: '2'.repeat(64),
          STATUS_KEY_VIDEO_WORKER: '3'.repeat(64),
          GITHUB_TOKEN: 'github-test-token',
          ACCESS_TEAM_DOMAIN: 'heynaija-test.cloudflareaccess.com',
          ACCESS_AUD: 'test-audience',
        },
      },
    }),
  ],
})
