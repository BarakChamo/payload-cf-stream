/**
 * @description Local development & testing utilities (Node only): in-memory fakes of the video
 * providers, so tests and local development need no account or network.
 */
export { FakeBunnyStream, startFakeBunnyStream } from '../testing/bunny.js'
export type {
	FakeBunnyLibrary,
	FakeBunnyProviderOptions,
	FakeBunnyStreamOptions,
} from '../testing/bunny.js'
export { FakeCloudflareStream, startFakeCloudflareStream } from '../testing/cloudflare.js'
export type {
	FakeCloudflareProviderOptions,
	FakeCloudflareStreamOptions,
	FakeStreamRequestLog,
} from '../testing/cloudflare.js'
export { FakeMux, startFakeMux } from '../testing/mux.js'
export type { FakeMuxOptions, FakeMuxProviderOptions, FakeMuxTrackSource } from '../testing/mux.js'
export { FAKE_PROVIDER_IDS, FAKE_PROVIDERS, isFakeProviderId, startFake } from '../testing/index.js'
export type { FakeProviderEntry, FakeProviderId } from '../testing/index.js'
export type {
	FakeAssetInput,
	FakeProviderServer,
	FakeRequestLog,
	FakeServerOptions,
} from '../testing/types.js'
