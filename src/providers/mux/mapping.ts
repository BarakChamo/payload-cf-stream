import type {
	AudioTrack,
	CaptionTrack,
	NeutralAsset,
	WatermarkPosition,
	WatermarkSpec,
} from '../../core/provider.js'
import type { VideoStatus } from '../../core/status.js'
import { nonEmpty, toProviderData } from '../guards.js'
import type {
	MuxAsset,
	MuxAssetStatus,
	MuxInput,
	MuxOverlaySettings,
	MuxPlaybackId,
	MuxTrack,
	MuxUpload,
	MuxUploadStatus,
} from './types.js'

/** @description Mux asset states → neutral statuses. Mux has no separate "queued" state. */
export const MUX_ASSET_STATUS_MAP: Record<MuxAssetStatus, VideoStatus> = {
	errored: 'error',
	preparing: 'processing',
	ready: 'ready',
}

/**
 * @description Mux direct-upload states → neutral statuses (`asset_created` hands over to the
 * asset's own status).
 */
export const MUX_UPLOAD_STATUS_MAP: Record<MuxUploadStatus, VideoStatus> = {
	asset_created: 'processing',
	cancelled: 'error',
	errored: 'error',
	timed_out: 'error',
	waiting: 'waiting',
}

const isAssetStatus = (status: string): status is MuxAssetStatus =>
	Object.hasOwn(MUX_ASSET_STATUS_MAP, status)

export const muxAssetStatus = (status: null | string | undefined): VideoStatus =>
	status !== null && status !== undefined && isAssetStatus(status)
		? MUX_ASSET_STATUS_MAP[status]
		: 'processing'

/**
 * @description The error to record for an upload that will never become an asset, or null while it
 * still can.
 */
export const muxUploadError = (
	upload: Pick<MuxUpload, 'error' | 'status'>,
): null | { code: string; message: string } => {
	switch (upload.status) {
		case 'cancelled': {
			return { code: 'upload_cancelled', message: 'The upload was cancelled' }
		}
		case 'errored': {
			return {
				code: nonEmpty(upload.error?.type) ?? 'upload_errored',
				message: nonEmpty(upload.error?.message) ?? 'The upload failed',
			}
		}
		case 'timed_out': {
			return {
				code: 'upload_timed_out',
				message: 'The upload URL expired before a file was received',
			}
		}
		case 'asset_created':
		case 'waiting': {
			return null
		}
		default: {
			// A status this version doesn't know (provider JSON).
			return null
		}
	}
}

const positive = (value: unknown): null | number =>
	typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null

const byPolicy = (ids: MuxPlaybackId[] | undefined, policy: 'public' | 'signed') =>
	(ids ?? []).filter((p) => p.policy === policy)

/**
 * @description True when the asset can only be played with a token: it has a signed playback id and
 * no public one.
 */
export const isSignedAsset = (asset: Pick<MuxAsset, 'playback_ids'>): boolean =>
	byPolicy(asset.playback_ids, 'public').length === 0 &&
	byPolicy(asset.playback_ids, 'signed').length > 0

/** @description The playback id matching the asset's current policy. */
export const currentPlaybackId = (asset: Pick<MuxAsset, 'playback_ids'>): null | string =>
	byPolicy(asset.playback_ids, isSignedAsset(asset) ? 'signed' : 'public')[0]?.id ?? null

/** @description `created_at` is unix seconds as a string. */
const unixToIso = (value: unknown): null | string => {
	let n = Number.NaN
	if (typeof value === 'string') {
		n = Number(value)
	} else if (typeof value === 'number') {
		n = value
	}
	return Number.isFinite(n) && n > 0 ? new Date(n * 1000).toISOString() : null
}

/**
 * @description Mux reports a percentage while transcoding non-standard input and while optimizing;
 * 0 while ingesting.
 */
const muxProgress = (status: VideoStatus, progress: MuxAsset['progress']): null | number => {
	if (status === 'ready') {
		return 100
	}
	const state = progress?.state
	const value = progress?.progress
	return (state === 'transcoding' || state === 'optimizing') &&
		typeof value === 'number' &&
		value >= 0
		? value
		: null
}

const muxAssetError = (status: VideoStatus, asset: MuxAsset): NeutralAsset['error'] => {
	if (status !== 'error') {
		return { code: null, message: null }
	}
	const messages = asset.errors?.messages?.filter(Boolean) ?? []
	return {
		code: asset.errors?.type ?? 'errored',
		message: messages.length > 0 ? messages.join('; ') : 'Mux could not process the video',
	}
}

