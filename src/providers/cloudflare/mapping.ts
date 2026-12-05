import type {
	AudioTrack,
	CaptionTrack,
	Downloads,
	DownloadState,
	NeutralAsset,
	WatermarkPosition,
	WatermarkSpec,
} from '../../core/provider.js'
import type { VideoStatus } from '../../core/status.js'
import { isSetNumber, leadingFloat, toProviderData } from '../guards.js'
import type {
	StreamAudioTrack,
	StreamCaption,
	StreamDownloads,
	StreamDownloadStatus,
	StreamVideo,
	StreamVideoState,
	StreamWatermarkPosition,
	StreamWatermarkSettings,
} from './types.js'
import { normalizeVideoError } from './webhook.js'

/** @description Cloudflare video states → neutral statuses. */
export const CLOUDFLARE_STATUS_MAP: Record<StreamVideoState, VideoStatus> = {
	downloading: 'queued',
	error: 'error',
	inprogress: 'processing',
	'live-inprogress': 'processing',
	pendingupload: 'waiting',
	queued: 'queued',
	ready: 'ready',
}

const isStreamVideoState = (state: string): state is StreamVideoState =>
	Object.hasOwn(CLOUDFLARE_STATUS_MAP, state)

/**
 * @description Maps a Cloudflare state (or any legacy stored value) to a neutral status. Unknown
 * values → `queued`.
 */
export const cloudflareStatus = (state: null | string | undefined): VideoStatus =>
	state !== null && state !== undefined && isStreamVideoState(state)
		? CLOUDFLARE_STATUS_MAP[state]
		: 'queued'

const toNumber = (value: unknown): number => {
	if (typeof value === 'string') {
		return leadingFloat(value)
	}
	return typeof value === 'number' ? value : Number.NaN
}

const toNumberOrNull = (value: unknown, { positive = false } = {}): null | number => {
	const n = toNumber(value)
	if (!Number.isFinite(n)) {
		return null
	}
	if (positive ? n <= 0 : n < 0) {
		return null
	}
	return n
}

/**
 * @description Converts a fraction of the duration to seconds (Cloudflare stores the poster
 * position as 0–1).
 */
export const pctToSeconds = (pct: unknown, duration: null | number | undefined): null | number => {
	const fraction = toNumberOrNull(pct)
	if (fraction === null || !isSetNumber(duration) || duration <= 0) {
		return null
	}
	return Math.round(fraction * duration * 1000) / 1000
}

/**
 * @description Converts seconds to Cloudflare's 0–1 fraction of the duration, or null without a
 * duration.
 */
export const secondsToPct = (
	seconds: number,
	duration: null | number | undefined,
): null | number => {
	if (!isSetNumber(duration) || duration <= 0 || !(seconds >= 0)) {
		return null
	}
	return Math.min(1, Math.max(0, seconds / duration))
}

/** @description Maps a Cloudflare video object to the neutral asset shape. */
export const videoToAsset = (video: StreamVideo): NeutralAsset => {
	const error = normalizeVideoError(video)
	const state = video.status?.state
	const status = cloudflareStatus(state)
	const duration = toNumberOrNull(video.duration)
	const pct = toNumberOrNull(video.status?.pctComplete)
	return {
		allowedOrigins: video.allowedOrigins ?? [],
		assetId: video.uid,
		createdAt: video.created ?? null,
		creator: video.creator ?? null,
		duration,
		error: { code: error.code ?? null, message: error.text ?? null },
		height: toNumberOrNull(video.input?.height, { positive: true }),
		progress: state === 'ready' ? 100 : pct,
		providerData: toProviderData(video),
		readyAt: video.readyToStreamAt ?? null,
		readyToStream: Boolean(video.readyToStream),
		signedPlayback: Boolean(video.requireSignedURLs),
		size: toNumberOrNull(video.size, { positive: true }),
		status,
		thumbnailTime: pctToSeconds(video.thumbnailTimestampPct, duration),
		title: typeof video.meta?.name === 'string' ? video.meta.name : null,
		uploadedAt: video.uploaded ?? null,
		width: toNumberOrNull(video.input?.width, { positive: true }),
	}
}

const downloadState = (d: StreamDownloadStatus | undefined): DownloadState | undefined =>
	d
		? {
				percent: d.percentComplete ?? null,
				status: d.status === 'inprogress' ? 'processing' : d.status,
				url: d.url ?? null,
			}
		: undefined

export const downloadsToNeutral = (downloads: StreamDownloads): Downloads => {
	const out: Downloads = {}
	const mp4 = downloadState(downloads.default)
	const audio = downloadState(downloads.audio)
	if (mp4) {
		out.default = mp4
	}
	if (audio) {
		out.audio = audio
	}
	return out
}

const audioTrackStatus = (status: StreamAudioTrack['status']): AudioTrack['status'] =>
	status === 'ready' || status === 'error' ? status : 'processing'

export const audioTrackToNeutral = (track: StreamAudioTrack): AudioTrack => ({
	default: Boolean(track.default),
	id: track.uid,
	label: track.label,
	status: audioTrackStatus(track.status),
})

export const captionToNeutral = (caption: StreamCaption): CaptionTrack => ({
	generated: Boolean(caption.generated),
	label: caption.label ?? null,
	language: caption.language,
	status: caption.status === 'inprogress' ? 'processing' : (caption.status ?? 'ready'),
})

const WATERMARK_POSITIONS: Record<WatermarkPosition, StreamWatermarkPosition> = {
	'bottom-left': 'lowerLeft',
	'bottom-right': 'lowerRight',
	center: 'center',
	'top-left': 'upperLeft',
	'top-right': 'upperRight',
}

const fraction = (percent: number) => Math.round(Math.min(Math.max(percent, 0), 100) * 100) / 10_000

/**
 * @description A neutral watermark as a Cloudflare profile's settings (percentages become
 * fractions).
 */
export const watermarkSettings = (spec: WatermarkSpec): StreamWatermarkSettings => ({
	name: spec.name.slice(0, 255),
	opacity: fraction(spec.opacity),
	padding: fraction(spec.margin),
	// Stored specs may hold a position this version doesn't know.
	position: Object.hasOwn(WATERMARK_POSITIONS, spec.position)
		? WATERMARK_POSITIONS[spec.position]
		: 'upperRight',
	scale: fraction(spec.scale),
})
