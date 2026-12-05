/**
 * @description Hand-written types for the parts of the Bunny Stream API the plugin uses. They are
 * checked against the types generated from Bunny's OpenAPI spec (`openapi.ts`, see
 * `sdk-compat.ts`), but are kept separate so the published declarations never depend on the
 * generated file.
 *
 * @see https://video.bunnycdn.com/openapi/bunnynet-video-api.public.json
 */

/** @description `status` of a video in the Stream API (`VideoModelStatus`). */
export const BUNNY_VIDEO_STATUS = {
	Created: 0,
	Uploaded: 1,
	Processing: 2,
	Transcoding: 3,
	Finished: 4,
	Error: 5,
	UploadFailed: 6,
	JitSegmenting: 7,
	JitPlaylistsCreated: 8,
} as const

export type BunnyVideoStatus = (typeof BUNNY_VIDEO_STATUS)[keyof typeof BUNNY_VIDEO_STATUS]

/** @description `Status` of a webhook notification. These numbers differ from the API's `status`! */
export const BUNNY_WEBHOOK_STATUS = {
	Queued: 0,
	Processing: 1,
	Encoding: 2,
	Finished: 3,
	ResolutionFinished: 4,
	Failed: 5,
	PresignedUploadStarted: 6,
	PresignedUploadFinished: 7,
	PresignedUploadFailed: 8,
	CaptionsGenerated: 9,
	TitleOrDescriptionGenerated: 10,
	CaptionGenerationFailed: 11,
	ChaptersGenerated: 12,
	MomentsGenerated: 13,
	VideoDeleted: 32,
	SmartGenerationFailed: 33,
} as const

export type BunnyWebhookStatus = (typeof BUNNY_WEBHOOK_STATUS)[keyof typeof BUNNY_WEBHOOK_STATUS]

/** @description `IssueCodes` of a transcoding message, by number. */
export const BUNNY_ISSUE_CODES = [
	'Undefined',
	'StreamLengthsDifference',
	'TranscodingWarnings',
	'IncompatibleResolution',
	'InvalidFramerate',
	'VideoExceededMaxDuration',
	'AudioExceededMaxDuration',
	'OriginalCorrupted',
	'TranscriptionFailed',
	'JitIncompatible',
	'JitFailed',
	'CaptionGenerationFailed',
	'UnsupportedFileType',
	'LiveNoEncoderCapacity',
	'LiveStreamBlocked',
	'LiveTooManyIngests',
	'LiveRegionConflict',
	'LivePublishAfterEnd',
	'LiveMediaStalled',
	'LiveEncoderLost',
	'LiveFailedOverToBackup',
	'LiveIngestRejected',
	'LiveIngestTimeout',
	'LiveMaxDurationReached',
	'LiveLibraryDisabled',
	'LiveDisconnectTimeout',
] as const

export interface BunnyCaption {
	label?: null | string
	srclang?: null | string
	version?: number
}

export interface BunnyMetaTag {
	property?: null | string
	value?: null | string
}

export interface BunnyTranscodingMessage {
	/** @description Number from `BUNNY_ISSUE_CODES`. */
	issueCode?: number
	/** @description 0 Undefined, 1 Information, 2 Warning, 3 Error. */
	level?: number
	message?: null | string
	timeStamp?: string
	value?: null | string
}

/**
 * @description A video as returned by `GET /library/{libraryId}/videos/{videoId}` (`VideoModel`,
 * abridged).
 */
export interface BunnyVideo {
	/** @description Comma-separated resolutions that finished encoding, e.g. `360p,720p`. */
	availableResolutions?: null | string
	averageWatchTime?: number
	captions?: BunnyCaption[] | null
	category?: null | string
	collectionId?: null | string
	/** @description ISO date (Bunny may omit the time zone; it is UTC). */
	dateUploaded: string
	description?: null | string
	/** @description Encoding progress, 0–100. */
	encodeProgress: number
	framerate?: number
	guid: string
	/** @description MP4 fallback files (`play_720p.mp4`…) exist for this video. */
	hasMP4Fallback: boolean
	height: number
	isPublic?: boolean
	jitEncodingEnabled?: boolean | null
	/** @description Duration in seconds. */
	length: number
	metaTags?: BunnyMetaTag[] | null
	outputCodecs?: string
	status: BunnyVideoStatus
	/** @description Bytes. */
	storageSize: number
	thumbnailCount?: number
	/** @description E.g. `thumbnail.jpg`. */
	thumbnailFileName?: null | string
	title: string
	totalWatchTime?: number
	transcodingMessages?: BunnyTranscodingMessage[] | null
	videoLibraryId: number
	views?: number
	width: number
}

/** @description `PaginationListOfVideoModel`. */
export interface BunnyVideoList {
	currentPage?: number
	items?: BunnyVideo[] | null
	itemsPerPage?: number
	totalItems?: number
}

/** @description `StatusModel`, the body of most write responses and of errors. */
export interface BunnyStatusModel {
	message?: null | string
	statusCode?: number
	success?: boolean
}

export interface BunnyCreateVideoRequest {
	collectionId?: null | string
	/** @description Poster position in milliseconds. */
	thumbnailTime?: null | number
	title: string
}

export interface BunnyUpdateVideoRequest {
	collectionId?: null | string
	metaTags?: BunnyMetaTag[] | null
	title?: null | string
}

export interface BunnyFetchVideoRequest {
	headers?: null | Record<string, string>
	title?: null | string
	url: string
}

export interface BunnyAddCaptionRequest {
	/** @description Base64-encoded caption file. */
	captionsFile?: null | string
	label?: null | string
	/** @description Deprecated by Bunny (the path segment wins), still sent for older API versions. */
	srclang?: null | string
}

export interface BunnyTranscribeRequest {
	generateChapters?: boolean | null
	generateDescription?: boolean | null
	generateMoments?: boolean | null
	generateTitle?: boolean | null
	/** @description ISO 639-1. Detected automatically when omitted. */
	sourceLanguage?: null | string
	/** @description ISO 639-1 codes. */
	targetLanguages?: null | string[]
}

/** @description `VideoStatisticsModel`: charts keyed by UTC bucket start (`2026-11-01T00:00:00Z`). */
export interface BunnyStatistics {
	countryViewCounts?: null | Record<string, number>
	countryWatchTime?: null | Record<string, number>
	/** @description 0–100; `-1` when there isn't enough data. Per video only. */
	engagementScore?: number
	viewsChart?: null | Record<string, number>
	watchTimeChart?: null | Record<string, number>
}

/**
 * @description `VideoHeatmapModel`: segment index → intensity (0–100, the most-watched segment is
 * 100).
 */
export interface BunnyHeatmap {
	heatmap?: null | Record<string, number>
}

/** @description The JSON body of a Bunny Stream webhook. */
export interface BunnyWebhookPayload {
	EventId?: string
	IsLiveStreamWebhook?: boolean
	Reason?: null | string
	Status: number
	/** @description UTC timestamp of the event. */
	Timestamp?: string
	VideoGuid: string
	VideoLibraryId: number | string
}
