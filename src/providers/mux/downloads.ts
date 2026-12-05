/** @description Mux static renditions (MP4 / M4A downloads) in the neutral shape. */
import type { Downloads, DownloadState, DownloadType } from '../../core/provider.js'
import type { MuxAsset, MuxMp4Support, MuxStaticRendition } from './types.js'

/** @description The static rendition resolution behind each neutral download type. */
export const MUX_DOWNLOAD_RESOLUTIONS = {
	audio: 'audio-only',
	default: 'highest',
} as const satisfies Record<DownloadType, string>

/** @description The file name Mux serves a static rendition under, e.g. `highest.mp4`. */
const MUX_DOWNLOAD_FILES = {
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
const MUX_LEGACY_DOWNLOAD_FILES = {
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

const isLegacySupport = (support: string): support is Exclude<MuxMp4Support, 'none'> =>
	Object.hasOwn(LEGACY_DOWNLOAD_TYPES, support)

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

const renditionStatus = (status: MuxStaticRendition['status']): DownloadState['status'] => {
	if (status === 'ready') {
		return 'ready'
	}
	return status === 'errored' || status === 'skipped' ? 'error' : 'processing'
}

const renditionState = (file: MuxStaticRendition, url: null | string): DownloadState => ({
	percent: file.status === 'ready' ? 100 : null,
	status: renditionStatus(file.status),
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
	const support = asset.mp4_support
	const requested =
		support !== undefined && isLegacySupport(support) ? LEGACY_DOWNLOAD_TYPES[support] : []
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
