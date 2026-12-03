import { defineConfig, devices } from '@playwright/test'
import { env, root } from './lib/env.ts'
import { SITE_WIDE_FLAGS } from './lib/site-wide.ts'

const GOOGLE = /google-auth\.spec\.ts/

// See docs/e2e.md. Runs against the local dev stack; reuses the dev servers when
// they are already up, and starts them otherwise.
export default defineConfig({
  testDir: './tests',
  globalSetup: './global-setup.ts',
  // Every test makes its own members, so tests can run side by side. Two workers
  // locally: more than that overloads `next dev` and sign-ups start timing out. CI
  // runs the built app (`next start`), which has no such limit, so it uses three.
  // `pnpm e2e --workers=<n>` tries another number.
  fullyParallel: true,
  workers: process.env.CI ? 3 : 2,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : [['list']],
  use: {
    baseURL: env.baseUrl,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    actionTimeout: 15_000,
    navigationTimeout: 45_000,
  },
  // The Google tests restart Kratos with a local test issuer in place of Google,
  // which would cut off other tests' sign-ins, so they run once the rest are done.
  // Depending on desktop and mobile means `pnpm e2e google-auth` runs those in
  // full first; `pnpm e2e:google` runs only the Google tests.
  // A test that switches a feature flag for the whole site (lib/site-wide.ts) would
  // switch it off for any test running beside it, so those run in `flags`, once the
  // desktop and mobile suites are done and before the Google ones. Naming one in
  // `pnpm e2e` runs it alone instead (lib/cli-args.ts, projectArgs).
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] }, testIgnore: [GOOGLE, SITE_WIDE_FLAGS] },
    { name: 'mobile', use: { ...devices['Pixel 7'] }, grep: /@mobile/, testIgnore: [GOOGLE, SITE_WIDE_FLAGS] },
    { name: 'flags', use: { ...devices['Desktop Chrome'] }, testMatch: SITE_WIDE_FLAGS, dependencies: ['desktop', 'mobile'] },
    { name: 'google', use: { ...devices['Desktop Chrome'] }, testMatch: GOOGLE, dependencies: ['desktop', 'mobile', 'flags'] },
    { name: 'google-mobile', use: { ...devices['Pixel 7'] }, grep: /@mobile/, testMatch: GOOGLE, dependencies: ['google'] },
  ],
  webServer: [
    {
      command: 'pnpm dev:api',
      cwd: root,
      url: `${env.apiUrl}/healthz`,
      reuseExistingServer: true,
      timeout: 120_000,
    },
    {
      command: 'pnpm dev:web',
      cwd: root,
      url: env.baseUrl,
      reuseExistingServer: true,
      timeout: 180_000,
    },
  ],
})
