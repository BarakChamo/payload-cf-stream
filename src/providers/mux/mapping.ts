import type {
	AudioTrack,
	CaptionTrack,
	Downloads,
	DownloadState,
	DownloadType,
	NeutralAsset,
	WatermarkPosition,
	WatermarkSpec,
} from '../../core/provider.js'
import type { VideoStatus } from '../../core/status.js'
import type {
	MuxAsset,
	MuxAssetStatus,
	MuxInput,
	MuxMp4Support,
	MuxOverlaySettings,
	MuxPlaybackId,
	MuxStaticRendition,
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

export const muxAssetStatus = (status: null | string | undefined): VideoStatus =>
	(status && MUX_ASSET_STATUS_MAP[status as MuxAssetStatus]) || 'processing'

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
				code: upload.error?.type || 'upload_errored',
				message: upload.error?.message || 'The upload failed',
			}
		}
		case 'timed_out': {
			return {
				code: 'upload_timed_out',
				message: 'The upload URL expired before a file was received',
			}
		}
		default: {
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
	const n =
		typeof value === 'string' ? Number(value) : typeof value === 'number' ? value : Number.NaN
	return Number.isFinite(n) && n > 0 ? new Date(n * 1000).toISOString() : null
}

/** @description Maps a Mux asset to the neutral asset shape. */
export const muxAssetToNeutral = (asset: MuxAsset): NeutralAsset => {
	const status = muxAssetStatus(asset.status)
	const video = asset.tracks?.find((t) => t.type === 'video')
	const progressState = asset.progress?.state
	// Mux reports a percentage while transcoding non-standard input and while optimizing; 0 while ingesting.
	const progress =
		status === 'ready'
			? 100
			: (progressState === 'transcoding' || progressState === 'optimizing') &&
				  typeof asset.progress?.progress === 'number' &&
				  asset.progress.progress >= 0
				? asset.progress.progress
				: null
	const messages = asset.errors?.messages?.filter(Boolean) ?? []
	return {
		assetId: asset.id,
		createdAt: unixToIso(asset.created_at),
		creator: asset.meta?.creator_id ?? null,
		duration: positive(asset.duration),
		error:
			status === 'error'
				? {
						code: asset.errors?.type ?? 'errored',
						message: messages.length > 0 ? messages.join('; ') : 'Mux could not process the video',
					}
				: { code: null, message: null },
		height: positive(video?.max_height),
		playbackId: currentPlaybackId(asset),
		progress,
		providerData: asset as unknown as Record<string, unknown>,
		readyToStream: status === 'ready',
		signedPlayback: isSignedAsset(asset),
		status,
		thumbnailTime: typeof asset.thumbnail_time === 'number' ? asset.thumbnail_time : null,
		title: asset.meta?.title ?? null,
		uploadId: asset.upload_id ?? null,
		width: positive(video?.max_width),
	}
}

/**
 * @description Alternate audio tracks → neutral audio tracks. The primary track (the video's own
 * audio) is left out.
 */
export const muxTracksToAudio = (tracks: MuxTrack[] | undefined): AudioTrack[] =>
	(tracks ?? [])
		.filter(
			(t) => t.type === 'audio' && !t.primary && t.status !== 'deleted' && t.status !== 'skipped',
		)
		.map((t) => ({
			default: false,
			id: t.id,
			label: t.name ?? t.language_code ?? t.id,
			language: t.language_code ?? null,
			status: t.status === 'ready' ? 'ready' : t.status === 'errored' ? 'error' : 'processing',
		}))

/** @description Text tracks → neutral caption tracks. Deleted and skipped tracks are left out. */
export const muxTracksToCaptions = (tracks: MuxTrack[] | undefined): CaptionTrack[] =>
	(tracks ?? [])
		.filter(
			(t) =>
				t.type === 'text' &&
				t.text_type !== 'chapters' &&
				t.status !== 'deleted' &&
				t.status !== 'skipped' &&
				t.language_code,
		)
		.map((t) => ({
			generated:
				t.text_source === 'generated_vod' ||
				t.text_source === 'generated_live' ||
				t.text_source === 'generated_live_final',
			label: t.name ?? null,
			language: t.language_code!,
			status: t.status === 'ready' ? 'ready' : t.status === 'errored' ? 'error' : 'processing',
		}))

/** @description The static rendition resolution behind each neutral download type. */
export const MUX_DOWNLOAD_RESOLUTIONS = {
	audio: 'audio-only',
	default: 'highest',
} as const satisfies Record<DownloadType, string>

