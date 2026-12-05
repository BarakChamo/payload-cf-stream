import type {
	AssetPatch,
	DirectUpload,
	ImportInput,
	NeutralAsset,
	PlaybackOptions,
	PlaybackResult,
	ProviderRef,
	ProviderWebhook,
	WebhookSetup,
	ServerUploadInput,
	StoredAsset,
	UploadInput,
	VideoProvider,
} from '../../core/provider.js'
import type { ProviderStats } from '../../core/stats.js'
import { nonEmpty } from '../guards.js'
import { CLOUDFLARE_CAPABILITIES, CLOUDFLARE_WEBHOOK_SETUP } from './capabilities.js'
import { CloudflareStreamError, StreamClient } from './client.js'
import { videoToAsset } from './mapping.js'
import type { CloudflareStreamOptions, ResolvedCloudflareStreamOptions } from './options.js'
import { MAX_TOKEN_TTL_SECONDS, resolveCloudflareOptions } from './options.js'
import {
	buildAudioTracks,
	buildCaptions,
	buildDownloads,
	buildStats,
	buildWatermarks,
	buildWebhook,
	requireAssetId,
} from './providerFeatures.js'
import {
	customerCodeOf,
	requestedAccessRules,
	signPlaybackToken,
	urlsFor,
} from './providerPlayback.js'
import type { CloudflareContext } from './providerUploads.js'
import { createDirectUpload, importFromUrl, patchSettings, uploadFile } from './providerUploads.js'
import type { StreamAccessRule, StreamVideo } from './types.js'
import { downloadUrl, frameUrl as frameUrlFor } from './urls.js'

export { CLOUDFLARE_CAPABILITIES } from './capabilities.js'

const LIST_PAGE_SIZE = 1000

/** @description The Cloudflare Stream provider. Create it with `cloudflareStream({ … })`. */
export class CloudflareStreamProvider implements VideoProvider {
	public readonly audioTracks: NonNullable<VideoProvider['audioTracks']>
	public readonly capabilities = CLOUDFLARE_CAPABILITIES
	public readonly captions: NonNullable<VideoProvider['captions']>
	public readonly client: StreamClient
	public readonly downloads: NonNullable<VideoProvider['downloads']>
	/** @description The frame at `seconds` of a thumbnail URL (works for signed videos too). */
	public readonly frameUrl = frameUrlFor
	public readonly id: string
	public readonly label: string
	public readonly maxTokenTtlSeconds = MAX_TOKEN_TTL_SECONDS
	public readonly options: ResolvedCloudflareStreamOptions
	public readonly stats: ProviderStats
	public readonly watermarks: NonNullable<VideoProvider['watermarks']>
	public readonly webhook?: ProviderWebhook
	public readonly webhookSetup: WebhookSetup = CLOUDFLARE_WEBHOOK_SETUP
	private customerCode?: string

	public constructor(options: CloudflareStreamOptions) {
		this.options = resolveCloudflareOptions(options)
		this.id = this.options.id
		this.label = this.options.label
		this.customerCode = this.options.customerCode
		this.client = new StreamClient({
			accountId: this.options.accountId,
			apiBaseUrl: this.options.apiBaseUrl,
			apiToken: this.options.apiToken,
			fetch: this.options.fetch,
		})
		this.stats = buildStats(this.options, this.client)
		this.captions = buildCaptions(this.client)
		this.audioTracks = buildAudioTracks(this.client)
		this.downloads = buildDownloads(this.client)
		this.watermarks = buildWatermarks(this.client)
		if (nonEmpty(this.options.webhook.secret) !== undefined) {
			this.webhook = buildWebhook(this.options, (video) => {
				this.learnCustomerCode(video)
			})
		}
	}

	private get context(): CloudflareContext {
		return { client: this.client, options: this.options }
	}

	// ---------------------------------------------------------------------------
	// Customer code
	// ---------------------------------------------------------------------------

	/** @description Remembers the customer code from any Cloudflare video payload. */
	public learnCustomerCode(
		video: null | Partial<StreamVideo> | Record<string, unknown> | undefined,
	): void {
		if (this.knownCustomerCode() !== undefined || video === null || video === undefined) {
			return
		}
		const code = customerCodeOf(video)
		if (code !== null && code !== '') {
			this.customerCode = code
		}
	}

	/**
	 * @description Resolves the customer code: options → cache → stored payload → Cloudflare API
	 * lookup.
	 */
	public async getCustomerCode(
		hint?: null | Pick<StoredAsset, 'assetId' | 'providerData'>,
	): Promise<string> {
		const deliveryBaseUrl = nonEmpty(this.options.deliveryBaseUrl)
		if (deliveryBaseUrl !== undefined) {
			return deliveryBaseUrl
		}
		this.learnCustomerCode(hint?.providerData)
		const assetId = nonEmpty(hint?.assetId)
		if (this.knownCustomerCode() === undefined && assetId !== undefined) {
			this.learnCustomerCode(await this.client.getVideo(assetId))
		}
		if (this.knownCustomerCode() === undefined) {
			const [first] = await this.client.listVideos({ limit: 1 })
			this.learnCustomerCode(first)
		}
		const code = this.knownCustomerCode()
		if (code === undefined) {
			throw new Error(
				'[payload-video-streaming] Could not determine your Cloudflare Stream customer code. Set the `customerCode` option of cloudflareStream().',
			)
		}
		return code
	}

