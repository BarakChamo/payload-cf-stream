/**
 * @description Fake providers by id, so tests, the dev app and the fake CLI can pick one with a single switch
 * (`TEST_PROVIDER`, `VIDEO_PROVIDER`, `--provider`). Adding a provider means adding one entry here.
 */
import type { VideoProvider } from '../core/provider.js'
import type { BunnyStreamOptions } from '../providers/bunny/options.js'
import { bunnyStream } from '../providers/bunny/provider.js'
import type { CloudflareStreamOptions } from '../providers/cloudflare/options.js'
import { cloudflareStream } from '../providers/cloudflare/provider.js'
import type { MuxVideoOptions } from '../providers/mux/options.js'
import { muxVideo } from '../providers/mux/provider.js'
import { FakeBunnyStream } from './bunny.js'
import { FakeCloudflareStream } from './cloudflare.js'
import { FakeMux } from './mux.js'
import type { FakeProviderServer, FakeServerOptions } from './types.js'

export interface FakeProviderEntry {
	/** @description Creates (but doesn't start) a fake server. */
	create: (options?: FakeServerOptions) => FakeProviderServer<object>
	/**
	 * @description The provider factory's options for a fake running at `url` (e.g. in another
	 * process).
	 */
	optionsForUrl: (url: string) => object
	/**
	 * @description Extra options for a fake running at `url` in another process, e.g. a signing key it issued, so
	 * the dev app can sign playback locally. Optional.
	 */
	devOptions?: (url: string) => Promise<object>
	/** @description Creates the real provider, pointed at a fake, with extra options merged in. */
	provider: (options: object, overrides?: object) => VideoProvider
}

type Options = Record<string, unknown>

const hasStrings = (options: Options, keys: readonly string[]): boolean =>
	keys.every((key) => typeof options[key] === 'string')

const isCloudflareOptions = (options: Options): options is Options & CloudflareStreamOptions =>
	hasStrings(options, ['accountId', 'apiToken'])

const isBunnyOptions = (options: Options): options is Options & BunnyStreamOptions =>
	hasStrings(options, ['apiKey', 'cdnHostname']) &&
	(typeof options.libraryId === 'string' || typeof options.libraryId === 'number')

const isMuxOptions = (options: Options): options is Options & MuxVideoOptions =>
	hasStrings(options, ['tokenId', 'tokenSecret'])

/**
 * @description Merges provider options with overrides, checking the result has what the provider
 * factory requires.
 */
const merged = <T extends Options>(
	options: object,
	overrides: object,
	isValid: (value: Options) => value is T,
	provider: string,
): T => {
	const result: Options = { ...options, ...overrides }
	if (!isValid(result)) {
		throw new TypeError(`Incomplete ${provider} provider options for the fake`)
	}
	return result
}

export const FAKE_PROVIDERS = {
	cloudflare: {
		create: (options?: FakeServerOptions) => new FakeCloudflareStream(options),
		optionsForUrl: (url: string) => FakeCloudflareStream.optionsForUrl(url),
		provider: (options: object, overrides: object = {}) =>
			cloudflareStream(merged(options, overrides, isCloudflareOptions, 'cloudflare')),
	},
	bunny: {
		create: (options?: FakeServerOptions) => new FakeBunnyStream(options),
		optionsForUrl: (url: string) => FakeBunnyStream.optionsForUrl(url),
		provider: (options: object, overrides: object = {}) =>
			bunnyStream(merged(options, overrides, isBunnyOptions, 'bunny')),
	},
	mux: {
		create: (options?: FakeServerOptions) => new FakeMux(options),
		// Mux has no API that mints playback tokens: signed playback needs a signing key.
		devOptions: async (url: string) => FakeMux.signingOptionsForUrl(url),
		optionsForUrl: (url: string) => FakeMux.optionsForUrl(url),
		provider: (options: object, overrides: object = {}) =>
			muxVideo(merged(options, overrides, isMuxOptions, 'mux')),
	},
} satisfies Record<string, FakeProviderEntry>

export type FakeProviderId = keyof typeof FAKE_PROVIDERS

export const isFakeProviderId = (value: unknown): value is FakeProviderId =>
	typeof value === 'string' && Object.hasOwn(FAKE_PROVIDERS, value)

export const FAKE_PROVIDER_IDS: FakeProviderId[] = Object.keys(FAKE_PROVIDERS).filter((id) =>
	isFakeProviderId(id),
)

/** @description Starts the fake for a provider. Remember to `await fake.stop()`. */
export const startFake = async (
	provider: FakeProviderId,
	options?: FakeServerOptions,
): Promise<FakeProviderServer<object>> => FAKE_PROVIDERS[provider].create(options).start()
