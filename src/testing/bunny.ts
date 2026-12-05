import type { IncomingMessage, Server, ServerResponse } from 'node:http'

import type { VideoStatus } from '../core/status.js'
import type { BunnyVideo, BunnyWebhookPayload } from '../providers/bunny/types.js'
import { BUNNY_VIDEO_STATUS } from '../providers/bunny/types.js'
import { bunnyWebhookHeaders } from '../providers/bunny/webhook.js'
import { routeApi } from './bunny/apiRoutes.js'
import { CONTROL_ROUTES } from './bunny/controlRoutes.js'
import { DELIVERY_ROUTES } from './bunny/deliveryRoutes.js'
import { CORS, json, statusModel } from './bunny/http.js'
import type { BunnyHandler } from './bunny/http.js'
import { BunnyState } from './bunny/state.js'
import { statistics } from './bunny/statistics.js'
import { TUS_ROUTES } from './bunny/tusRoutes.js'
import type {
	FakeBunnyLibrary,
	FakeBunnyProviderOptions,
	FakeBunnyStreamOptions,
	FakeVideo,
} from './bunny/types.js'
import { errorMessage, normalizePublicUrl, trimTrailingSlashes } from './shared/http.js'
import type { FakeAssetInput, FakeProviderServer, FakeRequestLog } from './types.js'

export { FAKE_BUNNY_WATCH_SECONDS } from './bunny/statistics.js'
export type {
	FakeBunnyLibrary,
	FakeBunnyProviderOptions,
	FakeBunnyStreamOptions,
} from './bunny/types.js'

/** @description Every route, in the order they are tried. The Stream API (and its 404) comes last. */
const ROUTES: readonly BunnyHandler[] = [
	...CONTROL_ROUTES,
	...TUS_ROUTES,
	...DELIVERY_ROUTES,
	statistics,
	routeApi,
]

const route = async (state: BunnyState, req: IncomingMessage, res: ServerResponse) => {
	const url = new URL(req.url ?? '/', state.baseUrl)
	const method = (req.method ?? 'GET').toUpperCase()
	state.requests.push({ method, path: `${url.pathname}${url.search}` })
	if (method === 'OPTIONS') {
		res.writeHead(204, { ...CORS, 'tus-resumable': '1.0.0' })
		res.end()
		return
	}
	for (const handler of ROUTES) {
		if (await handler({ method, req, res, state, url })) {
			return
		}
	}
}

/**
 * @description An in-memory fake of Bunny Stream for local development and tests: the Stream API,
 * the tus upload endpoint (with signature checks), a library CDN (HLS, thumbnails, previews, MP4
 * fallback, captions) and the embed player, with token authentication when the library has it on.
 * No Bunny account needed.
 *
 * ```ts
 * const fake = await startFakeBunnyStream()
 * videoPlugin({ providers: [bunnyStream(fake.providerOptions)] })
 * ```
 */
export class FakeBunnyStream implements FakeProviderServer<FakeBunnyProviderOptions> {
	public readonly provider = 'bunny'
	public readonly library: FakeBunnyLibrary
	public readonly requests: FakeRequestLog[]
	public readonly videos: Map<string, FakeVideo>
	/** @description Webhooks the fake sent (for assertions). */
	public readonly sentWebhooks: BunnyWebhookPayload[]
	private readonly state: BunnyState

	public constructor(options: FakeBunnyStreamOptions = {}) {
		this.state = new BunnyState({
			apiKey: options.apiKey ?? 'fake-bunny-api-key',
			autoProcess: options.autoProcess ?? true,
			cdnTokenKey: options.cdnTokenKey ?? 'fake-bunny-cdn-token-key',
			embedTokenKey: options.embedTokenKey ?? 'fake-bunny-embed-token-key',
			hlsFixtureDir: options.hlsFixtureDir,
			libraryId: options.libraryId ?? '424242',
			maxItemsPerPage: options.maxItemsPerPage ?? 1000,
			port: options.port ?? 0,
			processingDelayMs: options.processingDelayMs ?? 300,
			publicUrl: normalizePublicUrl(options.publicUrl),
			readOnlyApiKey: options.readOnlyApiKey ?? 'fake-bunny-read-only-key',
		})
		this.library = this.state.library
		this.requests = this.state.requests
		this.videos = this.state.videos
		this.sentWebhooks = this.state.sentWebhooks
	}

	/**
	 * @description The options `bunnyStream()` needs to talk to a fake running at `url` (e.g. in
	 * another process).
	 */
	public static optionsForUrl(
		url: string,
		libraryId = '424242',
		apiKey = 'fake-bunny-api-key',
	): FakeBunnyProviderOptions {
		const base = trimTrailingSlashes(url)
		return { apiBaseUrl: base, apiKey, cdnHostname: `${base}/cdn`, embedBaseUrl: base, libraryId }
	}

	public get apiKey(): string {
		return this.state.settings.apiKey
	}

	private set apiKey(value: string) {
		this.state.settings.apiKey = value
	}

	public get cdnTokenKey(): string {
		return this.state.settings.cdnTokenKey
	}

