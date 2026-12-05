/** @description Asset-shaped data exchanged with providers (see `./provider.ts`). */
import type { VideoStatus } from './status.js'

/**
 * @description Identifies a provider asset. Mux knows only the upload id until the file has
 * arrived.
 */
export interface ProviderRef {
	/** @description The provider's asset id (Cloudflare uid, Mux asset id, Bunny guid). */
	assetId?: null | string
	/** @description Playback id, for providers that separate it from the asset id (Mux). */
	playbackId?: null | string
	/** @description Upload id, for providers where an upload becomes an asset in a second step (Mux). */
	uploadId?: null | string
}

export type DownloadType = 'audio' | 'default'

export interface DownloadState {
	/** @description Percentage complete while `processing`. */
	percent?: null | number
	status: 'error' | 'processing' | 'ready'
	url?: null | string
}

export type Downloads = Partial<Record<DownloadType, DownloadState>>

export interface CaptionTrack {
	generated?: boolean
	label?: null | string
	/** @description BCP 47 language tag. */
	language: string
	status?: 'error' | 'processing' | 'ready'
}

/** @description An extra audio track (a dub, another language). The video's own audio isn't listed. */
export interface AudioTrack {
	/** @description Plays by default instead of the video's own audio. */
	default?: boolean
	id: string
	/** @description The name players show in their audio menu. */
	label: string
	/** @description BCP 47 tag, where the provider stores one (Mux). */
	language?: null | string
	status: 'error' | 'processing' | 'ready'
}

/** @description A new audio track, downloaded by the provider from a public http(s) `url`. */
export interface AudioTrackInput {
	label: string
	language?: string
	url: string
}

/** @description A provider asset in neutral form, as returned by every read. */
export interface NeutralAsset {
	allowedOrigins?: null | string[]
	assetId: string
	createdAt?: null | string
	creator?: null | string
	/** @description Seconds. */
	duration?: null | number
	error?: null | { code?: null | string; message?: null | string }
	height?: null | number
	playbackId?: null | string
	/** @description Encoding progress 0–100, when the provider reports it. */
	progress?: null | number
	/** @description The raw provider payload, stored (hidden) on the document for debugging. */
	providerData?: null | Record<string, unknown>
	readyAt?: null | string
	readyToStream: boolean
	/** @description Playback requires a signed token. */
	signedPlayback?: boolean
	/** @description Bytes. */
	size?: null | number
	status: VideoStatus
	/** @description Poster frame position in seconds. */
	thumbnailTime?: null | number
	/**
	 * @description The provider-side name of the asset (Cloudflare `meta.name`), used as the title
	 * when adopting.
	 */
	title?: null | string
	uploadedAt?: null | string
	/**
	 * @description The upload the asset came from, for two-step providers (Mux), so documents still
	 * pending match it.
	 */
	uploadId?: null | string
	width?: null | number
}

/** @description The poster an editor chose for a video. */
export type StoredPoster =
	| {
			/** @description A looping clip. Seconds. */
			clip: { duration: number; start: number }
			mode: 'animated'
	  }
	| {
			/** @description An absolute URL of the editor's image. */
			imageUrl: string
			mode: 'image'
	  }
	| {
			/** @description Providers with `posterFrame: 'choices'`: the generated thumbnail, 1-based. */
			choice?: null | number
			mode: 'frame'
			/** @description Providers with `posterFrame: 'time'`: the frame position in seconds. */
			time?: null | number
	  }

/** @description What the core knows about a stored video when it asks a provider for playback URLs. */
export interface StoredAsset {
	assetId: string
	downloads?: null | { audio?: null | string; mp4?: null | string }
	duration?: null | number
	height?: null | number
	playbackId?: null | string
	/** @description The editor's poster. Absent: the provider's default (or `thumbnailTime`). */
	poster?: null | StoredPoster
	providerData?: null | Record<string, unknown>
	signedPlayback: boolean
	width?: null | number
}

/** @description Where a watermark sits on the video. */
export type WatermarkPosition = 'bottom-left' | 'bottom-right' | 'center' | 'top-left' | 'top-right'

export const WATERMARK_POSITIONS: readonly WatermarkPosition[] = [
	'top-right',
	'top-left',
	'bottom-right',
	'bottom-left',
	'center',
]

/**
 * @description An image burned into the video while it's encoded. `margin` and `scale` (the image's width) are
 * percentages of the video's width, `opacity` 0–100. `imageUrl` is fetched by the provider.
 */
export interface WatermarkSpec {
	imageUrl: string
	margin: number
	name: string
	opacity: number
	position: WatermarkPosition
	scale: number
}

/** @description A new asset's watermark, with this provider's profile id when it keeps profiles. */
export type WatermarkInput = { profileId?: string } & WatermarkSpec

/** @description Settings shared by every way of creating an asset. */
export interface AssetSettings {
	/** @description Embed allow-list. Omit to use the provider's default. */
	allowedOrigins?: string[]
	/**
	 * @description Stored on the asset when the provider supports it (default: the uploading user's
	 * id).
	 */
	creator?: string
	meta?: Record<string, unknown>
	signedPlayback: boolean
	/** @description Poster frame position in seconds, when the provider can apply it at creation. */
	thumbnailTime?: number
	title: string
	/**
	 * @description The watermark to burn in, for providers with `capabilities.watermarks`. `null`:
	 * none, not even a watermark from the provider's own options. Undefined: the provider's own
	 * default, if any.
	 */
	watermark?: null | WatermarkInput
}
