/**
 * @description The Payload test harness: boots a real Payload instance with the plugin against a
 * throwaway database and a provider fake. Also re-exports the harness vocabulary
 * (`./payloadContext.js`) and document helpers (`./payloadDocs.js`), so suites import one module.
 */
import { setTimeout as sleep } from 'node:timers/promises'

import { buildConfig, getPayload, handleEndpoints } from 'payload'
import type { Payload } from 'payload'

import { envOr } from '../../dev/helpers/env.js'
import type { VideoProvider } from '../../src/core/provider.js'
import { videoPlugin } from '../../src/index.js'
import type { BunnyStreamProvider } from '../../src/providers/bunny/provider.js'
import type { CloudflareStreamProvider } from '../../src/providers/cloudflare/provider.js'
import type { MuxVideoProvider } from '../../src/providers/mux/provider.js'
import type { FakeBunnyStream } from '../../src/testing/bunny.js'
import type { FakeCloudflareStream } from '../../src/testing/cloudflare.js'
import { FAKE_PROVIDERS } from '../../src/testing/index.js'
import type { FakeProviderId } from '../../src/testing/index.js'
import type { FakeMux } from '../../src/testing/mux.js'
import type { FakeProviderServer } from '../../src/testing/types.js'
import { createTestDatabase } from './db.js'
import { defined } from './defined.js'
import { isRole, Posts, SERVER_URL, testProvider, USERS, Users } from './payloadContext.js'
import type { Role, SetupOptions, TestContext } from './payloadContext.js'
import { typed } from './typed.js'

export {
	CAPABILITIES,
	offlineProvider,
	Posts,
	SERVER_URL,
	SKIP_SYNC,
	SLUG,
	testProvider,
	USERS,
	Users,
} from './payloadContext.js'
export type { SetupOptions, TestContext } from './payloadContext.js'
export { assetOf, createVideoDoc, pendingId, waitFor } from './payloadDocs.js'

const isOptionsFactory = (
	options: SetupOptions['providerOptions'],
): options is (fake: FakeProviderServer<object>) => object => typeof options === 'function'

const login = async (payload: Payload, role: Role): Promise<string> => {
	const user = USERS[role]
	await payload.create({ collection: 'users', data: user, overrideAccess: true })
	const result = await payload.login({
		collection: 'users',
		data: { email: user.email, password: user.password },
		overrideAccess: true,
	})
	return defined(result.token, `${role} token`)
}

/**
 * @description Closes the database and fake. Postgres: idle clients get "terminating connection due
 * to administrator command" when the throwaway server stops – swallow those so they don't surface
 * as unhandled errors.
 */
const shutdown = async (payload: Payload): Promise<void> => {
	interface PgClient {
		on?: (e: string, fn: () => void) => void
	}
	interface Pool {
		_clients?: PgClient[]
		end?: () => Promise<void>
		on?: (e: string, fn: () => void) => void
		totalCount?: number
	}
	const { pool } = typed<{ pool?: Pool }>(payload.db)
	pool?.on?.('error', () => {})
	// oxlint-disable-next-line eslint/no-underscore-dangle -- pg's Pool keeps its clients in this private field; there is no public accessor
	for (const client of pool?._clients ?? []) {
		client.on?.('error', () => {})
	}
	await payload.destroy().catch(() => {})
	await pool?.end?.().catch(() => {})
	const busy = () => (pool?.totalCount ?? 0) > 0
	for (let i = 0; i < 100 && busy(); i += 1) {
		await sleep(20)
	}
}

const setup = async <F extends FakeProviderServer<object>, P extends VideoProvider>(
	providerId: FakeProviderId,
	{
		configOverrides = {},
		db,
		extraProviders = [],
		fakeOptions,
		pluginOptions = {},
		providerOptions = {},
	}: SetupOptions,
): Promise<TestContext<F, P>> => {
	const entry = FAKE_PROVIDERS[providerId]
	const fake = typed<F>(await entry.create({ processingDelayMs: 50, ...fakeOptions }).start())
	const overrides = isOptionsFactory(providerOptions) ? providerOptions(fake) : providerOptions
	const provider = typed<P>(entry.provider(fake.providerOptions, overrides))
	const database = await createTestDatabase(db)

	const config = await buildConfig({
		admin: { user: 'users' },
		collections: [Users, Posts],
		db: database.adapter,
		plugins: [
			videoPlugin({
				collection: {
					override: (collection) => ({
						...collection,
						access: {
							create: isRole('admin', 'editor'),
							delete: isRole('admin'),
							read: () => true,
							update: isRole('admin', 'editor'),
						},
					}),
				},
				...pluginOptions,
				providers: [provider, ...extraProviders],
			}),
		],
		secret: envOr('PAYLOAD_SECRET', 'test-secret'),
		serverURL: SERVER_URL,
		telemetry: false,
		typescript: { autoGenerate: false },
		...configOverrides,
	})

	// Default cache key on purpose: `handleEndpoints({ config })` resolves Payload via `getPayload({ config })`,
	// so both must share the same cached instance (each vitest file runs in its own worker).
	const payload = await getPayload({ config })

	// Sequential on purpose: the users are created (and log in) one after the other, in this order.
	const tokens: Record<Role, string> = {
		admin: await login(payload, 'admin'),
		editor: await login(payload, 'editor'),
		viewer: await login(payload, 'viewer'),
	}

	const api: TestContext['api'] = async (method, path, options = {}) => {
		const headers: Record<string, string> = { ...options.headers }
		let body: BodyInit | undefined
		if (options.body !== undefined) {
			if (
				typeof options.body === 'string' ||
				options.body instanceof FormData ||
				options.body instanceof Blob ||
				options.body instanceof URLSearchParams
			) {
				body = options.body
			} else {
				body = JSON.stringify(options.body)
				headers['content-type'] ??= 'application/json'
			}
		}
		if (options.as) {
			headers.authorization = `JWT ${tokens[options.as]}`
		}
		const request = new Request(`${SERVER_URL}/api${path}`, { body, headers, method })
		return handleEndpoints({ config: payload.config, request })
	}

	return {
		api,
		cleanup: async () => {
			await shutdown(payload)
			await fake.stop()
			await database.cleanup()
		},
		config: payload.config,
		db: database.kind,
		fake,
		payload,
		provider,
		providerId: provider.id,
		tokens,
	}
}

/**
 * @description Boots a real Payload instance (with the plugin) against a throwaway local database
 * and the fake of the provider selected by `TEST_PROVIDER`.
 */
export const setupTestPayload = async (options: SetupOptions = {}): Promise<TestContext> =>
	setup(testProvider(), options)

/**
 * @description Like `setupTestPayload`, always with Cloudflare Stream (for the Cloudflare-specific
 * suites).
 */
export const setupCloudflarePayload = async (
	options: SetupOptions = {},
): Promise<TestContext<FakeCloudflareStream, CloudflareStreamProvider>> =>
	setup('cloudflare', options)

/** @description Like `setupTestPayload`, always with Bunny Stream (for the Bunny-specific suites). */
export const setupBunnyPayload = async (
	options: SetupOptions = {},
): Promise<TestContext<FakeBunnyStream, BunnyStreamProvider>> => setup('bunny', options)
/** @description Like `setupTestPayload`, always with Mux (for the Mux-specific suites). */
export const setupMuxPayload = async (
	options: SetupOptions = {},
): Promise<TestContext<FakeMux, MuxVideoProvider>> => setup('mux', options)
