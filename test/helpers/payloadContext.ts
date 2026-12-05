/**
 * @description The shared vocabulary of the Payload test harness (constants, users, collections and
 * context types); `./payload.js` re-exports all of it.
 */
import type { CollectionConfig, Config, Payload, SanitizedConfig } from 'payload'

import type { ProviderCapabilities, VideoProvider } from '../../src/core/provider.js'
import { videoField } from '../../src/index.js'
import { FAKE_PROVIDERS, isFakeProviderId } from '../../src/testing/index.js'
import type { FakeProviderId } from '../../src/testing/index.js'
import type { FakeProviderServer, FakeServerOptions } from '../../src/testing/types.js'
import type { VideoPluginOptions } from '../../src/types.js'
import type { TestDB } from './db.js'

export const SERVER_URL = 'http://localhost:3000'
export const SLUG = 'videos' as const
export const SKIP_SYNC = { videoSkipSync: true }

/**
 * @description The provider the provider-neutral suites run against: `TEST_PROVIDER=cloudflare|mux|bunny`
 * (default `cloudflare`). Each needs an entry in `FAKE_PROVIDERS` (src/testing/index.ts).
 */
export const testProvider = (): FakeProviderId => {
	const value = (process.env.TEST_PROVIDER ?? 'cloudflare').toLowerCase()
	if (!isFakeProviderId(value)) {
		throw new Error(
			`TEST_PROVIDER=${value} has no fake provider (available: ${Object.keys(FAKE_PROVIDERS).join(', ')})`,
		)
	}
	return value
}

/** @description A provider instance pointed nowhere, for config-level tests that never call it. */
export const offlineProvider = (
	provider: FakeProviderId = testProvider(),
	overrides: object = {},
): VideoProvider =>
	FAKE_PROVIDERS[provider].provider(
		FAKE_PROVIDERS[provider].optionsForUrl('http://127.0.0.1:9'),
		overrides,
	)

/**
 * @description What the selected test provider supports, known before any test runs (for
 * `it.skipIf`).
 */
export const CAPABILITIES: ProviderCapabilities = offlineProvider().capabilities

export const USERS = {
	admin: { email: 'admin@example.com', password: 'password-admin', role: 'admin' },
	editor: { email: 'editor@example.com', password: 'password-editor', role: 'editor' },
	viewer: { email: 'viewer@example.com', password: 'password-viewer', role: 'viewer' },
} as const

export type Role = keyof typeof USERS

const roleOf = (user: unknown): unknown =>
	typeof user === 'object' && user !== null && 'role' in user ? user.role : undefined

/** @description Access that lets users with one of `roles` through. */
export const isRole =
	(...roles: string[]) =>
	({ req }: { req: { user?: unknown } }) =>
		roles.includes(String(roleOf(req.user)))

export const Users: CollectionConfig = {
	slug: 'users',
	auth: true,
	fields: [
		{
			name: 'role',
			type: 'select',
			defaultValue: 'viewer',
			options: ['admin', 'editor', 'viewer'],
		},
	],
}

export const Posts: CollectionConfig = {
	slug: 'posts',
	access: { read: () => true },
	fields: [{ name: 'title', type: 'text' }, videoField({ name: 'video' })],
}

export interface TestContext<
	F extends FakeProviderServer<object> = FakeProviderServer<object>,
	P extends VideoProvider = VideoProvider,
> {
	/** @description Calls the REST API through Payload's real request pipeline. */
	api: (
		method: string,
		path: string,
		options?: { as?: Role; body?: BodyInit | object; headers?: Record<string, string> },
	) => Promise<Response>
	cleanup: () => Promise<void>
	config: SanitizedConfig
	db: TestDB
	fake: F
	payload: Payload
	/** @description The provider instance the plugin uses. */
	provider: P
	/** @description Its id, e.g. `cloudflare`. */
	providerId: string
	tokens: Record<Role, string>
}

export interface SetupOptions {
	/** @description Extra top-level Payload config (e.g. `jobs`). */
	configOverrides?: Partial<Config>
	db?: TestDB
	fakeOptions?: FakeServerOptions
	/** @description Plugin options (anything but `providers`, which the harness builds). */
	pluginOptions?: Partial<VideoPluginOptions>
	/**
	 * @description Provider factory options merged over the fake's (can use the fake, e.g.
	 * `fake.webhookOptions()`).
	 */
	providerOptions?: ((fake: FakeProviderServer<object>) => object) | object
	/** @description Extra providers configured next to the test provider. */
	extraProviders?: VideoProvider[]
}
