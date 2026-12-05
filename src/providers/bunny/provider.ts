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
import { leadingInt, nonEmpty } from '../guards.js'
import { BUNNY_CAPABILITIES, BUNNY_WEBHOOK_SETUP } from './capabilities.js'
import { BunnyStreamClient, BunnyStreamError } from './client.js'
import { metaTag, toMetaTags, videoToAsset } from './mapping.js'
import type { BunnyStreamOptions, ResolvedBunnyStreamOptions } from './options.js'
import { resolveBunnyOptions } from './options.js'
import { buildCaptions, buildStats, buildWebhook } from './providerFeatures.js'
import { playback, posterChoices, storyboardVtt } from './providerPlayback.js'
import type { BunnyContext } from './providerShared.js'
import { posterChoiceFile, requireGuid } from './providerShared.js'
import { createDirectUpload, importFromUrl, uploadFile } from './providerUploads.js'
import type { BunnyVideo } from './types.js'

export { BUNNY_CAPABILITIES } from './capabilities.js'

const LIST_PAGE_SIZE = 1000

/** @description Bunny Stream as a video provider. Create it with `bunnyStream({ … })`. */
export class BunnyStreamProvider implements VideoProvider {
	public readonly capabilities = BUNNY_CAPABILITIES
	public readonly captions: NonNullable<VideoProvider['captions']>
	public readonly client: BunnyStreamClient
	public readonly id: string
	public readonly label: string
	public readonly options: ResolvedBunnyStreamOptions
	public readonly stats: ProviderStats
	/**
	 * @description Tiles of the seek sprites, signed like the thumbnail. Layout:
	 * docs/providers/bunny.md.
	 */
	public readonly storyboardVtt = storyboardVtt
	public readonly webhook?: ProviderWebhook
	public readonly webhookSetup: WebhookSetup = BUNNY_WEBHOOK_SETUP

	public constructor(options: BunnyStreamOptions) {
		this.options = resolveBunnyOptions(options)
		this.id = this.options.id
		this.label = this.options.label
		this.client = new BunnyStreamClient({
			apiBaseUrl: this.options.apiBaseUrl,
			apiKey: this.options.apiKey,
			fetch: this.options.fetch,
			libraryId: this.options.libraryId,
		})
		this.stats = buildStats(this.client)
		this.captions = buildCaptions(this.client)
		if (nonEmpty(this.options.webhook.secret) !== undefined) {
			this.webhook = buildWebhook(this.options)
		}
	}

	/**
	 * @description Whether every video in the library is signed (`signedPlayback`, the library's
	 * token authentication).
	 */
	public get signsPlayback(): boolean {
		return this.options.signedPlayback
	}

	private get context(): BunnyContext {
		return { client: this.client, options: this.options }
	}

	private asset(video: BunnyVideo): NeutralAsset {
		return videoToAsset(video, { signedPlayback: this.signsPlayback })
	}

	// ---------------------------------------------------------------------------
	// Uploads
	// ---------------------------------------------------------------------------

	/**
	 * @description Creates the video, then signs a tus upload the browser sends straight to Bunny
	 * (`AuthorizationSignature` = SHA256(libraryId + apiKey + expires + videoId)). The API key itself
	 * never leaves the server.
	 */
	public async createDirectUpload(input: UploadInput): Promise<DirectUpload> {
		return createDirectUpload(this.context, input)
	}

	/**
	 * @description Has Bunny fetch the video. Bunny documents no video id in the response, so when it doesn't send
	 * one the video is found by a unique temporary title, which is then replaced by the real one.
	 */
	public async importFromUrl(input: ImportInput): Promise<NeutralAsset> {
		const guid = await importFromUrl(this.context, input)
		const asset = this.asset(await this.client.getVideo(guid))
		// Bunny is fetching the file, so the video isn't waiting for an upload from us.
		return asset.status === 'waiting' ? { ...asset, status: 'queued' } : asset
	}

