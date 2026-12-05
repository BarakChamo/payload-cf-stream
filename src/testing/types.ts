import type { VideoStatus } from '../core/status.js'

/** @description Options every fake provider server accepts. */
export interface FakeServerOptions {
	/** @description Move uploaded videos through processing to ready automatically. Default true. */
	autoProcess?: boolean
	/**
	 * @description Directory with a real HLS rendition (master playlist `video.m3u8` plus its media
	 * playlist and segments, e.g. this package's `test/fixtures/hls`) to serve for every ready video,
	 * so real players such as hls.js can load and play media. Default: a minimal stub manifest.
	 */
	hlsFixtureDir?: string
	/** @description Port to listen on. Default: a random free port. */
	port?: number
	/** @description Delay before a processed video becomes ready, in ms. Default 300. */
	processingDelayMs?: number
	/**
	 * @description Public base URL used in the URLs the fake hands out (upload URLs, playback…), e.g. when it sits
	 * behind a local proxy such as portless. Default: `http://127.0.0.1:<port>`.
	 */
	publicUrl?: string
}

export interface FakeRequestLog {
	method: string
	path: string
}

/** @description A provider asset created directly in a fake (bypassing uploads). */
export interface FakeAssetInput {
	/** @description ISO timestamp, for listing order. */
	createdAt?: string
	creator?: string
	signedPlayback?: boolean
	/** @description Default `ready`. */
	status?: VideoStatus
	title?: string
}

/**
 * @description The common shape of every in-process fake provider, so provider-neutral tests can
 * drive any of them. Each fake also has provider-specific helpers (e.g.
 * `FakeCloudflareStream.videos`).
 *
 * Every fake also answers `POST /__fake/assets/:assetId/status` with `{ status, error?: { code,
 * message } }` (404 for unknown assets), so tests in another process (E2E) can drive `setStatus`
 * over HTTP.
 */
export interface FakeProviderServer<TProviderOptions extends object = Record<string, unknown>> {
	/**
	 * @description Creates an asset directly. `playbackId` is set for providers that separate it from
	 * the asset id (Mux).
	 */
	addAsset: (input?: FakeAssetInput) => { assetId: string; playbackId?: string }
	/** @description Ids of every asset the fake holds. */
	assetIds: () => string[]
	/** @description A signed webhook for an asset's current state, as the provider would send it. */
	buildWebhook: (
		assetId: string,
		secret: string,
	) => { body: string; headers: Record<string, string> }
	hasAsset: (assetId: string) => boolean
	/**
	 * @description Provider options that make the provider sign playback URLs locally, with a key
	 * this fake accepts.
	 */
	localSigningOptions: () => Partial<TProviderOptions>
	/** @description Provider id these fakes stand in for, e.g. `cloudflare`. */
	readonly provider: string
	/** @description Options to pass to the provider factory so it talks to this fake. */
	readonly providerOptions: TProviderOptions
	/** @description Deletes an asset as if it vanished at the provider. */
	removeAsset: (assetId: string) => void
	/** @description Every request received (for assertions). */
	readonly requests: FakeRequestLog[]
	/** @description Clears all state. */
	reset: () => void
	/**
	 * @description Simulates the browser finishing an upload created with `createDirectUpload`: the
	 * provider now has the file (and, for two-step providers such as Mux, an asset). Resolves the
	 * asset id.
	 */
	simulateUpload: (ref: { assetId?: null | string; uploadId?: null | string }) => {
		assetId: string
	}
	/** @description Forces an asset into a neutral status (optionally with an error). */
	setStatus: (
		assetId: string,
		status: VideoStatus,
		error?: { code: string; message: string },
	) => void
	start: () => Promise<this>
	stop: () => Promise<void>
	/** @description Base URL of the running server. */
	readonly url: string
	/** @description Provider options that enable webhooks with `secret`. */
	webhookOptions: (secret: string) => Partial<TProviderOptions>
}
