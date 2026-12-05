import type {
	AudioTrack,
	AudioTrackInput,
	CaptionTrack,
	Downloads,
	DownloadType,
	NeutralAsset,
	ProviderRef,
	StoredAsset,
	WatermarkSpec,
} from './providerAssets.js'
import type {
	ProviderCapabilities,
	ProviderEndpoint,
	ProviderWebhook,
	WebhookSetup,
} from './providerCapabilities.js'
import type {
	AssetPatch,
	DirectUpload,
	ImportInput,
	PlaybackOptions,
	PlaybackResult,
	ServerUploadInput,
	UploadInput,
} from './providerUploads.js'
/**
 * @description The contract between the core plugin and a video provider (Cloudflare Stream, Mux,
 * Bunny Stream…).
 *
 * The core never imports a provider: it calls these methods and reads `capabilities` to decide
 * which admin panels and endpoints exist. Everything here is plain data, so providers can be
 * written and tested without Payload.
 */
import type { ProviderStats } from './stats.js'

export { WATERMARK_POSITIONS } from './providerAssets.js'
export type {
	AssetSettings,
	AudioTrack,
	AudioTrackInput,
	CaptionTrack,
	Downloads,
	DownloadState,
	DownloadType,
	NeutralAsset,
	ProviderRef,
	StoredAsset,
	StoredPoster,
	WatermarkInput,
	WatermarkPosition,
	WatermarkSpec,
} from './providerAssets.js'
export type {
	ProviderCapabilities,
	ProviderEndpoint,
	ProviderWebhook,
	WebhookEvent,
	WebhookResult,
	WebhookSetup,
} from './providerCapabilities.js'
export type {
	AssetPatch,
	DirectUpload,
	ImportInput,
	PlaybackOptions,
	PlaybackResult,
	PlaybackUrls,
	ServerUploadInput,
	UploadInput,
	UploadProtocol,
} from './providerUploads.js'

/** @description What the core offers a provider when it uploads a caption file. */
export interface CaptionUploadContext {
	/**
	 * @description Publishes the caption file at a short-lived, signed public URL served by the
	 * plugin, for providers that fetch captions from a URL instead of accepting the file (Mux). The
	 * URL works without a Payload session until it expires (default one hour), so the provider must
	 * be able to reach your server.
	 */
	publicUrl(): Promise<string>
}

/** @description The result of resolving a pending upload (see `VideoProvider.resolveUpload`). */
export type UploadResolution = {
	/** @description Set when the upload will never produce an asset (cancelled, expired, failed). */
	error?: { code: string; message: string }
} & ProviderRef

