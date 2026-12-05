import { randomBytes } from 'node:crypto'
import type { Server } from 'node:http'

import type { VideoStatus } from '../core/status.js'
import type {
	StreamVideo,
	StreamVideoState,
	StreamWatermark,
} from '../providers/cloudflare/types.js'
import {
	createWebhookSignatureHeader,
	WEBHOOK_SIGNATURE_HEADER,
} from '../providers/cloudflare/webhook.js'
import { failure } from './cloudflare/http.js'
import { routeRequest } from './cloudflare/router.js'
import { CloudflareState, publicVideo } from './cloudflare/state.js'
import { NEUTRAL_TO_STATE } from './cloudflare/types.js'
import type {
	FakeAudioSource,
	FakeCloudflareProviderOptions,
	FakeCloudflareStreamOptions,
	FakeMinutesViewed,
	FakeVideo,
} from './cloudflare/types.js'
import {
	errorMessage,
	generateRsaKeyPair,
	normalizePublicUrl,
	sendJson,
	trimTrailingSlashes,
} from './shared/http.js'
import type { FakeAssetInput, FakeProviderServer, FakeRequestLog } from './types.js'

export type {
	FakeCloudflareProviderOptions,
	FakeCloudflareStreamOptions,
	FakeMinutesViewed,
} from './cloudflare/types.js'

export type FakeStreamRequestLog = FakeRequestLog

/**
 * @description Provider options that enable webhooks with `secret`: Cloudflare signs with the
 * secret it hands out, so the fake needs nothing.
 */
const webhookOptions = (secret: string): Partial<FakeCloudflareProviderOptions> => ({
	webhook: { secret },
})

/**
 * @description An in-memory fake of the Cloudflare Stream API, upload endpoints (basic + tus) and delivery
 * (manifests, iframe, thumbnails) for local development and tests – no Cloudflare account needed.
 *
 * ```ts
 * const fake = await startFakeCloudflareStream()
 * videoPlugin({ providers: [cloudflareStream(fake.providerOptions)] })
 * ```
 */
export class FakeCloudflareStream implements FakeProviderServer<FakeCloudflareProviderOptions> {
	public readonly provider = 'cloudflare'
	/**
	 * @description Where each audio track's file came from (`POST …/audio/copy` `url`), for assertions. The fake
	 * doesn't download it: the track becomes ready after the processing delay.
	 */
	public readonly audioSources: FakeAudioSource[]
	/** @description Every request received (for assertions). */
	public readonly requests: FakeStreamRequestLog[]
	public readonly videos: Map<string, FakeVideo>
	/** @description Watermark profiles (`/stream/watermarks`). */
	public readonly watermarks: Map<string, StreamWatermark>
	/** @description Viewing data `POST /client/v4/graphql` answers from (see `addMinutesViewed`). */
	public readonly minutesViewed: FakeMinutesViewed[]
	/** @description Provider options that enable webhooks with `secret`. */
	public readonly webhookOptions = webhookOptions
	private readonly state: CloudflareState

	public constructor(options: FakeCloudflareStreamOptions = {}) {
		this.state = new CloudflareState(
			options.accountId ?? 'fake-account',
			options.apiToken ?? 'fake-token',
			{
				autoProcess: options.autoProcess ?? true,
				enforceTusChunkMultiple: options.enforceTusChunkMultiple ?? true,
				hlsFixtureDir: options.hlsFixtureDir,
				port: options.port ?? 0,
				processingDelayMs: options.processingDelayMs ?? 300,
				publicUrl: normalizePublicUrl(options.publicUrl),
			},
		)
		this.audioSources = this.state.audioSources
		this.requests = this.state.requests
		this.videos = this.state.videos
		this.watermarks = this.state.watermarks
		this.minutesViewed = this.state.minutesViewed
	}

	/**
	 * @description The options `cloudflareStream()` needs to talk to a fake running at `url` (e.g. in
	 * another process).
	 */
	public static optionsForUrl(
		url: string,
		accountId = 'fake-account',
		apiToken = 'fake-token',
	): FakeCloudflareProviderOptions {
		const base = trimTrailingSlashes(url)
		return {
			accountId,
			apiBaseUrl: `${base}/client/v4`,
			apiToken,
			deliveryBaseUrl: `${base}/delivery`,
		}
	}

	/** @description Where the fake sends webhooks (`PUT …/stream/webhook`), if anywhere. */
	public get webhook(): { notificationUrl: string; secret: string } | null {
		return this.state.webhook
	}

