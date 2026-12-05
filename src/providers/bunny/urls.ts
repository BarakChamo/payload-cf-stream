/**
 * @description Bunny Stream delivery URLs: files on the library's CDN hostname and the embeddable
 * player.
 *
 * @see https://bunny.net/docs/stream/storage-structure
 * @see https://bunny.net/docs/stream/embedding
 */
import { embedViewToken, signCdnUrl } from './signing.js'

export const BUNNY_EMBED_BASE_URL = 'https://player.mediadelivery.net'

/** @description Bunny player (iframe) options. Bunny's player autoplays unless told otherwise. */
export interface BunnyIframeOptions {
	autoplay?: boolean
	/** @description Caption language shown by default, e.g. `en` (auto captions: `en-auto`). */
	captions?: string
	loop?: boolean
	muted?: boolean
	playsinline?: boolean
	preload?: boolean
	/** @description Adds `responsive=true` (seen in Bunny's examples; not in its parameter table). */
	responsive?: boolean
	/** @description Start position: seconds, or a Bunny time string such as `1m30s`. */
	startTime?: number | string
}

const assertGuid = (guid: string): string => {
	if (!guid || /[/?#\s]/u.test(guid)) {
		throw new Error(`Invalid Bunny Stream video id: "${guid}"`)
	}
	return encodeURIComponent(guid)
}

const base = (cdnBaseUrl: string) => cdnBaseUrl.replace(/\/+$/u, '')

/** @description `{cdn}/{guid}/{file}` */
export const cdnFileUrl = (cdnBaseUrl: string, guid: string, file: string): string =>
	`${base(cdnBaseUrl)}/${assertGuid(guid)}/${file}`

export const hlsUrl = (cdnBaseUrl: string, guid: string): string =>
	cdnFileUrl(cdnBaseUrl, guid, 'playlist.m3u8')

export const thumbnailUrl = (cdnBaseUrl: string, guid: string, file = 'thumbnail.jpg'): string =>
	cdnFileUrl(cdnBaseUrl, guid, file)

export const previewUrl = (
	cdnBaseUrl: string,
	guid: string,
	format: 'gif' | 'webp' = 'webp',
): string => cdnFileUrl(cdnBaseUrl, guid, `preview.${format}`)

export const mp4Url = (cdnBaseUrl: string, guid: string, file = 'play_720p.mp4'): string =>
	cdnFileUrl(cdnBaseUrl, guid, file)

export const captionsUrl = (cdnBaseUrl: string, guid: string, language: string): string =>
	cdnFileUrl(cdnBaseUrl, guid, `captions/${encodeURIComponent(language)}.vtt`)

/** @description Player query parameters. `autoplay` is always explicit. */
export const iframeParams = (options: BunnyIframeOptions = {}): Record<string, string> => {
	const params: Record<string, string> = { autoplay: options.autoplay === true ? 'true' : 'false' }
	const set = (key: string, value: boolean | number | string | undefined) => {
		if (value !== undefined && value !== '') {
			params[key] = String(value)
		}
	}
	set('muted', options.muted)
	set('loop', options.loop)
	set('preload', options.preload)
	set('playsinline', options.playsinline)
	set('captions', options.captions)
	set('responsive', options.responsive)
	set('t', typeof options.startTime === 'number' ? `${options.startTime}s` : options.startTime)
	return params
}

/**
 * @description The embeddable player, `https://player.mediadelivery.net/embed/{libraryId}/{guid}`,
 * optionally with a view token.
 */
export const embedUrl = (
	embedBaseUrl: string,
	libraryId: number | string,
	guid: string,
	options: BunnyIframeOptions = {},
	token?: { expires: number; token: string },
): string => {
	const url = new URL(
		`${base(embedBaseUrl)}/embed/${encodeURIComponent(String(libraryId))}/${assertGuid(guid)}`,
	)
	for (const [key, value] of Object.entries(iframeParams(options))) {
		url.searchParams.set(key, value)
	}
	if (token) {
		url.searchParams.set('token', token.token)
		url.searchParams.set('expires', String(token.expires))
	}
	return url.toString()
}

/** @description Signs the embed URL of a video with the library's embed token key. */
export const signedEmbedUrl = (
	args: {
		embedBaseUrl: string
		expires: number
		libraryId: number | string
		tokenKey: string
		videoId: string
	},
	options: BunnyIframeOptions = {},
): string =>
	embedUrl(args.embedBaseUrl, args.libraryId, args.videoId, options, {
		expires: args.expires,
		token: embedViewToken({
			expires: args.expires,
			tokenKey: args.tokenKey,
			videoId: args.videoId,
		}),
	})

export type BunnySignedFile = (file: string, options?: { directory?: boolean }) => string

/**
 * @description A signer for every file of one video: one CDN token scoped to the video's directory
 * (`token_path=/{guid}/`). HLS uses the path form so segment requests inherit the token.
 */
export const videoFileSigner = (
	cdnBaseUrl: string,
	guid: string,
	args: { countries?: string; expires: number; ignoreParams?: boolean; key: string },
): BunnySignedFile => {
	const tokenPath = new URL(`${base(cdnBaseUrl)}/${assertGuid(guid)}/`).pathname
	return (file, { directory = false } = {}) =>
		signCdnUrl(cdnFileUrl(cdnBaseUrl, guid, file), args.key, {
			countriesAllowed: args.countries,
			directory,
			expires: args.expires,
			ignoreParams: args.ignoreParams,
			tokenPath,
		})
}
