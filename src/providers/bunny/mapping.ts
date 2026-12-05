import type { CaptionTrack, NeutralAsset } from '../../core/provider.js'
import type { VideoStatus } from '../../core/status.js'
import { leadingInt, nonEmpty, toProviderData } from '../guards.js'
import type {
	BunnyCaption,
	BunnyMetaTag,
	BunnyVideo,
	BunnyVideoStatus,
	BunnyWebhookStatus,
} from './types.js'
import { BUNNY_ISSUE_CODES, BUNNY_VIDEO_STATUS, BUNNY_WEBHOOK_STATUS } from './types.js'
import { bunnyDateToIso } from './webhook.js'

/** @description API `status` → neutral status. */
export const BUNNY_API_STATUS_MAP: Record<BunnyVideoStatus, VideoStatus> = {
	[BUNNY_VIDEO_STATUS.Created]: 'waiting',
	[BUNNY_VIDEO_STATUS.Uploaded]: 'queued',
	[BUNNY_VIDEO_STATUS.Processing]: 'processing',
	[BUNNY_VIDEO_STATUS.Transcoding]: 'processing',
	[BUNNY_VIDEO_STATUS.Finished]: 'ready',
	[BUNNY_VIDEO_STATUS.Error]: 'error',
	[BUNNY_VIDEO_STATUS.UploadFailed]: 'error',
	[BUNNY_VIDEO_STATUS.JitSegmenting]: 'processing',
	[BUNNY_VIDEO_STATUS.JitPlaylistsCreated]: 'processing',
}

/**
 * @description Webhook `Status` → neutral status. Statuses that say nothing about the video's processing state
 * (captions, AI metadata, deletion) are missing: they map to `null`.
 */
export const BUNNY_WEBHOOK_STATUS_MAP: Partial<Record<BunnyWebhookStatus, VideoStatus>> = {
	[BUNNY_WEBHOOK_STATUS.Queued]: 'queued',
	[BUNNY_WEBHOOK_STATUS.Processing]: 'processing',
	[BUNNY_WEBHOOK_STATUS.Encoding]: 'processing',
	[BUNNY_WEBHOOK_STATUS.Finished]: 'ready',
	[BUNNY_WEBHOOK_STATUS.ResolutionFinished]: 'ready',
	[BUNNY_WEBHOOK_STATUS.Failed]: 'error',
	[BUNNY_WEBHOOK_STATUS.PresignedUploadStarted]: 'waiting',
	[BUNNY_WEBHOOK_STATUS.PresignedUploadFinished]: 'queued',
	[BUNNY_WEBHOOK_STATUS.PresignedUploadFailed]: 'error',
}

/** @description The neutral status a status table maps a (provider) number to, if any. */
const statusFrom = (
	map: Partial<Record<number, VideoStatus>>,
	status: null | number | undefined,
): VideoStatus | undefined =>
	typeof status === 'number' && Object.hasOwn(map, status) ? map[status] : undefined

/** @description Maps an API status to a neutral status. Unknown values → `queued`. */
export const bunnyApiStatus = (status: null | number | undefined): VideoStatus =>
	statusFrom(BUNNY_API_STATUS_MAP, status) ?? 'queued'

/**
 * @description Maps a webhook status to a neutral status, or `null` when the event isn't about
 * processing.
 */
export const bunnyWebhookStatus = (status: null | number | undefined): null | VideoStatus =>
	statusFrom(BUNNY_WEBHOOK_STATUS_MAP, status) ?? null

/**
 * @description The webhook status Bunny sends when a video reaches a neutral status (used by the
 * fake).
 */
export const NEUTRAL_TO_BUNNY_WEBHOOK_STATUS: Record<VideoStatus, BunnyWebhookStatus> = {
	error: BUNNY_WEBHOOK_STATUS.Failed,
	processing: BUNNY_WEBHOOK_STATUS.Encoding,
	queued: BUNNY_WEBHOOK_STATUS.Queued,
	ready: BUNNY_WEBHOOK_STATUS.Finished,
	waiting: BUNNY_WEBHOOK_STATUS.PresignedUploadStarted,
}

const positive = (value: unknown): null | number =>
	typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null

/** @description Reads a meta tag. */
export const metaTag = (tags: BunnyMetaTag[] | null | undefined, property: string): null | string =>
	tags?.find((t) => t.property === property)?.value ?? null

/**
 * @description Plugin meta (`meta` field) and creator as Bunny meta tags. Non-string values are
 * JSON-encoded.
 */