	public set webhook(value: { notificationUrl: string; secret: string } | null) {
		this.state.webhook = value
	}

	/**
	 * @description Answer analytics queries like Cloudflare does for a token without Account
	 * Analytics: Read.
	 */
	public get denyAnalytics(): boolean {
		return this.state.denyAnalytics
	}

	public set denyAnalytics(value: boolean) {
		this.state.denyAnalytics = value
	}

	/** @description Base URL to pass as the plugin's `apiBaseUrl`. */
	public get apiBaseUrl(): string {
		return `${this.state.baseUrl}/client/v4`
	}

	/**
	 * @description Pass as the plugin's `customerCode` so playback URLs point at the fake delivery
	 * server.
	 */
	public get deliveryBaseUrl(): string {
		return this.state.deliveryBaseUrl
	}

	public get accountId(): string {
		return this.state.accountId
	}

	private set accountId(value: string) {
		this.state.accountId = value
	}

	public get apiToken(): string {
		return this.state.apiToken
	}

	private set apiToken(value: string) {
		this.state.apiToken = value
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

	public get providerOptions(): FakeCloudflareProviderOptions {
		return FakeCloudflareStream.optionsForUrl(this.state.baseUrl, this.accountId, this.apiToken)
	}

	public localSigningOptions(): Partial<FakeCloudflareProviderOptions> {
		const { privateKey, publicKey } = generateRsaKeyPair()
		const keyId = randomBytes(16).toString('hex')
		this.state.keys.set(keyId, publicKey)
		return {
			signingKey: { keyId, pem: privateKey.export({ format: 'pem', type: 'pkcs1' }).toString() },
		}
	}

	public async start(): Promise<this> {
		const { state } = this
		await state.host.start(
			async (req, res) => routeRequest(state, req, res),
			(res, error) => {
				sendJson(res, 500, failure(10_000, errorMessage(error)))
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

	/** @description Creates a video directly (bypassing upload). */
	public addVideo(partial: Partial<StreamVideo> = {}): FakeVideo {
		return this.state.addVideo(partial)
	}

	/** @description Forces a video into a state (optionally with an error). */
	public setState(
		uid: string,
		state: StreamVideoState,
		error?: { code: string; text: string },
	): FakeVideo {
		return this.state.setState(uid, state, error)
	}

	/** @description Records viewing for the analytics API (`streamMinutesViewedAdaptiveGroups`). */
	public addMinutesViewed(...rows: FakeMinutesViewed[]): void {
		this.state.minutesViewed.push(...rows)
	}

	// Provider-neutral controls (FakeProviderServer)

	public addAsset(input: FakeAssetInput = {}): { assetId: string } {
		const video = this.state.addVideo({
			...(input.createdAt === undefined || input.createdAt === ''
				? {}
				: { created: input.createdAt }),
			...(input.creator === undefined || input.creator === '' ? {} : { creator: input.creator }),
			...(input.title === undefined || input.title === '' ? {} : { meta: { name: input.title } }),
			requireSignedURLs: input.signedPlayback === true,
			status: { state: NEUTRAL_TO_STATE[input.status ?? 'ready'] },
		})
		return { assetId: video.uid }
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
		if (video.status?.state === 'pendingupload') {
			video.size = video.uploadLength ?? 1
			video.uploadOffset = video.size
			this.state.onUploaded(video)
		}
		return { assetId: video.uid }
	}

	public setStatus(
		assetId: string,
		status: VideoStatus,
		error?: { code: string; message: string },
	): void {
		this.state.setState(
			assetId,
			NEUTRAL_TO_STATE[status],
			error ? { code: error.code, text: error.message } : undefined,
		)
	}

	/** @description Builds a signed webhook body/header pair for a video, as Cloudflare would send it. */
	public buildWebhook(
		uid: string,
		secret = this.state.webhook?.secret ?? 'fake-secret',
	): { body: string; headers: Record<string, string>; signature: string } {
		const body = JSON.stringify(publicVideo(this.state.mustGet(uid)))
		const signature = createWebhookSignatureHeader(secret, body)
		return {
			body,
			headers: { 'content-type': 'application/json', [WEBHOOK_SIGNATURE_HEADER]: signature },
			signature,
		}
	}
}

/** @description Starts a fake Cloudflare Stream server. Remember to `await fake.stop()`. */
export const startFakeCloudflareStream = async (
	options?: FakeCloudflareStreamOptions,
): Promise<FakeCloudflareStream> => new FakeCloudflareStream(options).start()
