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
	UploadResolution,
	VideoProvider,
} from '../../core/provider.js'
import { nonEmpty } from '../guards.js'
import { MUX_CAPABILITIES, MUX_WEBHOOK_SETUP } from './capabilities.js'
import { MuxClient, MuxError } from './client.js'
import { muxAssetToNeutral } from './mapping.js'
import type { MuxVideoOptions, ResolvedMuxVideoOptions } from './options.js'
import { resolveMuxOptions } from './options.js'
import {
	createDirectUpload,
	deleteAsset,
	resolveUpload,
	setPlaybackPolicy,
	updateAsset,
	uploadFile,
} from './providerAssets.js'
import {
	buildAudioTracks,
	buildCaptions,
	buildDownloads,
	buildWebhook,
} from './providerFeatures.js'
import { playback, signTokens } from './providerPlayback.js'
import type { MuxContext } from './providerShared.js'
import { assetSettings, requireAssetId } from './providerShared.js'
import { createMuxStats } from './stats.js'
import type { MuxAsset } from './types.js'
import type { MuxAnimatedOptions, MuxPlaybackTokens } from './urls.js'
import { muxFrameUrl } from './urls.js'

export { MUX_CAPABILITIES } from './capabilities.js'
export { metaToPassthrough } from './providerShared.js'

const LIST_PAGE_SIZE = 100

/** @description The Mux Video provider. Create it with `muxVideo({ … })`. */
export class MuxVideoProvider implements VideoProvider {
	public readonly audioTracks: NonNullable<VideoProvider['audioTracks']>
	public readonly capabilities = MUX_CAPABILITIES
	public readonly captions: NonNullable<VideoProvider['captions']>
	public readonly client: MuxClient
	public readonly downloads: NonNullable<VideoProvider['downloads']>
	/** @description The frame at `seconds` of a thumbnail URL (signed URLs are returned unchanged). */
	public readonly frameUrl = muxFrameUrl
	public readonly id: string
	public readonly label: string
	public readonly options: ResolvedMuxVideoOptions
	public readonly stats: NonNullable<VideoProvider['stats']>
	public readonly webhook?: ProviderWebhook
	public readonly webhookSetup: WebhookSetup = MUX_WEBHOOK_SETUP

	public constructor(options: MuxVideoOptions) {
		this.options = resolveMuxOptions(options)
		this.id = this.options.id
		this.label = this.options.label
		this.client = new MuxClient({
			apiBaseUrl: this.options.apiBaseUrl,
			fetch: this.options.fetch,
			tokenId: this.options.tokenId,
			tokenSecret: this.options.tokenSecret,
		})
		this.stats = createMuxStats(this.client)
		this.captions = buildCaptions(this.client)
		this.audioTracks = buildAudioTracks(this.client)
		this.downloads = buildDownloads(this.context)
		if (nonEmpty(this.options.webhook.secret) !== undefined) {
			this.webhook = buildWebhook(this.options)
		}
	}

	private get context(): MuxContext {
		return { client: this.client, options: this.options }
	}

	// ---------------------------------------------------------------------------
	// Uploads
	// ---------------------------------------------------------------------------

	public async createDirectUpload(input: UploadInput): Promise<DirectUpload> {
		return createDirectUpload(this.context, input)
	}

	public async importFromUrl(input: ImportInput): Promise<NeutralAsset> {
		const settings = assetSettings(this.options, input)
		// The video is the first input; a watermark follows it.
		const asset = await this.client.createAsset({
			...settings,
			inputs: [{ url: input.url }, ...(settings.inputs ?? [])],
		})
		return muxAssetToNeutral(asset)
	}

	/**
	 * @description Uploads through a direct upload (cors `*`), then waits for Mux to create the
	 * asset.
	 */
	public async uploadFile(input: ServerUploadInput): Promise<NeutralAsset> {
		const assetId = await uploadFile(this.context, input, async (uploadId) =>
			this.resolveUpload(uploadId),
		)
		return muxAssetToNeutral(await this.client.getAsset(assetId))
	}

	public async resolveUpload(uploadId: string): Promise<null | UploadResolution> {
		return resolveUpload(this.context, uploadId)
	}

	// ---------------------------------------------------------------------------
	// Assets
	// ---------------------------------------------------------------------------

	public async getAsset(ref: ProviderRef): Promise<NeutralAsset | null> {
		try {
			return muxAssetToNeutral(await this.client.getAsset(requireAssetId(ref)))
		} catch (error) {
			if (error instanceof MuxError && error.isNotFound) {
				return null
			}
			throw error
		}
	}

	/**
	 * @description Pages through the environment's assets with Mux's cursor. `creator` matches
	 * `meta.creator_id`.
	 */
	public async listAssets({
		creator,
		cursor,
	}: { creator?: string; cursor?: string } = {}): Promise<{
		assets: NeutralAsset[]
		next?: string
	}> {
		const page = await this.client.listAssets({ cursor, limit: LIST_PAGE_SIZE })
		const owner = nonEmpty(creator)
		// Provider JSON: `data` may be missing.
		const assets = (Array.isArray(page.data) ? page.data : [])
			.filter((a) => a.is_live !== true && (owner === undefined || a.meta?.creator_id === owner))
			.map((asset) => muxAssetToNeutral(asset))
		return { assets, next: nonEmpty(page.next_cursor) }
	}

	public async updateAsset(ref: ProviderRef, patch: AssetPatch): Promise<NeutralAsset | null> {
		const asset = await updateAsset(this.context, requireAssetId(ref), patch)
		return asset ? muxAssetToNeutral(asset) : null
	}

	/**
	 * @description Switches an asset between public and signed playback: adds a playback id with the
	 * new policy, then deletes the ones with the old policy (Mux can't change a playback id's
	 * policy).
	 */
	public async setPlaybackPolicy(asset: MuxAsset, policy: 'public' | 'signed'): Promise<MuxAsset> {
		return setPlaybackPolicy(this.context, asset, policy)
	}

	/** @description Deletes an asset, or cancels an upload that has no asset yet. */
	public async deleteAsset(ref: ProviderRef): Promise<void> {
		await deleteAsset(this.context, ref)
	}

	// ---------------------------------------------------------------------------
	// Playback
	// ---------------------------------------------------------------------------

	/** @description Signs one token per audience for a signed playback id. Requires `signingKey`. */
	public signTokens(
		playbackId: string,
		expiresIn: number,
		overrides: { animated?: MuxAnimatedOptions } = {},
	): MuxPlaybackTokens {
		return signTokens(this.options, playbackId, expiresIn, overrides)
	}

	/**
	 * @description Whether every video of this provider is signed (the `signedPlayback` option).
	 * Unset: the plugin's `upload.signedPlayback` applies.
	 */
	public get signsPlayback(): boolean | undefined {
		return this.options.signedPlayback
	}

	public async playback(asset: StoredAsset, options: PlaybackOptions): Promise<PlaybackResult> {
		return playback(this.context, asset, options)
	}
}

/**
 * @description Mux Video as a video provider:
 *
 * ```ts
 * videoPlugin({ providers: [muxVideo({ tokenId, tokenSecret })] })
 * ```
 */
export const muxVideo = (options: MuxVideoOptions): MuxVideoProvider =>
	new MuxVideoProvider(options)