	private knownCustomerCode(): string | undefined {
		return nonEmpty(this.customerCode)
	}

	private asset(video: StreamVideo): NeutralAsset {
		this.learnCustomerCode(video)
		return videoToAsset(video)
	}

	// ---------------------------------------------------------------------------
	// Uploads
	// ---------------------------------------------------------------------------

	public async createDirectUpload(input: UploadInput): Promise<DirectUpload> {
		return createDirectUpload(this.context, input)
	}

	public async importFromUrl(input: ImportInput): Promise<NeutralAsset> {
		return this.asset(await importFromUrl(this.context, input))
	}

	public async uploadFile(input: ServerUploadInput): Promise<NeutralAsset> {
		return this.asset(await uploadFile(this.context, input))
	}

	// ---------------------------------------------------------------------------
	// Assets
	// ---------------------------------------------------------------------------

	public async getAsset(ref: ProviderRef): Promise<NeutralAsset | null> {
		try {
			return this.asset(await this.client.getVideo(requireAssetId(ref)))
		} catch (error) {
			if (error instanceof CloudflareStreamError && error.isNotFound) {
				return null
			}
			throw error
		}
	}

	/**
	 * @description Pages through the account's videos, newest first, using each page's last `created`
	 * as the cursor.
	 */
	public async listAssets({
		creator,
		cursor,
	}: { creator?: string; cursor?: string } = {}): Promise<{
		assets: NeutralAsset[]
		next?: string
	}> {
		const page = await this.client.listVideos({ before: cursor, creator, limit: LIST_PAGE_SIZE })
		const last = page.at(-1)?.created
		const next =
			page.length >= LIST_PAGE_SIZE && nonEmpty(last) !== undefined && last !== cursor
				? last
				: undefined
		return { assets: page.map((video) => this.asset(video)), next }
	}

	public async updateAsset(
		ref: ProviderRef,
		patch: AssetPatch,
		context: { duration?: null | number } = {},
	): Promise<NeutralAsset | null> {
		const uid = requireAssetId(ref)
		const settings = await patchSettings(this.client, uid, patch, context)
		if (Object.keys(settings).length === 0) {
			return null
		}
		return this.asset(await this.client.updateVideo(uid, settings))
	}

	public async deleteAsset(ref: ProviderRef): Promise<void> {
		if (ref.assetId === undefined || ref.assetId === null || ref.assetId === '') {
			// Cloudflare uploads are assets from the start: an upload id alone refers to nothing here.
			return
		}
		await this.client.deleteVideo(ref.assetId)
	}

	// ---------------------------------------------------------------------------
	// Playback
	// ---------------------------------------------------------------------------

	/**
	 * @description Creates a signed playback token (self-signed when a signing key is configured,
	 * else via the /token API).
	 */
	public async signToken(
		uid: string,
		opts: { accessRules?: StreamAccessRule[]; downloadable?: boolean; expiresIn?: number } = {},
	): Promise<{ expiresAt: string; token: string }> {
		return signPlaybackToken(this.context, uid, opts)
	}

	/**
	 * @description Whether every video of this provider is signed (the `signedPlayback` option).
	 * Unset: the plugin's `upload.signedPlayback` applies.
	 */
	public get signsPlayback(): boolean | undefined {
		return this.options.signedPlayback
	}

	public async playback(asset: StoredAsset, options: PlaybackOptions): Promise<PlaybackResult> {
		const code = await this.getCustomerCode(asset)
		const mp4Ready = asset.downloads?.mp4 === 'ready'

		if (!asset.signedPlayback) {
			const urls = urlsFor(this.options, code, asset.assetId, asset.poster)
			return {
				signed: false,
				urls: { ...urls, ...(mp4Ready ? { downloadMp4: downloadUrl(code, asset.assetId) } : {}) },
			}
		}
		const canSign = options.sign && (options.allowNetwork || Boolean(this.options.signingKey))
		if (!canSign) {
			return { signed: false, urls: null }
		}
		const { expiresAt, token } = await this.signToken(asset.assetId, {
			accessRules: requestedAccessRules(options),
			downloadable: options.downloadable ?? mp4Ready,
			expiresIn: options.expiresIn,
		})
		const urls = urlsFor(this.options, code, token, asset.poster)
		return {
			expiresAt,
			signed: true,
			token,
			urls: { ...urls, ...(mp4Ready ? { downloadMp4: downloadUrl(code, token) } : {}) },
		}
	}
}

/**
 * @description Cloudflare Stream as a video provider:
 *
 * ```ts
 * videoPlugin({ providers: [cloudflareStream({ accountId, apiToken })] })
 * ```
 */
export const cloudflareStream = (options: CloudflareStreamOptions): CloudflareStreamProvider =>
	new CloudflareStreamProvider(options)
