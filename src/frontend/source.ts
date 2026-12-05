/**
 * @description Player-agnostic playback sources. Pure functions with no Payload, React or Next.js imports, so
 * they run anywhere: React Server Components, route handlers, the browser, or plain Node.
 */
import type { VideoPlayback } from '../types.js'
import { VIDEO_BLOCK_ASPECT_RATIOS } from './constants.js'
import type { VideoPlayerOptions } from './playerOptions.js'
import { IFRAME_PARAMS, isSet, on, text } from './playerOptions.js'

export type { VideoPlayerOptions } from './playerOptions.js'
export { IFRAME_PARAMS } from './playerOptions.js'

/**
 * @description Everything a video player needs, as plain strings. Pass `hls` (or `dash`) to any
 * compatible player.
 */
export interface VideoSource {
	/** @description The provider's asset id. */
	assetId: string
	/**
	 * @description Caption tracks published at the provider (also embedded in the HLS/DASH
	 * manifests).
	 */
	captions: { generated?: boolean; label: string; language: string }[]
	/**
	 * @description DASH manifest, for Shaka Player, dash.js… Only some providers (Cloudflare) have
	 * one.
	 */
	dash?: string
	/** @description Duration in seconds, when known. */
	duration?: number
	/** @description ISO timestamp when the signed token in these URLs expires (private videos only). */
	expiresAt?: string
	/** @description HLS manifest, for hls.js, Video.js, Vidstack, native Safari/iOS, ExoPlayer… */
	hls: string
	height?: number
	/** @description Payload document id, when known. */
	id?: number | string
	/** @description The provider's iframe player. */
	iframe: string
	/**
	 * @description Mux Data environment key (public), when configured: `monitorMuxData` reports plays
	 * with it.
	 */
	muxDataEnvKey?: string
	/**
	 * @description The poster to show before playback, as the editor chose it: a still frame, an animated clip
	 * (GIF/WebP) or their own image.
	 */
	poster: string
	/** @description Id of the provider that serves the video, e.g. `cloudflare`. */
	provider: string
	/** @description False while the provider is still processing the video. */
	ready: boolean
	/** @description True when the URLs carry a signed token (private video). */
	signed: boolean
	/**
	 * @description Seek-preview thumbnails as a WebVTT thumbnails track, when available: pass it to your player's
	 * thumbnails option (Vidstack `thumbnails`, Plyr `previewThumbnails.src`, Video.js plugins…), or
	 * read it with `parseStoryboardVtt` / `useStoryboard`.
	 */
	storyboard?: string
	/**
	 * @description A still frame of the video, e.g. for lists and social cards (the poster may be
	 * animated).
	 */
	thumbnail?: string
	title?: string
	/** @description The provider's hosted watch page, when it has one. */
	watch?: string
	width?: number
}

interface CaptionLike {
	generated?: boolean | null
	label?: null | string
	language?: null | string
}

interface VideoLike {
	captions?: null | CaptionLike[]
	duration?: null | number
	height?: null | number
	id?: number | string
	playback?: null | VideoPlayback
	title?: null | string
	width?: null | number
}

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null

const isPlayback = (value: unknown): value is VideoPlayback =>
	isObject(value) &&
	typeof value.assetId === 'string' &&
	'urls' in value &&
	'readyToStream' in value

/**
 * @description The id of a video relationship value: the id itself when the relationship isn't populated, or the
 * populated document's `id`.
 */
export const videoDocId = (video: unknown): null | number | string => {
	if (typeof video === 'string' || typeof video === 'number') {
		return video
	}
	if (isObject(video) && (typeof video.id === 'string' || typeof video.id === 'number')) {
		return video.id
	}
	return null
}

/**
 * @description Turns a populated video document (or its `playback` field, or the `GET /:id/playback` response)
 * into a {@link VideoSource}. Returns null when there are no playback URLs: the relationship isn't
 * populated (query with `depth >= 1`), the video hasn't been uploaded, or it's private and this
 * reader didn't receive a token (fetch it in the browser with `useVideoSource`).
 */