export interface VideoProvider {
	/** @description Extra audio tracks. Present exactly when `capabilities.audioTracks` is set. */
	audioTracks?: {
		add(ref: ProviderRef, input: AudioTrackInput): Promise<AudioTrack>
		list(ref: ProviderRef): Promise<AudioTrack[]>
		remove(ref: ProviderRef, id: string): Promise<void>
		/**
		 * @description Renames a track or makes it the default (unsetting the others; a default can't
		 * be unset).
		 */
		update?(
			ref: ProviderRef,
			id: string,
			patch: { default?: true; label?: string },
		): Promise<AudioTrack>
	}
	/** @description Caption tracks. Present exactly when `capabilities.captions` is set. */
	captions?: {
		generate?(ref: ProviderRef, language: string): Promise<CaptionTrack>
		list(ref: ProviderRef): Promise<CaptionTrack[]>
		remove(ref: ProviderRef, language: string): Promise<void>
		upload?(
			ref: ProviderRef,
			language: string,
			vtt: Blob | string,
			context: CaptionUploadContext,
		): Promise<CaptionTrack>
	}
	readonly capabilities: ProviderCapabilities
	/** @description Creates an upload the browser sends the file to. */
	createDirectUpload(input: UploadInput): Promise<DirectUpload>
	/**
	 * @description Deletes an asset. Resolves when it is already gone. Called with only `uploadId`
	 * for an upload that never became an asset (two-step providers cancel it; others may ignore it).
	 */
	deleteAsset(ref: ProviderRef): Promise<void>
	/** @description Downloads. Present exactly when `capabilities.downloads.managed` is `video`. */
	downloads?: {
		create(ref: ProviderRef, type: DownloadType): Promise<Downloads>
		list(ref: ProviderRef): Promise<Downloads>
		remove(ref: ProviderRef, type: DownloadType): Promise<void>
	}
	/** @description Extra endpoints the provider needs (mounted under `/providers/<id>`). */
	readonly endpoints?: ProviderEndpoint[]
	/** @description Reads an asset. Resolves `null` when it no longer exists. */
	getAsset(ref: ProviderRef): Promise<NeutralAsset | null>
	/** @description Unique id stored on every document, e.g. `cloudflare`. */
	readonly id: string
	/** @description Creates an asset from a public URL. Present when `capabilities.importFromUrl`. */
	importFromUrl?(input: ImportInput): Promise<NeutralAsset>
	/** @description Human-readable name for the admin, e.g. `Cloudflare Stream`. */
	readonly label: string
	/**
	 * @description Lists assets page by page (newest first). Present when
	 * `capabilities.adoptExisting`.
	 */
	listAssets?(input: {
		creator?: string
		cursor?: string
	}): Promise<{ assets: NeutralAsset[]; next?: string }>
	/**
	 * @description With `capabilities.signedPlayback: 'library'`: whether every video of this provider is signed.
	 * New videos are created this way, and existing ones are brought in line when they sync.
	 */
	readonly signsPlayback?: boolean
	/** @description Longest signed-token lifetime the provider accepts, in seconds. */
	readonly maxTokenTtlSeconds?: number
	/** @description Builds playback URLs, signed when the asset needs it. */
	playback(asset: StoredAsset, options: PlaybackOptions): Promise<PlaybackResult>
	/**
	 * @description Resolves a pending upload to its asset, when the provider creates assets in a
	 * second step (Mux). Resolves without `assetId` while the file hasn't arrived, with `error` when
	 * it never will, and `null` when the upload no longer exists.
	 */
	resolveUpload?(uploadId: string): Promise<null | UploadResolution>
	/**
	 * @description Pushes edited settings. `context.duration` is the stored duration, for providers that need it
	 * (Cloudflare stores the poster position as a fraction). Resolves `null` when nothing was sent.
	 */
	updateAsset(
		ref: ProviderRef,
		patch: AssetPatch,
		context: { duration?: null | number },
	): Promise<NeutralAsset | null>
	/**
	 * @description The URL of the frame at `seconds`, derived from a playback result's `thumbnail` URL. Used for
	 * generated storyboards and the admin's timeline. Present when frames can be addressed by time.
	 */
	frameUrl?(
		thumbnailUrl: string,
		seconds: number,
		size?: { height?: number; width?: number },
	): string
	/**
	 * @description The generated storyboard's WebVTT (e.g. over sprites), given the signed playback
	 * `thumbnail`.
	 */
	storyboardVtt?(asset: StoredAsset, thumbnailUrl: string): null | string
	/** @description Viewing stats. Present exactly when `capabilities.stats` is set. */
	readonly stats?: ProviderStats
	/**
	 * @description Generated thumbnails editors can choose as the poster (`posterFrame: 'choices'`),
	 * in order.
	 */
	posterChoices?(asset: StoredAsset): string[]
	/** @description Uploads a file from the server. Present when `capabilities.serverUpload`. */
	uploadFile?(input: ServerUploadInput): Promise<NeutralAsset>
	/** @description Watermark profiles. Present exactly when `capabilities.watermarks` is `profiles`. */
	readonly watermarks?: {
		/**
		 * @description Creates a profile from a spec and resolves its id. Profiles can't be changed,
		 * only replaced.
		 */
		createProfile(spec: WatermarkSpec): Promise<string>
		/**
		 * @description Deletes a profile. Videos already encoded with it keep their watermark. Resolves
		 * when it's gone already.
		 */
		deleteProfile(id: string): Promise<void>
	}
	/** @description Webhook handling. Present when webhooks are supported _and_ configured. */
	readonly webhook?: ProviderWebhook
	/**
	 * @description How to set up this provider's webhook (shown by the CLI, the admin and error
	 * messages).
	 */
	readonly webhookSetup?: WebhookSetup
}

/** @description A provider's poster and storyboard support, with the defaults applied. */
export const posterCapabilities = (caps: ProviderCapabilities) => ({
	animatedPoster: caps.animatedPoster ?? false,
	posterFrame: caps.posterFrame ?? (caps.thumbnailTime ? ('time' as const) : false),
	storyboard: caps.storyboard ?? false,
})

/** @description What the admin components need to know about a provider. */
export interface ClientProviderInfo {
	capabilities: ProviderCapabilities
	id: string
	label: string
}

export const clientProviderInfo = (provider: VideoProvider): ClientProviderInfo => ({
	capabilities: provider.capabilities,
	id: provider.id,
	label: provider.label,
})
