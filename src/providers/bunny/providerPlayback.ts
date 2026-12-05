/** @description Playback URLs, poster choices and storyboards of {@link BunnyStreamProvider}. */
import type {
	PlaybackOptions,
	PlaybackResult,
	PlaybackUrls,
	StoredAsset,
} from '../../core/provider.js'
import { buildStoryboardVtt } from '../../core/storyboard.js'
import { isRecord, isSetNumber, nonEmpty } from '../guards.js'
import { mp4FallbackFile } from './mapping.js'
import type { ResolvedBunnyStreamOptions } from './options.js'
import {
	BUNNY_POSTER_CHOICES,
	cdnFileSigner,
	posterChoiceFile,
	storedVideo,
} from './providerShared.js'
import { cdnToken } from './signing.js'
import { cdnFileUrl, embedUrl, hlsUrl, signedEmbedUrl, videoFileSigner } from './urls.js'

/** @description The URLs of Bunny's generated thumbnails, signed like the other CDN files. */
export const posterChoices = (
	options: ResolvedBunnyStreamOptions,
	asset: StoredAsset,
): string[] => {
	const sign = cdnFileSigner(options, asset.assetId, Math.floor(Date.now() / 1000) + 3600)
	return Array.from({ length: BUNNY_POSTER_CHOICES }, (_, i) => sign(posterChoiceFile(i + 1)))
}

/** @description The first set number of a list (JavaScript `||` semantics: 0 and NaN are unset). */
const firstSet = (...values: (null | number | undefined)[]): number | undefined =>
	values.find((value) => isSetNumber(value)) ?? undefined

/**
 * @description Tiles of the seek sprites, signed like the thumbnail. Layout:
 * docs/providers/bunny.md.
 */
export const storyboardVtt = (asset: StoredAsset, thumbnailUrl: string): null | string => {
	const v = storedVideo(asset.providerData) ?? {}
	const duration = firstSet(asset.duration, v.length)
	const w = firstSet(asset.width, v.width)
	const h = firstSet(asset.height, v.height)
	if (duration === undefined) {
		return null
	}
	const tile = w !== undefined && h !== undefined ? Math.floor((300 * h) / w) : 168
	const step = duration < 10 ? 1 : 2
	const url = new URL(thumbnailUrl)
	const dir = url.pathname.replace(/[^/]*$/u, 'seek/_')
	const frameAt = (seconds: number): string => {
		const frame = Math.floor(seconds / step)
		url.pathname = `${dir}${Math.floor(frame / 36)}.jpg`
		return `${url.href}#xywh=${(frame % 6) * 300},${Math.floor((frame % 36) / 6) * tile},300,${tile}`
	}
	return buildStoryboardVtt(duration, frameAt, step)
}

/** @description The CDN URLs of a video (the player URL aside). */
interface CdnFileUrls {
	animated: string
	downloadMp4?: string
	hls: string
	thumbnail: string
}

const posterUrlOf = (poster: StoredAsset['poster'], urls: CdnFileUrls): string => {
	if (poster?.mode === 'image') {
		return poster.imageUrl
	}
	return poster?.mode === 'animated' ? urls.animated : urls.thumbnail
}

/** @description Per-request player options (`providerOptions.iframe`), when given as an object. */
const requestedIframe = (options: PlaybackOptions): object => {
	const iframe = options.providerOptions?.iframe
	return isRecord(iframe) ? iframe : {}
}

interface CdnUrls {
	token: string | undefined
	urls: CdnFileUrls
}

/** @description CDN file URLs with a directory token (also covering HLS renditions and segments). */
const signedCdnUrls = (
	options: ResolvedBunnyStreamOptions,
	guid: string,
	key: string,
	files: { expires: number; mp4File: string | undefined; thumbnailFile: string },
): CdnUrls => {
	const { cdnBaseUrl, playback } = options
	const { expires, mp4File, thumbnailFile } = files
	const sign = videoFileSigner(cdnBaseUrl, guid, {
		countries: playback.tokenCountries,
		expires,
		ignoreParams: playback.ignoreTokenParams,
		key,
	})
	const urls = {
		animated: sign('preview.webp'),
		hls: sign('playlist.m3u8', { directory: true }),
		thumbnail: sign(thumbnailFile),
		...(mp4File === undefined ? {} : { downloadMp4: sign(mp4File) }),
	}
	const { token } = cdnToken(key, '', {
		countriesAllowed: playback.tokenCountries,
		expires,
		ignoreParams: playback.ignoreTokenParams,
		tokenPath: new URL(cdnFileUrl(cdnBaseUrl, guid, '')).pathname,
	})
	return { token, urls }
}

const plainCdnUrls = (
	cdnBaseUrl: string,
	guid: string,
	{ mp4File, thumbnailFile }: { mp4File: string | undefined; thumbnailFile: string },
): CdnFileUrls => ({
	animated: cdnFileUrl(cdnBaseUrl, guid, 'preview.webp'),
	hls: hlsUrl(cdnBaseUrl, guid),
	thumbnail: cdnFileUrl(cdnBaseUrl, guid, thumbnailFile),
	...(mp4File === undefined ? {} : { downloadMp4: cdnFileUrl(cdnBaseUrl, guid, mp4File) }),
})

/**
 * @description Playback URLs. Token authentication is library-wide, so whether URLs are signed follows the
 * configured keys (not the document): the embed URL gets a view token (`embedTokenKey`), the CDN
 * files a directory token (`cdnTokenKey`) that also covers HLS renditions and segments.
 */
export const playback = (
	options: ResolvedBunnyStreamOptions,
	asset: StoredAsset,
	request: PlaybackOptions,
): PlaybackResult => {
	const { cdnBaseUrl, embedBaseUrl, libraryId } = options
	const guid = asset.assetId
	const signed = options.signedPlayback
	// Keys sign only when the library's videos are signed (`signedPlayback`).
	const cdnTokenKey = signed ? nonEmpty(options.cdnTokenKey) : undefined
	const embedTokenKey = signed ? nonEmpty(options.embedTokenKey) : undefined
	if (signed && !request.sign) {
		return { signed: false, urls: null }
	}
	const video = storedVideo(asset.providerData)
	const thumbnailFile = nonEmpty(video?.thumbnailFileName) ?? 'thumbnail.jpg'
	const mp4File = video?.hasMP4Fallback === true ? mp4FallbackFile(video) : undefined
	const expires = Math.floor(Date.now() / 1000) + request.expiresIn
	const iframeOptions = { ...options.playback.iframe, ...requestedIframe(request) }
	const iframe =
		embedTokenKey === undefined
			? embedUrl(embedBaseUrl, libraryId, guid, iframeOptions)
			: signedEmbedUrl(
					{ embedBaseUrl, expires, libraryId, tokenKey: embedTokenKey, videoId: guid },
					iframeOptions,
				)
	const files = { expires, mp4File, thumbnailFile }
	const cdn: CdnUrls =
		cdnTokenKey === undefined
			? {
					token:
						embedTokenKey === undefined
							? undefined
							: (new URL(iframe).searchParams.get('token') ?? undefined),
					urls: plainCdnUrls(cdnBaseUrl, guid, files),
				}
			: signedCdnUrls(options, guid, cdnTokenKey, files)
	// The chosen thumbnail is Bunny's current thumbnail; animated posters are Bunny's own preview.
	const urls: PlaybackUrls = { ...cdn.urls, iframe, poster: posterUrlOf(asset.poster, cdn.urls) }
	return signed
		? { expiresAt: new Date(expires * 1000).toISOString(), signed: true, token: cdn.token, urls }
		: { signed: false, urls }
}
