/** @description The documents the plugin stores (see `../types.ts`). */
import type { PlaybackUrls, WatermarkPosition } from '../core/provider.js'
import type { VideoStatus } from '../core/status.js'

/** @description The shape of a video document stored by the plugin. */
export interface VideoDoc {
	allowedOrigins?: null | string[]
	/**
	 * @description Provider id and asset id joined (`cloudflare:abc…`); unique, maintained by the
	 * plugin.
	 */
	assetKey?: null | string
	/** @description The provider's asset id (Cloudflare uid, Mux asset id, Bunny guid). */
	assetId?: null | string
	/**
	 * @description Extra audio tracks, mirrored from the provider (the video's own audio isn't
	 * listed).
	 */
	audioTracks?:
		| null
		| {
				id?: null | string
				isDefault?: boolean | null
				label?: null | string
				language?: null | string
				status?: null | string
				/** @description The provider's track id. */
				trackId: string
		  }[]
	captions?:
		| null
		| {
				generated?: boolean | null
				id?: null | string
				label?: null | string
				language: string
				status?: null | string
		  }[]
	createdAt?: string
	creator?: null | string
	downloads?: null | {
		audio?: null | string
		audioPercent?: null | number
		mp4?: null | string
		mp4Percent?: null | number
	}
	duration?: null | number
	error?: null | { code?: null | string; message?: null | string }
	height?: null | number
	id: number | string
	lastSyncedAt?: null | string
	meta?: null | Record<string, unknown>
	/** @description Review state, when `moderation` is on. */
	moderation?: null | VideoModerationStatus
	/**
	 * @description The user who uploaded the video, when `ownership` is on (an id, or the user when
	 * populated).
	 */
	owner?: null | number | string | { id: number | string }
	/** @description Virtual: playback URLs, populated on read. */
	playback?: null | VideoPlayback
	/** @description Playback id, for providers that separate it from the asset id (Mux). */
	playbackId?: null | string
	/**
	 * @description The poster editors chose (see `VideoPosterMode`). The frame position is
	 * `thumbnailTime`.
	 */
	poster?: null | {
		/**
		 * @description Providers with `posterFrame: 'choices'` (Bunny): which generated thumbnail,
		 * 1-based.
		 */
		choice?: null | number
		/** @description Animated posters: clip length in seconds. */
		clipDuration?: null | number
		/** @description Animated posters: clip start in seconds. */
		clipStart?: null | number
		/**
		 * @description The image (an id, or the document when populated), with
		 * `poster.imageCollection`.
		 */
		image?: null | number | string | { id: number | string; url?: null | string }
		/** @description The image's absolute URL, resolved when the video is saved. */
		imageUrl?: null | string
		mode?: null | VideoPosterMode
	}
	/** @description Encoding progress 0–100, when the provider reports it. */
	progress?: null | number
	/** @description Id of the provider that stores the video, e.g. `cloudflare`. */
	provider?: null | string
	/** @description The provider's raw payload from the last sync (hidden). */
	providerData?: null | Record<string, unknown>
	readyAt?: null | string
	readyToStream?: boolean | null
	/** @description Previous asset, kept until a replacement upload is ready. */
	replacedAssetId?: null | string
	/** @description Playback requires a signed token. */
	signedPlayback?: boolean | null
	size?: null | number
	status?: null | VideoStatus
	/** @description Poster frame position in seconds. */
	thumbnailTime?: null | number
	title?: null | string
	updatedAt?: string
	uploadedAt?: null | string
	/** @description Pending upload id, for providers that create the asset in a second step (Mux). */
	uploadId?: null | string
	/**
	 * @description The watermark burned in when the video was encoded (an id, or the document when
	 * populated), with `watermarks`.
	 */
	watermark?: null | number | string | { id: number | string; name?: string }
	width?: null | number
}

export const DEFAULT_WATERMARKS_SLUG = 'video-watermarks'

/**
 * @description A watermark document (`watermarks` option). Margin and scale are percentages of the
 * video's width.
 */
export interface WatermarkDoc {
	id: number | string
	/** @description An upload (with `watermarks.imageCollection`), or `url`. */
	image?: null | number | string | { id: number | string; url?: null | string }
	/** @description The image's absolute URL, resolved on save. */
	imageUrl?: null | string
	margin?: null | number
	name: string
	/** @description 0–100. */
	opacity?: null | number
	position?: null | WatermarkPosition
	/**
	 * @description Provider profiles made from it, by provider id (`key`: the settings they were made
	 * from).
	 */
	profiles?: null | Record<string, { id: string; key: string }>
	scale?: null | number
	url?: null | string
}

export type VideoModerationStatus = 'approved' | 'pending' | 'rejected'

/**
 * @description `frame`: a still frame. `animated`: a looping clip. `image`: an image from
 * `poster.imageCollection`.
 */
export type VideoPosterMode = 'animated' | 'frame' | 'image'

/** @description Result of the playback endpoint / server API, and the virtual `playback` field. */
export interface VideoPlayback {
	assetId: string
	/** @description ISO timestamp when the signed token expires. */
	expiresAt?: string
	/**
	 * @description Mux Data environment key (public), when the Mux provider sets `data.envKey`. See
	 * `monitorMuxData`.
	 */
	muxDataEnvKey?: string
	playbackId?: string
	provider: string
	readyToStream: boolean
	/** @description True when the URLs below contain a signed token. */
	signed: boolean
	/** @description True when the video requires signed playback URLs. */
	signedPlayback: boolean
	status: null | VideoStatus
	token?: string
	/** @description Null when the video requires signed URLs but the reader may not receive a token. */
	urls: null | PlaybackUrls
}