/** @description The file name Mux serves a static rendition under, e.g. `highest.mp4`. */
export const MUX_DOWNLOAD_FILES = {
	audio: 'audio.m4a',
	default: 'highest.mp4',
} as const satisfies Record<DownloadType, string>

/**
 * @description True when the asset makes its MP4s with Mux's deprecated `mp4_support` (e.g. adopted
 * from an older integration). Mux doesn't allow mixing it with the static renditions API this
 * plugin uses.
 */
export const usesLegacyMp4Support = (asset: Pick<MuxAsset, 'mp4_support'>): boolean =>
	Boolean(asset.mp4_support) && asset.mp4_support !== 'none'

/** @description The files `mp4_support` produces for each download type, best first. */
export const MUX_LEGACY_DOWNLOAD_FILES = {
	audio: ['audio.m4a'],
	default: ['capped-1080p.mp4', 'high.mp4', 'medium.mp4', 'low.mp4'],
} as const satisfies Record<DownloadType, readonly NonNullable<MuxStaticRendition['name']>[]>

/**
 * @description The download types an `mp4_support` setting asks for (Mux lists the files only once
 * they're ready).
 */
const LEGACY_DOWNLOAD_TYPES: Record<Exclude<MuxMp4Support, 'none'>, readonly DownloadType[]> = {
	'audio-only': ['audio'],
	'audio-only,capped-1080p': ['default', 'audio'],
	'capped-1080p': ['default'],
	standard: ['default'],
}

/**
 * @description Finds the static rendition (on `mp4_support` assets, the best legacy file) for a
 * download type.
 */
export const findStaticRendition = (
	asset: Pick<MuxAsset, 'mp4_support' | 'static_renditions'>,
	type: DownloadType,
): MuxStaticRendition | undefined => {
	const files = asset.static_renditions?.files ?? []
	if (usesLegacyMp4Support(asset)) {
		for (const name of MUX_LEGACY_DOWNLOAD_FILES[type]) {
			const file = files.find((f) => f.name === name)
			if (file) {
				return file
			}
		}
		return undefined
	}
	return files.find(
		(f) => f.resolution === MUX_DOWNLOAD_RESOLUTIONS[type] || f.name === MUX_DOWNLOAD_FILES[type],
	)
}

const renditionState = (file: MuxStaticRendition, url: null | string): DownloadState => ({
	percent: file.status === 'ready' ? 100 : null,
	status:
		file.status === 'ready'
			? 'ready'
			: file.status === 'errored' || file.status === 'skipped'
				? 'error'
				: 'processing',
	url: file.status === 'ready' ? url : null,
})

/**
 * @description `mp4_support` files share one aggregate `static_renditions.status` and have no
 * status of their own. Until they're ready the files aren't listed: the types the setting asks for
 * show as processing.
 */
const legacyDownloads = (asset: MuxAsset, urlFor: (file: string) => null | string): Downloads => {
	const out: Downloads = {}
	const status = asset.static_renditions?.status
	if (status === 'disabled') {
		return out
	}
	const requested = LEGACY_DOWNLOAD_TYPES[asset.mp4_support as Exclude<MuxMp4Support, 'none'>] ?? []
	for (const type of ['default', 'audio'] as const) {
		const file = findStaticRendition(asset, type)
		if (status === 'ready') {
			// The listed files are what exists (e.g. no audio.m4a for a video without sound).
			if (file?.name) {
				out[type] = { percent: 100, status: 'ready', url: urlFor(file.name) }
			}
		} else if (file || requested.includes(type)) {
			out[type] = {
				percent: null,
				status: status === 'errored' ? 'error' : 'processing',
				url: null,
			}
		}
	}
	return out
}

/**
 * @description Static renditions → neutral downloads. `urlFor` builds the file URL (null for signed
 * assets, whose URLs need a token: use the playback endpoint's `downloadMp4`). Assets on the
 * deprecated `mp4_support` are read from its aggregate status.
 */
export const muxDownloadsToNeutral = (
	asset: MuxAsset,
	urlFor: (file: string) => null | string = () => null,
): Downloads => {
	if (usesLegacyMp4Support(asset)) {
		return legacyDownloads(asset, urlFor)
	}
	const out: Downloads = {}
	for (const type of ['default', 'audio'] as const) {
		const file = findStaticRendition(asset, type)
		if (file) {
			out[type] = renditionState(file, urlFor(file.name ?? MUX_DOWNLOAD_FILES[type]))
		}
	}
	return out
}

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
	const align = OVERLAY_ALIGN[spec.position] ?? OVERLAY_ALIGN['top-right']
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
