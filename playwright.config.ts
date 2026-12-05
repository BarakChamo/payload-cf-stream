import { rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { fileURLToPath } from 'node:url'

import { defineConfig, devices } from '@playwright/test'

import { dnsOverHttpsEnabled, resolveOverHttps } from './test/helpers/dns-over-https.js'

/** @description Whether an environment variable is set to a non-empty value. */
const isSet = (value: string | undefined): value is string => value !== undefined && value !== ''

/**
 * @description E2E tests run the dev app against the fake of `VIDEO_PROVIDER` (default `cloudflare`; no account
 * needed). Set E2E_REAL_PROVIDER=1 to run against the provider account in .env instead.
 */
const real = process.env.E2E_REAL_PROVIDER === '1'
const provider = isSet(process.env.VIDEO_PROVIDER) ? process.env.VIDEO_PROVIDER : 'cloudflare'

/**
 * @description A currently free TCP port, so runs never collide with other dev servers on this
 * machine.
 */
const freePort = async () =>
	new Promise<number>((resolve, reject) => {
		const server = createServer()
		server.once('error', reject)
		server.listen(0, '127.0.0.1', () => {
			const address = server.address()
			if (address === null || typeof address === 'string') {
				reject(new Error('Expected a TCP address'))
				return
			}
			server.close(() => {
				resolve(address.port)
			})
		})
	})

const PROVIDER_HOSTS: Record<string, string[]> = {
	bunny: [
		'video.bunnycdn.com',
		'player.mediadelivery.net',
		'iframe.mediadelivery.net',
		'assets.mediadelivery.net',
		process.env.BUNNY_STREAM_CDN_HOSTNAME ?? '',
	],
	cloudflare: ['upload.cloudflarestream.com', 'api.cloudflare.com', 'embed.cloudflarestream.com'],
	mux: [
		'api.mux.com',
		'stream.mux.com',
		'image.mux.com',
		'player.mux.com',
		'storage.googleapis.com',
	],
}

/**
 * @description Chromium's host mapping to the addresses DNS-over-HTTPS returns for the provider's
 * hosts.
 */
const resolveHostRules = async (): Promise<string[]> => {
	const endpoint = process.env.VIDEO_LIVE_DNS_OVER_HTTPS_URL
	const rules = await Promise.all(
		(PROVIDER_HOSTS[provider] ?? []).filter(Boolean).map(async (host) =>
			resolveOverHttps(host, isSet(endpoint) ? endpoint : undefined).then(
				({ addresses }) => `MAP ${host} ${addresses[0]}`,
				() => '',
			),
		),
	)
	return rules.filter(Boolean)
}

/** @description The run's environment, ports and DNS mapping, prepared before the config is built. */
const prepareRun = async () => {
	if (real) {
		// The account in .env (and VIDEO_LIVE_DNS_OVER_HTTPS)
		await import('./test/helpers/env.js')
	}

	// The config is evaluated in the main process first (E2E_PORT unset) and again in each worker.
	if (!isSet(process.env.E2E_PORT)) {
		// Start every run from an empty database, so schema changes never meet stale tables.
		const db = new URL(`dev/${real ? 'e2e-real.db' : 'e2e.db'}`, import.meta.url)
		for (const suffix of ['', '-journal', '-shm', '-wal']) {
			await rm(new URL(db.href + suffix), { force: true })
		}
	}

	// Chosen once in the main process; workers inherit them through the environment.
	if (!isSet(process.env.E2E_PORT)) {
		process.env.E2E_PORT = String(await freePort())
	}
	const fakePort = isSet(process.env.E2E_FAKE_PORT)
		? process.env.E2E_FAKE_PORT
		: String(await freePort())
	process.env.E2E_FAKE_PORT = fakePort

	/**
	 * @description VIDEO_LIVE_DNS_OVER_HTTPS=true (real-provider runs only): for networks whose DNS returns fake
	 * answers for provider hosts. The dev server preloads the DoH lookup, and Chromium gets the
	 * provider's hosts mapped to the addresses DoH returns.
	 */
	const doh = real && dnsOverHttpsEnabled()
	return {
		doh,
		fakePort,
		hostRules: doh ? await resolveHostRules() : [],
		port: Number(process.env.E2E_PORT),
	}
}

const { doh, fakePort, hostRules, port } = await prepareRun()
const dohPreload = `--import ${fileURLToPath(new URL('test/helpers/dns-over-https.ts', import.meta.url))}`

export default defineConfig({
	forbidOnly: isSet(process.env.CI),
	fullyParallel: false,
	projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
	reporter: isSet(process.env.CI) ? 'github' : 'list',
	retries: isSet(process.env.CI) ? 1 : 0,
	testDir: './test/e2e',
	testMatch: '**/*.e2e.ts',
	timeout: real ? 600_000 : 120_000,
	use: {
		baseURL: `http://localhost:${port}`,
		...(hostRules.length > 0
			? { launchOptions: { args: [`--host-resolver-rules=${hostRules.join(', ')}`] } }
			: {}),
		trace: 'retain-on-failure',
	},
	webServer: {
		command: `npx tsx scripts/dev.ts --port ${port}`,
		env: {
			// Force tus for files > 1MB
			CLOUDFLARE_STREAM_DIRECT_UPLOAD_MAX_BYTES: '1048576',
			// Visitors without a session stay logged out (autoLogin would make them the dev admin), so the
			// frontend tests see what real visitors see. The admin tests sign in through the form.
			DEV_AUTOLOGIN: '0',
			// Mux: files > 512KiB go in several Content-Range PUTs
			MUX_UPLOAD_CHUNK_SIZE: '524288',
			VIDEO_FAKE: real ? '0' : '1',
			VIDEO_FAKE_DELAY_MS: '1500',
			VIDEO_FAKE_PORT: fakePort,
			VIDEO_PROVIDER: provider,
			DEV_DB_FILE: real ? 'e2e-real.db' : 'e2e.db',
			NEXT_DIST_DIR: real ? '.next-e2e-real' : '.next-e2e',
			// A real run touches only the selected provider's account, even when .env has several.
			...(real
				? Object.fromEntries(
						Object.entries({
							bunny: 'BUNNY_STREAM_LIBRARY_ID',
							cloudflare: 'CLOUDFLARE_ACCOUNT_ID',
							mux: 'MUX_TOKEN_ID',
						})
							.filter(([id]) => id !== provider)
							.map(([, variable]) => [variable, '']),
					)
				: {}),
			...(doh
				? { NODE_OPTIONS: [process.env.NODE_OPTIONS, dohPreload].filter(Boolean).join(' ') }
				: {}),
		},
		reuseExistingServer: false,
		timeout: 300_000,
		url: `http://localhost:${port}/admin`,
	},
	workers: 1,
})
