import { defineConfig, devices } from '@playwright/test'

/**
 * E2E tests run the dev app against the built-in fake Cloudflare Stream server (no account needed).
 * Set E2E_REAL_CLOUDFLARE=1 to run against the Cloudflare account in .env instead.
 */
const port = Number(process.env.E2E_PORT || 3100)
const real = process.env.E2E_REAL_CLOUDFLARE === '1'

export default defineConfig({
  forbidOnly: Boolean(process.env.CI),
  fullyParallel: false,
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  reporter: process.env.CI ? 'github' : 'list',
  retries: process.env.CI ? 1 : 0,
  testDir: './test/e2e',
  testMatch: '**/*.e2e.ts',
  timeout: real ? 600_000 : 120_000,
  use: {
    baseURL: `http://localhost:${port}`,
    trace: 'retain-on-failure',
  },
  webServer: {
    command: `npx tsx scripts/dev.ts --port ${port}`,
    env: {
      CF_STREAM_DIRECT_UPLOAD_MAX_BYTES: '1048576', // force tus for files > 1MB
      CF_STREAM_FAKE: real ? '0' : '1',
      CF_STREAM_FAKE_DELAY_MS: '1500',
      CF_STREAM_FAKE_PORT: '4871',
      DEV_DB_FILE: real ? 'e2e-real.db' : 'e2e.db',
    },
    reuseExistingServer: false,
    timeout: 300_000,
    url: `http://localhost:${port}/admin`,
  },
  workers: 1,
})
