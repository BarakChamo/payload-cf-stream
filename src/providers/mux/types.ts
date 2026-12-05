/**
 * @description The parts of the Mux Video REST API this plugin uses, written by hand from the
 * OpenAPI spec (https://www.mux.com/api-spec.json). `sdk-compat.ts` checks them against the
 * official `@mux/ts` types.
 */

export const MUX_ASSET_STATUSES = ['preparing', 'ready', 'errored'] as const
export type MuxAssetStatus = (typeof MUX_ASSET_STATUSES)[number]

export const MUX_UPLOAD_STATUSES = [
	'waiting',
	'asset_created',
	'errored',
	'cancelled',
	'timed_out',
] as const
export type MuxUploadStatus = (typeof MUX_UPLOAD_STATUSES)[number]

export type MuxPlaybackPolicy = 'drm' | 'public' | 'signed'

export interface MuxPlaybackId {
	id: string
	policy: MuxPlaybackPolicy
}

export type MuxTrackStatus = 'deleted' | 'errored' | 'preparing' | 'ready' | 'skipped'

export interface MuxTrack {
	closed_captions?: boolean
	duration?: number
	id: string
	language_code?: string
	max_frame_rate?: number
	max_height?: number
	max_width?: number
	name?: string
	passthrough?: string
	primary?: boolean
	status?: MuxTrackStatus
	text_source?:
		| 'embedded'
		| 'generated_live'
		| 'generated_live_final'
		| 'generated_vod'
		| 'uploaded'
	text_type?: 'chapters' | 'subtitles'
	type: 'audio' | 'text' | 'video'
}

export type MuxStaticRenditionResolution =
	| '1080p'
	| '1440p'
	| '2160p'
	| '270p'
	| '360p'
	| '480p'
	| '540p'
	| '720p'
	| 'audio-only'
	| 'highest'

export interface MuxStaticRendition {
	ext?: 'm4a' | 'mp4'
	filesize?: string
	id?: string
	name?:
		| `${Exclude<MuxStaticRenditionResolution, 'audio-only'> | 'capped-1080p' | 'high' | 'low' | 'medium'}.mp4`
		| 'audio.m4a'
	passthrough?: string
	resolution?: MuxStaticRenditionResolution
	status?: 'errored' | 'preparing' | 'ready' | 'skipped'
	type?: 'advanced' | 'standard'
}

/** @description The deprecated `mp4_support` setting. */
export type MuxMp4Support =
	| 'audio-only'
	| 'audio-only,capped-1080p'
	| 'capped-1080p'
	| 'none'
	| 'standard'

export interface MuxAssetMeta {
	creator_id?: string
	external_id?: string
	title?: string
}

export interface MuxAssetProgress {
	progress: number
	state: 'completed' | 'errored' | 'ingesting' | 'live' | 'optimizing' | 'transcoding'
}

export interface MuxAsset {
	aspect_ratio?: string
	/** @description Unix seconds, as a string. */
	created_at?: string
	duration?: number
	errors?: { messages?: string[]; type?: string }
	id: string
	is_live?: boolean
	max_resolution_tier?: '1080p' | '1440p' | '2160p'
	max_stored_resolution?: 'Audio only' | 'FHD' | 'HD' | 'SD' | 'UHD'
	meta?: MuxAssetMeta
	/**
	 * @description Deprecated way of creating MP4s, still found on older assets. Mux doesn't allow
	 * mixing it with the static renditions API: such assets report one aggregate
	 * `static_renditions.status`, and their files have no `id` or `status`.
	 */
	mp4_support?: MuxMp4Support
	passthrough?: string
	playback_ids?: MuxPlaybackId[]
	progress?: MuxAssetProgress
	resolution_tier?: '1080p' | '1440p' | '2160p' | '720p' | 'audio-only'
	/**
	 * @description `status` is the aggregate state of `mp4_support` renditions only (not of the
	 * static renditions API).
	 */
	static_renditions?: {
		files?: MuxStaticRendition[]
		status?: 'disabled' | 'errored' | 'preparing' | 'ready'
	}
	status: MuxAssetStatus
	test?: boolean
	thumbnail_time?: number
	tracks?: MuxTrack[]
	upload_id?: string
	video_quality?: 'basic' | 'plus' | 'premium'
}

export interface MuxUpload {
	asset_id?: string
	cors_origin?: string
	error?: { message?: string; type?: string }
	id: string
	new_asset_settings?: MuxNewAssetSettings
	status: MuxUploadStatus
	test?: boolean
	timeout?: number
	/** @description The one-time URL the file is PUT to. */
	url?: string
}

/**
 * @description How an overlay (watermark) image is placed on the video. Margins, width and height
 * are percentages (`"5%"`, of the video's width or height) or pixels (`"40px"`, as if the video
 * were 1920×1080).
 */