	private set cdnTokenKey(value: string) {
		this.state.settings.cdnTokenKey = value
	}

	public get embedTokenKey(): string {
		return this.state.settings.embedTokenKey
	}

	private set embedTokenKey(value: string) {
		this.state.settings.embedTokenKey = value
	}

	public get libraryId(): string {
		return this.state.settings.libraryId
	}

	private set libraryId(value: string) {
		this.state.settings.libraryId = value
	}

	public get readOnlyApiKey(): string {
		return this.state.settings.readOnlyApiKey
	}

	private set readOnlyApiKey(value: string) {
		this.state.settings.readOnlyApiKey = value
	}

	/**
	 * @description The HTTP server while running (null otherwise), e.g. for its local address when
	 * the fake hands out a public URL.
	 */
	private get server(): null | Server {
		return this.state.host.server
	}

	public get url(): string {
		return this.state.baseUrl
	}

	public get cdnBaseUrl(): string {
		return `${this.state.baseUrl}/cdn`
	}

	public get providerOptions(): FakeBunnyProviderOptions {
		return FakeBunnyStream.optionsForUrl(this.state.baseUrl, this.libraryId, this.apiKey)
	}

	/** @description Turns on the library's token authentication and returns the keys that sign for it. */
	public localSigningOptions(): Partial<FakeBunnyProviderOptions> {
		this.library.tokenAuth = true
		return { cdnTokenKey: this.cdnTokenKey, embedTokenKey: this.embedTokenKey }
	}

	/**
	 * @description Webhooks from this fake are signed with `secret` (on Bunny: the library's
	 * Read-Only API key).
	 */
	public webhookOptions(secret: string): Partial<FakeBunnyProviderOptions> {
		this.library.webhookSecret = secret
		return { webhookSecret: secret }
	}

	public async start(): Promise<this> {
		const { state } = this
		await state.host.start(
			async (req, res) => route(state, req, res),
			(res, error) => {
				json(res, 500, statusModel(500, errorMessage(error)))
			},
		)
		return this
	}

	public async stop(): Promise<void> {
		await this.state.host.stop()
	}

	public reset(): void {
		this.state.reset()
	}

	// ---------------------------------------------------------------------------
	// Test helpers
	// ---------------------------------------------------------------------------

	/**
	 * @description Creates a video directly (bypassing upload). Ready unless `status` says otherwise.
	 * Untitled videos are named by their id.
	 */
	public addVideo(partial: Partial<BunnyVideo> = {}): FakeVideo {
		const video = this.state.newVideo(partial.title ?? '', partial)
		if ((partial.status ?? BUNNY_VIDEO_STATUS.Finished) === BUNNY_VIDEO_STATUS.Finished) {
			this.state.markReady(video)
		}
		return video
	}

	public addAsset(input: FakeAssetInput = {}): { assetId: string } {
		const { createdAt, creator, title } = input
		const video = this.addVideo({
			...(createdAt === undefined || createdAt === ''
				? {}
				: { dateUploaded: createdAt.replace(/Z$/u, '') }),
			...(creator === undefined || creator === ''
				? {}
				: { metaTags: [{ property: 'creator', value: creator }] }),
			status: BUNNY_VIDEO_STATUS.Created,
			...(title === undefined || title === '' ? {} : { title }),
		})
		// `signedPlayback` is a library setting on Bunny: see `library.tokenAuth`.
		this.state.setStatus(video.guid, input.status ?? 'ready')
		return { assetId: video.guid }
	}

	public assetIds(): string[] {
		return [...this.state.videos.keys()]
	}

	public hasAsset(assetId: string): boolean {
		return this.state.videos.has(assetId)
	}

	public removeAsset(assetId: string): void {
		this.state.videos.delete(assetId)
	}

	public simulateUpload(ref: { assetId?: null | string }): { assetId: string } {
		const video = this.state.mustGet(ref.assetId ?? '')
		if (video.status === BUNNY_VIDEO_STATUS.Created) {
			video.storageSize = video.upload?.length ?? 1
			this.state.onUploaded(video)
		}
		return { assetId: video.guid }
	}

	public setStatus(
		assetId: string,
		status: VideoStatus,
		error?: { code: string; message: string },
	): void {
		this.state.setStatus(assetId, status, error)
	}

	/** @description A signed webhook for a video's current state, as Bunny sends it. */
	public buildWebhook(
		assetId: string,
		secret = this.library.webhookSecret,
		overrides: Partial<BunnyWebhookPayload> = {},
	): { body: string; headers: Record<string, string>; payload: BunnyWebhookPayload } {
		const payload = this.state.webhookPayload(this.state.mustGet(assetId), undefined, overrides)
		const body = JSON.stringify(payload)
		return { body, headers: bunnyWebhookHeaders(secret, body), payload }
	}
}

/** @description Starts a fake Bunny Stream server. Remember to `await fake.stop()`. */
export const startFakeBunnyStream = async (
	options?: FakeBunnyStreamOptions,
): Promise<FakeBunnyStream> => new FakeBunnyStream(options).start()