	public async uploadFile(input: ServerUploadInput): Promise<NeutralAsset> {
		const guid = await uploadFile(this.context, input)
		return this.asset(await this.client.getVideo(guid))
	}

	// ---------------------------------------------------------------------------
	// Assets
	// ---------------------------------------------------------------------------

	public async getAsset(ref: ProviderRef): Promise<NeutralAsset | null> {
		try {
			return this.asset(await this.client.getVideo(requireGuid(ref)))
		} catch (error) {
			if (error instanceof BunnyStreamError && error.isNotFound) {
				return null
			}
			throw error
		}
	}

	/** @description Pages through the library, newest first; the cursor is the next page number. */
	public async listAssets({
		creator,
		cursor,
	}: { creator?: string; cursor?: string } = {}): Promise<{
		assets: NeutralAsset[]
		next?: string
	}> {
		const page = Math.max(1, leadingInt(cursor ?? '1') || 1)
		const collection = nonEmpty(this.options.collectionId)
		const list = await this.client.listVideos({
			itemsPerPage: LIST_PAGE_SIZE,
			orderBy: 'date',
			page,
			...(collection === undefined ? {} : { collection }),
		})
		const items = list.items ?? []
		const perPage =
			list.itemsPerPage === undefined || list.itemsPerPage === 0
				? LIST_PAGE_SIZE
				: list.itemsPerPage
		const total = list.totalItems ?? 0
		const next = items.length > 0 && page * perPage < total ? String(page + 1) : undefined
		const owner = nonEmpty(creator)
		const assets = items
			.filter((v) => owner === undefined || metaTag(v.metaTags, 'creator') === owner)
			.map((v) => this.asset(v))
		return { assets, next }
	}

	/**
	 * @description Pushes the title and meta tags. Signing, origins and the poster are library or
	 * creation settings.
	 */
	public async updateAsset(ref: ProviderRef, patch: AssetPatch): Promise<NeutralAsset | null> {
		const poster = patch.poster
		if (patch.title === undefined && patch.meta === undefined && !poster) {
			return null
		}
		const guid = requireGuid(ref)
		if (patch.title !== undefined || patch.meta !== undefined) {
			const current = await this.client.getVideo(guid)
			const title = nonEmpty(patch.title)
			await this.client.updateVideo(guid, {
				...(patch.meta === undefined
					? {}
					: {
							metaTags: toMetaTags(patch.meta, metaTag(current.metaTags, 'creator') ?? undefined),
						}),
				...(title === undefined ? {} : { title }),
			})
		}
		if (poster) {
			// One of the generated thumbnails, or an image URL that Bunny fetches (it must be public).
			await this.client.setThumbnail(
				guid,
				'choice' in poster ? posterChoiceFile(poster.choice) : poster.imageUrl,
			)
		}
		return this.asset(await this.client.getVideo(guid))
	}

	public posterChoices(asset: StoredAsset): string[] {
		return posterChoices(this.options, asset)
	}

	public async deleteAsset(ref: ProviderRef): Promise<void> {
		await this.client.deleteVideo(requireGuid(ref))
	}

	// ---------------------------------------------------------------------------
	// Playback
	// ---------------------------------------------------------------------------

	/**
	 * @description Playback URLs. Token authentication is library-wide, so whether URLs are signed follows the
	 * configured keys (not the document): the embed URL gets a view token (`embedTokenKey`), the CDN
	 * files a directory token (`cdnTokenKey`) that also covers HLS renditions and segments.
	 */
	public async playback(asset: StoredAsset, options: PlaybackOptions): Promise<PlaybackResult> {
		return playback(this.options, asset, options)
	}
}

/**
 * @description Bunny Stream as a video provider:
 *
 * ```ts
 * videoPlugin({ providers: [bunnyStream({ libraryId, apiKey, cdnHostname })] })
 * ```
 */
export const bunnyStream = (options: BunnyStreamOptions): BunnyStreamProvider =>
	new BunnyStreamProvider(options)