export const toMetaTags = (
	meta: Record<string, unknown> | undefined,
	creator?: string,
): BunnyMetaTag[] => {
	const tags: BunnyMetaTag[] = []
	for (const [property, value] of Object.entries(meta ?? {})) {
		if (
			value !== undefined &&
			value !== null &&
			/^[A-Za-z0-9._:'"-]+$/u.test(property) &&
			property !== 'creator'
		) {
			tags.push({ property, value: typeof value === 'string' ? value : JSON.stringify(value) })
		}
	}
	if (creator !== undefined && creator !== '') {
		tags.push({ property: 'creator', value: creator })
	}
	return tags
}

/** @description The error of a failed video: its last error-level transcoding message, if any. */
export const bunnyError = (
	video: Pick<BunnyVideo, 'status' | 'transcodingMessages'>,
): { code: null | string; message: null | string } => {
	if (
		video.status !== BUNNY_VIDEO_STATUS.Error &&
		video.status !== BUNNY_VIDEO_STATUS.UploadFailed
	) {
		return { code: null, message: null }
	}
	const messages = video.transcodingMessages ?? []
	const last = messages.toReversed().find((m) => m.level === 3) ?? messages.at(-1)
	const named =
		typeof last?.issueCode === 'number' && last.issueCode > 0
			? BUNNY_ISSUE_CODES[last.issueCode]
			: undefined
	// `Undefined` carries no information: fall back to the message's context value.
	const code =
		named ??
		nonEmpty(last?.value) ??
		(video.status === BUNNY_VIDEO_STATUS.UploadFailed ? 'UploadFailed' : 'Error')
	return { code, message: last?.message ?? null }
}

const bunnyProgress = (ready: boolean, encodeProgress: unknown): null | number => {
	if (ready) {
		return 100
	}
	return typeof encodeProgress === 'number' ? encodeProgress : null
}

/**
 * @description Maps a Bunny video to the neutral asset shape. `signedPlayback` mirrors the library
 * setting.
 */
export const videoToAsset = (
	video: BunnyVideo,
	{ signedPlayback = false }: { signedPlayback?: boolean } = {},
): NeutralAsset => {
	const status = bunnyApiStatus(video.status)
	const ready = video.status === BUNNY_VIDEO_STATUS.Finished
	const uploaded =
		video.status !== BUNNY_VIDEO_STATUS.Created && video.status !== BUNNY_VIDEO_STATUS.UploadFailed
	const date = bunnyDateToIso(video.dateUploaded)
	return {
		assetId: video.guid,
		createdAt: date,
		creator: metaTag(video.metaTags, 'creator'),
		duration: positive(video.length),
		error: bunnyError(video),
		height: positive(video.height),
		progress: bunnyProgress(ready, video.encodeProgress),
		providerData: toProviderData(video),
		readyToStream: ready,
		signedPlayback,
		size: positive(video.storageSize),
		status,
		// Provider JSON: a missing title is `null`.
		title: typeof video.title === 'string' ? video.title : null,
		uploadedAt: uploaded ? date : null,
		width: positive(video.width),
	}
}

/** @description Auto-generated caption tracks have a `-auto` language suffix (e.g. `en-auto`). */
export const isGeneratedCaption = (srclang: string): boolean => /-auto$/iu.test(srclang)

export const captionToNeutral = (caption: BunnyCaption): CaptionTrack | null => {
	const language = nonEmpty(caption.srclang)
	return language === undefined
		? null
		: {
				generated: isGeneratedCaption(language),
				label: caption.label ?? null,
				language,
				status: 'ready',
			}
}

/** @description MP4 fallback heights Bunny generates. */
export const MP4_FALLBACK_HEIGHTS = [1080, 720, 480, 360, 240] as const

/**
 * @description The best MP4 fallback file for a video: the highest available resolution Bunny makes
 * MP4s for (`play_720p.mp4`…). A library encoding only above 1080p gets an MP4 of that resolution.
 * Falls back to `play_720p.mp4` when the resolutions aren't known.
 */
export const mp4FallbackFile = (
	video: Partial<Pick<BunnyVideo, 'availableResolutions' | 'height'>> | null | undefined,
): string => {
	const available = new Set(
		(video?.availableResolutions ?? '')
			.split(',')
			.map((r) => leadingInt(r.trim()))
			.filter((n) => Number.isFinite(n)),
	)
	const height =
		MP4_FALLBACK_HEIGHTS.find((h) => available.has(h)) ??
		(available.size === 1 ? [...available][0] : undefined)
	return `play_${height ?? 720}p.mp4`
}