/** @description Maps a Mux asset to the neutral asset shape. */
export const muxAssetToNeutral = (asset: MuxAsset): NeutralAsset => {
	const status = muxAssetStatus(asset.status)
	const video = asset.tracks?.find((t) => t.type === 'video')
	const progress = muxProgress(status, asset.progress)
	return {
		assetId: asset.id,
		createdAt: unixToIso(asset.created_at),
		creator: asset.meta?.creator_id ?? null,
		duration: positive(asset.duration),
		error: muxAssetError(status, asset),
		height: positive(video?.max_height),
		playbackId: currentPlaybackId(asset),
		progress,
		providerData: toProviderData(asset),
		readyToStream: status === 'ready',
		signedPlayback: isSignedAsset(asset),
		status,
		thumbnailTime: typeof asset.thumbnail_time === 'number' ? asset.thumbnail_time : null,
		title: asset.meta?.title ?? null,
		uploadId: asset.upload_id ?? null,
		width: positive(video?.max_width),
	}
}

export const muxTrackStatus = (status: MuxTrack['status']): 'error' | 'processing' | 'ready' => {
	if (status === 'ready') {
		return 'ready'
	}
	return status === 'errored' ? 'error' : 'processing'
}

/**
 * @description Alternate audio tracks → neutral audio tracks. The primary track (the video's own
 * audio) is left out.
 */
export const muxTracksToAudio = (tracks: MuxTrack[] | undefined): AudioTrack[] =>
	(tracks ?? [])
		.filter(
			(t) =>
				t.type === 'audio' &&
				t.primary !== true &&
				t.status !== 'deleted' &&
				t.status !== 'skipped',
		)
		.map((t) => ({
			default: false,
			id: t.id,
			label: t.name ?? t.language_code ?? t.id,
			language: t.language_code ?? null,
			status: muxTrackStatus(t.status),
		}))

/** @description Text tracks → neutral caption tracks. Deleted and skipped tracks are left out. */
export const muxTracksToCaptions = (tracks: MuxTrack[] | undefined): CaptionTrack[] =>
	(tracks ?? [])
		.filter(
			(t): t is MuxTrack & { language_code: string } =>
				t.type === 'text' &&
				t.text_type !== 'chapters' &&
				t.status !== 'deleted' &&
				t.status !== 'skipped' &&
				nonEmpty(t.language_code) !== undefined,
		)
		.map((t) => ({
			generated:
				t.text_source === 'generated_vod' ||
				t.text_source === 'generated_live' ||
				t.text_source === 'generated_live_final',
			label: t.name ?? null,
			language: t.language_code,
			status: muxTrackStatus(t.status),
		}))

export {
	findStaticRendition,
	MUX_DOWNLOAD_RESOLUTIONS,
	muxDownloadsToNeutral,
	usesLegacyMp4Support,
} from './downloads.js'

const OVERLAY_ALIGN: Record<
	WatermarkPosition,
	Pick<MuxOverlaySettings, 'horizontal_align' | 'vertical_align'>
> = {
	'bottom-left': { horizontal_align: 'left', vertical_align: 'bottom' },
	'bottom-right': { horizontal_align: 'right', vertical_align: 'bottom' },
	center: { horizontal_align: 'center', vertical_align: 'middle' },
	'top-left': { horizontal_align: 'left', vertical_align: 'top' },
	'top-right': { horizontal_align: 'right', vertical_align: 'top' },
}

const percent = (value: number) => `${Math.round(Math.min(Math.max(value, 0), 100) * 100) / 100}%`

/**
 * @description A neutral watermark as a Mux overlay input (`inputs[]` entry with
 * `overlay_settings`).
 */
export const muxOverlayInput = (spec: WatermarkSpec): MuxInput => {
	// Stored specs may hold a position this version doesn't know.
	const align = Object.hasOwn(OVERLAY_ALIGN, spec.position)
		? OVERLAY_ALIGN[spec.position]
		: OVERLAY_ALIGN['top-right']
	const margin = percent(spec.position === 'center' ? 0 : spec.margin)
	return {
		overlay_settings: {
			...align,
			horizontal_margin: margin,
			opacity: percent(spec.opacity),
			vertical_margin: margin,
			width: percent(spec.scale),
		},
		url: spec.imageUrl,
	}
}