export const getVideoSource = (video: unknown): null | VideoSource => {
	if (!isObject(video)) {
		return null
	}
	const doc = (isPlayback(video) ? { playback: video } : video) as VideoLike
	const playback = doc.playback
	if (!isPlayback(playback) || !playback.urls) {
		return null
	}
	const { urls } = playback
	return {
		assetId: playback.assetId,
		captions: (doc.captions ?? [])
			.filter(
				(
					c: CaptionLike | null | undefined,
				): c is { generated?: boolean | null; label?: null | string; language: string } =>
					text(c?.language) !== undefined,
			)
			.map((c) => {
				const label = text(c.label) ?? c.language
				return typeof c.generated === 'boolean'
					? { generated: c.generated, label, language: c.language }
					: { label, language: c.language }
			}),
		...(text(urls.dash) === undefined ? {} : { dash: urls.dash }),
		...(typeof doc.duration === 'number' && doc.duration > 0 ? { duration: doc.duration } : {}),
		...(text(playback.expiresAt) === undefined ? {} : { expiresAt: playback.expiresAt }),
		hls: urls.hls,
		...(typeof doc.height === 'number' ? { height: doc.height } : {}),
		...(doc.id === undefined ? {} : { id: doc.id }),
		iframe: urls.iframe,
		...(text(playback.muxDataEnvKey) === undefined
			? {}
			: { muxDataEnvKey: playback.muxDataEnvKey }),
		poster: urls.poster ?? urls.thumbnail,
		provider: playback.provider,
		// The provider's JSON may leave these out (or null) on older documents.
		ready: on(playback.readyToStream),
		signed: on(playback.signed),
		...(text(urls.storyboard) === undefined ? {} : { storyboard: urls.storyboard }),
		thumbnail: urls.thumbnail,
		...(typeof doc.title === 'string' && doc.title !== '' ? { title: doc.title } : {}),
		...(text(urls.watch) === undefined ? {} : { watch: urls.watch }),
		...(typeof doc.width === 'number' ? { width: doc.width } : {}),
	}
}

/** @description True when the source's signed token expires within `marginSeconds` (default 60). */
export const isVideoSourceExpired = (
	source: VideoSource,
	marginSeconds = 60,
	now = Date.now(),
): boolean => {
	const expiresAt = text(source.expiresAt)
	return expiresAt !== undefined && Date.parse(expiresAt) - marginSeconds * 1000 <= now
}

/**
 * @description The provider's iframe player URL with the given options applied (autoplay, muted,
 * startTime…).
 */
export const videoIframeSrc = (source: VideoSource, options: VideoPlayerOptions = {}): string => {
	const params = IFRAME_PARAMS[source.provider]
	if (!params) {
		return source.iframe
	}
	const url = new URL(source.iframe)
	for (const [key, value] of Object.entries(params(options))) {
		if (value !== undefined) {
			url.searchParams.set(key, value)
		}
	}
	return url.toString()
}

/**
 * @description CSS `aspect-ratio` for a source: the option when set, else the video's dimensions,
 * else 16 / 9.
 */
export const videoAspectRatio = (
	source: null | VideoSource,
	options: VideoPlayerOptions = {},
): string => {
	const aspectRatio = text(options.aspectRatio)
	if (aspectRatio !== undefined && aspectRatio !== 'auto') {
		return aspectRatio
	}
	if (isSet(source?.width) && isSet(source.height)) {
		return `${source.width} / ${source.height}`
	}
	return '16 / 9'
}

/** @description Reads the player settings stored on a video block (see `videoBlock`). */
export const blockPlayerOptions = (block: unknown): VideoPlayerOptions => {
	if (!isObject(block)) {
		return {}
	}
	const bool = (key: string) => (typeof block[key] === 'boolean' ? block[key] : undefined)
	const options: VideoPlayerOptions = {}
	const assign = <K extends keyof VideoPlayerOptions>(
		key: K,
		value: undefined | VideoPlayerOptions[K],
	) => {
		if (value !== undefined) {
			options[key] = value
		}
	}
	assign('autoplay', bool('autoplay'))
	assign('muted', bool('muted'))
	assign('loop', bool('loop'))
	assign('controls', bool('controls'))
	assign(
		'startTime',
		typeof block.startTime === 'number' && block.startTime > 0 ? block.startTime : undefined,
	)
	const ratio = block.aspectRatio
	assign(
		'aspectRatio',
		typeof ratio === 'string' && ratio
			? ((VIDEO_BLOCK_ASPECT_RATIOS as Record<string, string>)[ratio] ?? ratio)
			: undefined,
	)
	assign(
		'defaultTextTrack',
		typeof block.defaultTextTrack === 'string' && block.defaultTextTrack
			? block.defaultTextTrack
			: undefined,
	)
	assign(
		'preload',
		block.preload === 'auto' || block.preload === 'metadata' || block.preload === 'none'
			? block.preload
			: undefined,
	)
	return options
}
