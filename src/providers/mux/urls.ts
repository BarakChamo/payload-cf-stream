/**
 * @description Mux delivery URLs. Pure functions: tokens are passed in, never created here.
 *
 * @see https://www.mux.com/docs/guides/get-images-from-a-video
 * @see https://www.mux.com/docs/guides/player-mux-com
 */

import { isSetNumber, nonEmpty } from '../guards.js'

export interface MuxDeliveryBaseUrls {
	/** @description Default `https://image.mux.com`. */
	image: string
	/** @description Default `https://player.mux.com`. */
	player: string
	/** @description Default `https://stream.mux.com`. */
	stream: string
}

export const MUX_DELIVERY_BASE_URLS: MuxDeliveryBaseUrls = {
	image: 'https://image.mux.com',
	player: 'https://player.mux.com',
	stream: 'https://stream.mux.com',
}

/**
 * @description Thumbnail options. For public playback ids they go in the URL, for signed ones in
 * the `t` token.
 */
export interface MuxThumbnailOptions {
	fit_mode?: 'crop' | 'pad' | 'preserve' | 'smartcrop' | 'stretch'
	height?: number
	/** @description Seconds. Default: the asset's `thumbnail_time`, else the middle of the video. */
	time?: number
	width?: number
}

/** @description Animated preview options (max 10 seconds, max 640px). */
export interface MuxAnimatedOptions {
	end?: number
	fps?: number
	height?: number
	start?: number
	width?: number
}

/** @description Tokens for a signed playback id, one per audience. */
export interface MuxPlaybackTokens {
	gif: string
	storyboard: string
	thumbnail: string
	video: string
}

/** @description Appends the string and number fields of `params` (other values are skipped). */
const withQuery = (url: string, params: object): string => {
	const entries = Object.entries(params).filter(
		(e): e is [string, number | string] =>
			(typeof e[1] === 'string' && e[1] !== '') || typeof e[1] === 'number',
	)
	if (entries.length === 0) {
		return url
	}
	const query = new URLSearchParams(entries.map(([k, v]) => [k, String(v)]))
	return `${url}?${query.toString()}`
}

const enc = encodeURIComponent

export interface MuxPlaybackUrlOptions {
	animated?: MuxAnimatedOptions
	/** @description `animated.gif` (default) or the much smaller `animated.webp`. */
	animatedFormat?: 'gif' | 'webp'
	bases?: Partial<MuxDeliveryBaseUrls>
	/** @description Include `downloadMp4` (`highest.mp4`). */
	mp4?: boolean
	/**
	 * @description The MP4's file name. Default `highest.mp4`; assets on the deprecated `mp4_support`
	 * use e.g. `capped-1080p.mp4`.
	 */
	mp4File?: string
	/**
	 * @description A poster for Mux's player (`poster` parameter), e.g. an animated clip or your own
	 * image.
	 */
	poster?: string
	thumbnail?: MuxThumbnailOptions
	/**
	 * @description Signed playback: one token per audience. Image options then live in the tokens,
	 * not the URLs.
	 */
	tokens?: MuxPlaybackTokens
}

/** @description Image options, or only the token for signed playback (which carries them). */
const imageParams = (params: object | undefined, token: string | undefined): object => {
	const value = nonEmpty(token)
	return value === undefined ? (params ?? {}) : { token: value }
}

/** @description Builds HLS, poster, animated, iframe and (optionally) MP4 URLs for a playback id. */
export const buildMuxPlaybackUrls = (
	playbackId: string,
	options: MuxPlaybackUrlOptions = {},
): {
	animated: string
	downloadMp4?: string
	hls: string
	iframe: string
	storyboard: string
	thumbnail: string
	watch: string
} => {
	const bases = { ...MUX_DELIVERY_BASE_URLS, ...options.bases }
	const pid = enc(playbackId)
	const tokens = options.tokens
	const playerParams = tokens
		? {
				'playback-token': tokens.video,
				'storyboard-token': tokens.storyboard,
				'thumbnail-token': tokens.thumbnail,
			}
		: {}
	const poster = nonEmpty(options.poster)
	const player = { ...playerParams, ...(poster === undefined ? {} : { poster }) }
	return {
		animated: withQuery(
			`${bases.image}/${pid}/animated.${options.animatedFormat ?? 'gif'}`,
			imageParams(options.animated, tokens?.gif),
		),
		...(options.mp4 === true
			? {
					downloadMp4: withQuery(`${bases.stream}/${pid}/${options.mp4File ?? 'highest.mp4'}`, {
						token: tokens?.video,
					}),
				}
			: {}),
		hls: withQuery(`${bases.stream}/${pid}.m3u8`, { token: tokens?.video }),
		iframe: withQuery(`${bases.player}/${pid}`, player),
		storyboard: withQuery(`${bases.image}/${pid}/storyboard.vtt`, { token: tokens?.storyboard }),
		thumbnail: withQuery(
			`${bases.image}/${pid}/thumbnail.jpg`,
			imageParams(options.thumbnail, tokens?.thumbnail),
		),
		watch: withQuery(`${bases.player}/watch/${pid}`, player),
	}
}

/**
 * @description URL of a static rendition file (`highest.mp4`, `audio.m4a`) for a public playback
 * id.
 */
export const muxStaticRenditionUrl = (
	playbackId: string,
	file: string,
	streamBase = MUX_DELIVERY_BASE_URLS.stream,
	token?: string,
): string => withQuery(`${streamBase}/${enc(playbackId)}/${file}`, { token })

/**
 * @description The frame at `seconds` from a thumbnail URL. Public playback ids take the time as a parameter;
 * signed ones carry their image options in the token, so their URL is returned unchanged.
 */
export const muxFrameUrl = (
	thumbnailUrl: string,
	seconds: number,
	size: { height?: number; width?: number } = {},
): string => {
	const url = new URL(thumbnailUrl)
	if (url.searchParams.has('token')) {
		return thumbnailUrl
	}
	const time = Math.max(0, Math.round(seconds * 100) / 100)
	url.searchParams.set('time', String(time))
	if (isSetNumber(size.height)) {
		url.searchParams.set('height', String(size.height))
	}
	if (isSetNumber(size.width)) {
		url.searchParams.set('width', String(size.width))
	}
	return url.toString()
}