export interface MuxOverlaySettings {
	height?: string
	horizontal_align?: 'center' | 'left' | 'right'
	horizontal_margin?: string
	/** @description A percentage. Default `"100%"`. */
	opacity?: string
	/** @description Default `top`. */
	vertical_align?: 'bottom' | 'middle' | 'top'
	vertical_margin?: string
	width?: string
}

/**
 * @description An asset input: the video (first; omitted for uploads) or an overlay image with
 * `overlay_settings`.
 */
export interface MuxInput {
	generated_subtitles?: { language_code: string; name?: string }[]
	overlay_settings?: MuxOverlaySettings
	url?: string
}

/** @description Settings shared by `POST /video/v1/assets` and an upload's `new_asset_settings`. */
export interface MuxNewAssetSettings {
	inputs?: MuxInput[]
	max_resolution_tier?: '1080p' | '1440p' | '2160p'
	meta?: MuxAssetMeta
	passthrough?: string
	playback_policies?: MuxPlaybackPolicy[]
	static_renditions?: { resolution: MuxStaticRenditionResolution }[]
	test?: boolean
	video_quality?: 'basic' | 'plus' | 'premium'
}

export interface MuxCreateUploadRequest {
	cors_origin: string
	new_asset_settings: MuxNewAssetSettings
	test?: boolean
	timeout?: number
}

export type MuxCreateAssetRequest = MuxNewAssetSettings & { inputs: MuxInput[] }

export interface MuxUpdateAssetRequest {
	meta?: MuxAssetMeta
	passthrough?: string
	thumbnail_time?: number
}

export type MuxCreateTrackRequest = {
	language_code: string
	name?: string
	passthrough?: string
	url: string
} & ({ closed_captions?: boolean; text_type: 'subtitles'; type: 'text' } | { type: 'audio' })

export interface MuxUpdateTrackRequest {
	language_code?: string
	name?: string
}

export interface MuxSigningKey {
	/** @description Unix seconds, as a string. */
	created_at: string
	id: string
	/** @description Base64-encoded PEM. Only returned once, when the key is created. */
	private_key?: string
}

export interface MuxListAssetsQuery {
	cursor?: string
	limit?: number
	page?: number
	upload_id?: string
}

export interface MuxListAssetsResponse {
	data: MuxAsset[]
	next_cursor?: null | string
}

/**
 * @description A webhook notification. `data` is an asset, an upload, a track or a static
 * rendition, by `type`.
 */
export interface MuxWebhookEvent {
	attempts?: unknown[]
	created_at?: string
	data: Record<string, unknown>
	environment?: { id?: string; name?: string }
	id: string
	object?: { id: string; type: string }
	type: string
}

/**
 * @description Languages Mux generates captions for, from
 * https://www.mux.com/docs/guides/add-autogenerated-captions-and-use-transcripts.
 */
export const MUX_GENERATED_CAPTION_LANGUAGES = [
	'en',
	'es',
	'it',
	'pt',
	'de',
	'fr',
	'pl',
	'ru',
	'nl',
	'ca',
	'tr',
	'sv',
	'uk',
	'no',
	'fi',
	'sk',
	'el',
	'cs',
	'hr',
	'da',
	'ro',
	'bg',
	'auto',
] as const

// -----------------------------------------------------------------------------
// Mux Data (viewing stats). https://www.mux.com/docs/api-reference/data
// -----------------------------------------------------------------------------

/**
 * @description `meta` and `timeframe` (epoch seconds, as Mux snapped them to its buckets) of a Data
 * API response.
 */
interface MuxDataEnvelope<T> {
	data: T
	meta?: { aggregation?: string; granularity?: string }
	timeframe?: number[]
	total_row_count?: null | number
}

/**
 * @description `GET /data/v1/metrics/{metric}/overall`. `total_playing_time` and `total_watch_time`
 * are milliseconds.
 */
export type MuxMetricOverall = MuxDataEnvelope<{
	global_value?: null | number
	total_playing_time?: null | number
	total_views?: null | number
	total_watch_time?: null | number
	value?: null | number
}>

/**
 * @description `GET /data/v1/metrics/{metric}/timeseries`: rows of `[bucket start (ISO), value,
 * views with a value]`, the numbers sometimes as strings, `null` for empty buckets.
 */
export type MuxMetricTimeseries = MuxDataEnvelope<(null | number | string)[][]>

/**
 * @description `GET /data/v1/metrics/{metric}/breakdown`: one row per value of `group_by`
 * (`field`).
 */
export type MuxMetricBreakdown = MuxDataEnvelope<
	{
		field?: null | string
		negative_impact?: number
		total_playing_time?: null | number
		total_watch_time?: null | number
		value?: null | number
		views?: null | number
	}[]
>

/**
 * @description `GET /data/v1/engagement/assets/{id}/heatmap` (beta): engagement per evenly spaced
 * slice of the video. The API reference names the array `heatmap`; the guide shows `value` and
 * `total_views`.
 */
export type MuxEngagementHeatmap = MuxDataEnvelope<{
	asset_id?: null | string
	heatmap?: number[]
	total_views?: null | number
	value?: number[]
}>
