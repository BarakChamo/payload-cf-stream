import type { Server } from 'node:http'

import type { VideoStatus } from '../core/status.js'
import type { MuxAsset, MuxInput, MuxMp4Support } from '../providers/mux/types.js'
import { requestSigningKey } from './mux/client.js'
import { event, signedEvent } from './mux/events.js'
import { addAsset, assetWebhook, createMuxState, uploadWebhook } from './mux/helpers.js'
import { muxError } from './mux/http.js'
import { routeRequest } from './mux/router.js'
import { applyMp4Support } from './mux/state.js'
import type { MuxState } from './mux/state.js'
import type {
	FakeMuxOptions,
	FakeMuxProviderOptions,
	FakeMuxTrackSource,
	FakeUpload,
	UploadFailure,
} from './mux/types.js'
import { errorMessage, sendJson, trimTrailingSlashes } from './shared/http.js'
import type { FakeAssetInput, FakeProviderServer, FakeRequestLog } from './types.js'

export { FAKE_MUX_DATA } from './mux/data.js'
export type { FakeMuxOptions, FakeMuxProviderOptions, FakeMuxTrackSource } from './mux/types.js'

/** @description Provider options that enable webhooks with `secret`. */
const webhookOptions = (secret: string): Partial<FakeMuxProviderOptions> => ({
	webhook: { secret },
})

/**
 * @description An in-memory fake of the Mux Video API, its direct-upload URLs (single or chunked `PUT` with
 * `Content-Range`) and delivery (`stream.mux.com`, `image.mux.com`, `player.mux.com`, with signed
 * tokens checked per audience) for local development and tests: no Mux account needed.
 *
 * ```ts
 * const fake = await startFakeMux()
 * videoPlugin({ providers: [muxVideo(fake.providerOptions)] })
 * ```
 *
 * Text and audio tracks are not fetched from their `url` (the fake usually can't reach your
 * server); the URL is recorded in `trackSources` and the track becomes ready after the processing
 * delay.
 */
export class FakeMux implements FakeProviderServer<FakeMuxProviderOptions> {
	public readonly assets: Map<string, MuxAsset>
	/**
	 * @description The overlay (watermark) inputs each asset was created with. Mux doesn't return
	 * them on the asset.
	 */
	public readonly overlays: Map<string, MuxInput[]>
	public readonly provider = 'mux'
	/** @description Every request received (for assertions). */
	public readonly requests: FakeRequestLog[]
	/** @description Sources of the text tracks created through the API. */
	public readonly trackSources: FakeMuxTrackSource[]
	public readonly uploads: Map<string, FakeUpload>
	/** @description Provider options that enable webhooks with `secret`. */
	public readonly webhookOptions = webhookOptions
	/** @description Signs any event body (e.g. a duplicate or a tampered one). */
	public readonly signedEvent = signedEvent
	/** @description Builds a webhook event, as Mux would send it. */
	public readonly event = event
	private readonly state: MuxState

	public constructor(options: FakeMuxOptions = {}) {
		this.state = createMuxState(options)
		this.assets = this.state.assets
		this.overlays = this.state.overlays
		this.requests = this.state.requests
		this.trackSources = this.state.trackSources
		this.uploads = this.state.uploads
	}

	/**
	 * @description The options `muxVideo()` needs to talk to a fake running at `url` (e.g. in another
	 * process).
	 */
	public static optionsForUrl(
		url: string,
		tokenId = 'fake-token-id',
		tokenSecret = 'fake-token-secret',
	): FakeMuxProviderOptions {
		const base = trimTrailingSlashes(url)
		return {
			apiBaseUrl: base,
			delivery: { image: `${base}/image`, player: `${base}/player`, stream: `${base}/stream` },
			tokenId,
			tokenSecret,
		}
	}

	/**
	 * @description Asks a fake running at `url` (e.g. in another process) for a signing key, as `POST
	 * /system/v1/signing-keys` does at Mux, and returns it as provider options.
	 */
	public static async signingOptionsForUrl(
		url: string,
		tokenId = 'fake-token-id',
		tokenSecret = 'fake-token-secret',
	): Promise<Pick<FakeMuxProviderOptions, 'signingKey'>> {
		return { signingKey: await requestSigningKey(url, tokenId, tokenSecret) }
	}

	/** @description Sources of the alternate audio tracks (the audio entries of `trackSources`). */
	public get audioSources(): FakeMuxTrackSource[] {
		return this.state.trackSources.filter((s) => s.type === 'audio')
	}

	/** @description Where the fake sends webhooks, if anywhere (see `setWebhook`). */
	public get webhook(): { secret: string; url: string } | null {
		return this.state.webhook
	}

	public set webhook(value: { secret: string; url: string } | null) {
		this.state.webhook = value
	}

	public get tokenId(): string {
		return this.state.tokenId
	}

	private set tokenId(value: string) {
		this.state.tokenId = value
	}

	public get tokenSecret(): string {
		return this.state.tokenSecret
	}

