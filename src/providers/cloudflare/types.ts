/**
 * @description Types for the subset of the Cloudflare Stream REST API used by this plugin.
 *
 * @see https://developers.cloudflare.com/api/resources/stream/
 */

export type StreamVideoState =
	| 'downloading'
	| 'error'
	| 'inprogress'
	| 'live-inprogress'
	| 'pendingupload'
	| 'queued'
	| 'ready'

export const STREAM_VIDEO_STATES: readonly StreamVideoState[] = [
	'pendingupload',
	'downloading',
	'queued',
	'inprogress',
	'ready',
	'error',
	'live-inprogress',
] as const

export interface StreamVideoStatus {
	errorReasonCode?: string
	errorReasonText?: string
	/** @description Webhook error payloads have been documented with these spellings too. */
	errReasonCode?: string
	errReasonText?: string
	pctComplete?: string
	state: StreamVideoState
}

export interface StreamVideo {
	allowedOrigins?: string[]
	created?: string
	creator?: null | string
	duration?: number
	input?: { height?: number; width?: number }
	liveInput?: string
	maxDurationSeconds?: null | number
	meta?: Record<string, unknown>
	modified?: string
	playback?: { dash?: string; hls?: string }
	preview?: string
	readyToStream?: boolean
	readyToStreamAt?: null | string
	requireSignedURLs?: boolean
	scheduledDeletion?: null | string
	size?: number
	status?: StreamVideoStatus
	thumbnail?: string
	thumbnailTimestampPct?: number
	uid: string
	uploaded?: null | string
	uploadExpiry?: null | string
	/**
	 * @description The watermark profile applied while encoding, if any (Cloudflare returns the whole
	 * profile).
	 */
	watermark?: null | ({ uid: string } & Partial<StreamWatermark>)
}

export const STREAM_WATERMARK_POSITIONS = [
	'upperRight',
	'upperLeft',
	'lowerLeft',
	'lowerRight',
	'center',
] as const
export type StreamWatermarkPosition = (typeof STREAM_WATERMARK_POSITIONS)[number]

/**
 * @description Settings of a watermark profile (`POST /stream/watermarks`). Profiles can't be
 * changed after creation.
 */
export interface StreamWatermarkSettings {
	name?: string
	/** @description 0 (transparent) to 1 (opaque). Default 1. */
	opacity?: number
	/**
	 * @description Space between the image and the video's edges, 0 to 1. Default 0.05. Ignored for
	 * `center`.
	 */
	padding?: number
	/** @description Default `upperRight`. */
	position?: StreamWatermarkPosition
	/** @description The image's size relative to the video, 0 to 1. Default 0.15. */
	scale?: number
}

/** @description A watermark profile. */
export type StreamWatermark = {
	created?: string
	/** @description The URL the image was downloaded from, for profiles created from a URL. */
	downloadedFrom?: null | string
	height?: number
	size?: number
	uid: string
	width?: number
} & StreamWatermarkSettings

export interface StreamApiMessage {
	code: number
	message: string
}

export interface StreamApiEnvelope<T> {
	errors: StreamApiMessage[]
	messages?: StreamApiMessage[]
	range?: number
	result: T
	success: boolean
	total?: number
}

/** @description Fields accepted when creating uploads or updating videos. */
export interface StreamVideoSettings {
	allowedOrigins?: string[]
	creator?: string
	maxDurationSeconds?: number
	meta?: Record<string, unknown>
	requireSignedURLs?: boolean
	scheduledDeletion?: null | string
	thumbnailTimestampPct?: number
}

export type DirectUploadRequest = {
	/** @description RFC3339 timestamp after which the upload URL stops working. */
	expiry?: string
	maxDurationSeconds: number
	watermark?: { uid: string }
} & Omit<StreamVideoSettings, 'maxDurationSeconds'>

export interface DirectUploadResult {
	scheduledDeletion?: null | string
	uid: string
	uploadURL: string
}

export type TusUploadRequest = {
	expiry?: string
	name?: string
	/** @description File size in bytes (Upload-Length). */
	uploadLength: number
	watermarkUID?: string
} & Pick<
	StreamVideoSettings,
	| 'allowedOrigins'
	| 'creator'
	| 'maxDurationSeconds'
	| 'requireSignedURLs'
	| 'scheduledDeletion'
	| 'thumbnailTimestampPct'
>

export interface TusUploadResult {
	/** @description One-time tus upload URL the browser PATCHes chunks to. */
	location: string
	uid: string
}

export type CopyFromUrlRequest = (
	| {
			/** @description The video's URL. */
			input: string
			url?: never
	  }
	| {
			input?: never
			/**
			 * @deprecated Cloudflare deprecated `url` in favor of `input`; the client sends it as
			 *   `input`.
			 */
			url: string
	  }
) & {
	watermark?: { uid: string }
} & StreamVideoSettings

export interface ListVideosQuery {
	after?: string
	asc?: boolean
	before?: string
	creator?: string
	limit?: number
	search?: string
	status?: StreamVideoState
}

export interface StreamSigningKey {
	created?: string
	id: string
	/** @description Base64-encoded JWK (only returned on creation) */
	jwk?: string
	/** @description Base64-encoded PEM (only returned on creation) */
	pem?: string
}

export interface StreamAccessRule {
	action: 'allow' | 'block'
	country?: string[]
	ip?: string[]
	type: 'any' | 'ip.geoip.country' | 'ip.src'
}

export interface CreateTokenRequest {
	accessRules?: StreamAccessRule[]
	downloadable?: boolean
	/** @description Unix seconds. */
	exp?: number
	/** @description Unix seconds. */
	nbf?: number
}

export interface StreamCaption {
	generated?: boolean
	label?: string
	language: string
	status?: 'error' | 'inprogress' | 'ready'
}

/**
 * @description An additional audio track (`/stream/{id}/audio`). The video's own audio is not
 * listed.
 */
export interface StreamAudioTrack {
	default?: boolean
	label: string
	status?: 'error' | 'queued' | 'ready'
	uid: string
}

export interface StreamDownloadStatus {
	percentComplete?: number
	status: 'error' | 'inprogress' | 'ready'
	url?: string
}

export interface StreamDownloads {
	audio?: StreamDownloadStatus
	default?: StreamDownloadStatus
}

export type StreamDownloadType = 'audio' | 'default'

export interface StreamWebhook {
	modified?: string
	notificationUrl: string
	secret?: string
}

export interface StreamStorageUsage {
	creator?: string
	totalStorageMinutes: number
	totalStorageMinutesLimit: number
	videoCount: number
}

/**
 * @description Languages Cloudflare generates captions for, from
 * https://developers.cloudflare.com/stream/edit-videos/adding-captions/.
 */
export const CLOUDFLARE_GENERATED_CAPTION_LANGUAGES = [
	'cs',
	'de',
	'en',
	'es',
	'fr',
	'it',
	'ja',
	'ko',
	'nl',
	'pl',
	'pt',
	'ru',
] as const
