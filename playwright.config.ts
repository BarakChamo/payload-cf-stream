import { defineConfig, devices } from '@playwright/test'
import { rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { fileURLToPath } from 'node:url'

import { dnsOverHttpsEnabled, resolveOverHttps } from './test/helpers/dns-over-https.js'

/**
 * E2E tests run the dev app against the fake of `VIDEO_PROVIDER` (default `cloudflare`; no account
 * needed). Set E2E_REAL_PROVIDER=1 to run against the provider account in .env instead.
 */
const real = process.env.E2E_REAL_PROVIDER === '1'
const provider = process.env.VIDEO_PROVIDER || 'cloudflare'
if (real) {
  await import('./test/helpers/env.js') // the account in .env (and VIDEO_LIVE_DNS_OVER_HTTPS)
}

/** A currently free TCP port, so runs never collide with other dev servers on this machine. */
const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number }
      server.close(() => resolve(port))
    })
  })

// The config is evaluated in the main process first (E2E_PORT unset) and again in each worker.
if (!process.env.E2E_PORT) {
  // Start every run from an empty database, so schema changes never meet stale tables.
  const db = new URL(`./dev/${real ? 'e2e-real.db' : 'e2e.db'}`, import.meta.url)
  for (const suffix of ['', '-journal', '-shm', '-wal']) {
    rmSync(new URL(db.href + suffix), { force: true })
  }
}

// Chosen once in the main process; workers inherit them through the environment.
process.env.E2E_PORT ||= String(await freePort())
process.env.E2E_FAKE_PORT ||= String(await freePort())
const port = Number(process.env.E2E_PORT)

/**
 * VIDEO_LIVE_DNS_OVER_HTTPS=true (real-provider runs only): for networks whose DNS returns fake
 * answers for provider hosts. The dev server preloads the DoH lookup, and Chromium gets the
 * provider's hosts mapped to the addresses DoH returns.
 */
const doh = real && dnsOverHttpsEnabled()
const PROVIDER_HOSTS: Record<string, string[]> = {
  bunny: ['video.bunnycdn.com', 'player.mediadelivery.net', 'iframe.mediadelivery.net', 'assets.mediadelivery.net', process.env.BUNNY_STREAM_CDN_HOSTNAME ?? ''],
  cloudflare: ['upload.cloudflarestream.com', 'api.cloudflare.com', 'embed.cloudflarestream.com'],
  mux: ['api.mux.com', 'stream.mux.com', 'image.mux.com', 'player.mux.com', 'storage.googleapis.com'],
}
const hostRules = doh
  ? (
      await Promise.all(
        (PROVIDER_HOSTS[provider] ?? []).filter(Boolean).map((host) =>
          resolveOverHttps(host, process.env.VIDEO_LIVE_DNS_OVER_HTTPS_URL || undefined).then(
            ({ addresses }) => `MAP ${host} ${addresses[0]}`,
            () => '',
          ),
        ),
      )
    ).filter(Boolean)
  : []
const dohPreload = `--import ${fileURLToPath(new URL('./test/helpers/dns-over-https.ts', import.meta.url))}`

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
    ...(hostRules.length ? { launchOptions: { args: [`--host-resolver-rules=${hostRules.join(', ')}`] } } : {}),
    trace: 'retain-on-failure',
  },
  webServer: {
    command: `npx tsx scripts/dev.ts --port ${port}`,
    env: {
      CLOUDFLARE_STREAM_DIRECT_UPLOAD_MAX_BYTES: '1048576', // force tus for files > 1MB
      // Visitors without a session stay logged out (autoLogin would make them the dev admin), so the
      // frontend tests see what real visitors see. The admin tests sign in through the form.
      DEV_AUTOLOGIN: '0',
      MUX_UPLOAD_CHUNK_SIZE: '524288', // Mux: files > 512KiB go in several Content-Range PUTs
      VIDEO_FAKE: real ? '0' : '1',
      VIDEO_FAKE_DELAY_MS: '1500',
      VIDEO_FAKE_PORT: process.env.E2E_FAKE_PORT,
      VIDEO_PROVIDER: provider,
      DEV_DB_FILE: real ? 'e2e-real.db' : 'e2e.db',
      NEXT_DIST_DIR: real ? '.next-e2e-real' : '.next-e2e',
      // A real run touches only the selected provider's account, even when .env has several.
      ...(real
        ? Object.fromEntries(
            Object.entries({ bunny: 'BUNNY_STREAM_LIBRARY_ID', cloudflare: 'CLOUDFLARE_ACCOUNT_ID', mux: 'MUX_TOKEN_ID' })
              .filter(([id]) => id !== provider)
              .map(([, variable]) => [variable, '']),
          )
        : {}),
      ...(doh ? { NODE_OPTIONS: [process.env.NODE_OPTIONS, dohPreload].filter(Boolean).join(' ') } : {}),
    },
    reuseExistingServer: false,
    timeout: 300_000,
    url: `http://localhost:${port}/admin`,
  },
  workers: 1,
})