	private set tokenSecret(value: string) {
		this.state.tokenSecret = value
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

	public get providerOptions(): FakeMuxProviderOptions {
		return FakeMux.optionsForUrl(this.state.baseUrl, this.tokenId, this.tokenSecret)
	}

	public localSigningOptions(): Partial<FakeMuxProviderOptions> {
		return { signingKey: this.state.createSigningKey() }
	}

	/**
	 * @description Sends signed webhooks for upload and asset events to `url` from now on (`null`
	 * stops).
	 */
	public setWebhook(url: null | string, secret = 'fake-webhook-secret'): void {
		this.state.webhook = url === null || url === '' ? null : { secret, url }
	}

	public async start(): Promise<this> {
		const { state } = this
		await state.host.start(
			async (req, res) => routeRequest(state, req, res),
			(res, error) => {
				sendJson(res, 500, muxError('internal_error', errorMessage(error)))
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

	/** @description Registers a new signing key and returns it as Mux does (base64 PEM). */
	public createSigningKey(): { keyId: string; privateKey: string } {
		return this.state.createSigningKey()
	}

	public addAsset(input: FakeAssetInput = {}): { assetId: string; playbackId: string } {
		return addAsset(this.state, input)
	}

	public assetIds(): string[] {
		return [...this.state.assets.keys()]
	}

	/**
	 * @description True when an asset has this id, or a direct upload that is still waiting for its
	 * file.
	 */
	public hasAsset(id: string): boolean {
		return this.state.assets.has(id) || this.state.uploads.get(id)?.status === 'waiting'
	}

	/** @description Removes an asset (or a direct upload) as if it vanished at Mux. */
	public removeAsset(id: string): void {
		this.state.assets.delete(id)
		this.state.uploads.delete(id)
	}

	/**
	 * @description Completes a direct upload (as if the browser had sent the file) and resolves the
	 * new asset's id.
	 */
	public simulateUpload(ref: { assetId?: null | string; uploadId?: null | string }): {
		assetId: string
	} {
		if (ref.assetId !== undefined && ref.assetId !== null && ref.assetId !== '') {
			this.state.mustGet(ref.assetId)
			return { assetId: ref.assetId }
		}
		const upload = this.state.uploads.get(ref.uploadId ?? '')
		if (!upload) {
			throw new Error(`FakeMux: unknown upload ${String(ref.uploadId)}`)
		}
		if (upload.status === 'waiting') {
			this.state.completeUpload(upload)
		}
		if (upload.asset_id === undefined || upload.asset_id === '') {
			throw new Error(`FakeMux: upload ${upload.id} is ${upload.status}`)
		}
		return { assetId: upload.asset_id }
	}

	/**
	 * @description Marks an upload as cancelled, timed out or errored (it then never becomes an
	 * asset).
	 */
	public failUpload(
		uploadId: string,
		status: 'cancelled' | 'errored' | 'timed_out' = 'timed_out',
	): void {
		this.state.failUpload(uploadId, status)
	}

	/**
	 * @description Gives an asset MP4s through the deprecated `mp4_support`, as older integrations
	 * did: one aggregate `static_renditions.status` and, once ready, files without `id` or `status`
	 * (as for a video with sound). `none` removes them.
	 */
	public setMp4Support(
		assetId: string,
		mp4Support: MuxMp4Support,
		status: 'errored' | 'preparing' | 'ready' = 'ready',
	): void {
		applyMp4Support(this.state.mustGet(assetId), mp4Support, status)
	}

	/**
	 * @description Makes the next requests to direct-upload URLs fail, one per entry, in order: with
	 * an HTTP status, or `'disconnect'` to drop the connection (a network error for the client). No
	 * entries: stop failing.
	 */
	public failUploadRequests(...failures: UploadFailure[]): void {
		this.state.uploadFailures = [...failures]
	}

	/**
	 * @description `false`: the token has no Mux Data permission, so Data API requests (`/data/v1/…`)
	 * answer 403, as Mux does for a token created without it.
	 */
	public setDataAccess(enabled: boolean): void {
		this.state.dataAccess = enabled
	}

	public setStatus(
		assetId: string,
		status: VideoStatus,
		error?: { code: string; message: string },
	): void {
		this.state.setStatus(assetId, status, error)
	}

	/** @description A signed webhook for an asset's current state, as Mux would send it. */
	public buildWebhook(
		assetId: string,
		secret = this.state.webhook?.secret ?? 'fake-webhook-secret',
	): { body: string; headers: Record<string, string> } {
		return assetWebhook(this.state, assetId, secret)
	}

	/** @description A signed `video.upload.*` webhook for an upload's current state. */
	public buildUploadWebhook(
		uploadId: string,
		secret = this.state.webhook?.secret ?? 'fake-webhook-secret',
	): { body: string; headers: Record<string, string> } {
		return uploadWebhook(this.state, uploadId, secret)
	}
}

/** @description Starts a fake Mux server. Remember to `await fake.stop()`. */
export const startFakeMux = async (options?: FakeMuxOptions): Promise<FakeMux> =>
	new FakeMux(options).start()
