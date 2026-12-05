/**
 * @description Player-agnostic playback sources. Pure functions with no Payload, React or Next.js imports, so
 * they run anywhere: React Server Components, route handlers, the browser, or plain Node.
 */
import type { VideoPlayback } from '../types.js'
import { VIDEO_BLOCK_ASPECT_RATIOS } from './constants.js'

/**
 * @description Everything a video player needs, as plain strings. Pass `hls` (or `dash`) to any
 * compatible player.
 */
export type VideoSource = {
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

/** @description Player settings, e.g. from a video block. Every player maps these to its own props. */
export type VideoPlayerOptions = {
	/** @description CSS aspect ratio such as `16 / 9`; `auto` uses the video's own dimensions. */
	aspectRatio?: string
	autoplay?: boolean
	controls?: boolean
	/** @description BCP 47 language tag of the caption track to show by default. */
	defaultTextTrack?: string
	loop?: boolean
	/** @description Start muted. Autoplay always plays muted, because browsers block unmuted autoplay. */
	muted?: boolean
	/** @description Override the poster image URL. */
	poster?: string
	preload?: 'auto' | 'metadata' | 'none'
	/** @description Start position in seconds. */
	startTime?: number
}

type VideoLike = {
	captions?:
		| null
		| { generated?: boolean | null; label?: null | string; language?: null | string }[]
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
			.filter((c): c is { generated?: boolean | null; label?: null | string; language: string } =>
				Boolean(c?.language),
			)
			.map((c) => ({
				...(typeof c.generated === 'boolean' ? { generated: c.generated } : {}),
				label: c.label || c.language,
				language: c.language,
			})),
		...(urls.dash ? { dash: urls.dash } : {}),
		...(typeof doc.duration === 'number' && doc.duration > 0 ? { duration: doc.duration } : {}),
		...(playback.expiresAt ? { expiresAt: playback.expiresAt } : {}),
		hls: urls.hls,
		...(typeof doc.height === 'number' ? { height: doc.height } : {}),
		...(doc.id !== undefined ? { id: doc.id } : {}),
		iframe: urls.iframe,
		...(playback.muxDataEnvKey ? { muxDataEnvKey: playback.muxDataEnvKey } : {}),
		poster: urls.poster ?? urls.thumbnail,
		provider: playback.provider,
		ready: Boolean(playback.readyToStream),
		signed: Boolean(playback.signed),
		...(urls.storyboard ? { storyboard: urls.storyboard } : {}),
		thumbnail: urls.thumbnail,
		...(doc.title ? { title: doc.title } : {}),
		...(urls.watch ? { watch: urls.watch } : {}),
		...(typeof doc.width === 'number' ? { width: doc.width } : {}),
	}
}

/** @description True when the source's signed token expires within `marginSeconds` (default 60). */
export const isVideoSourceExpired = (
	source: VideoSource,
	marginSeconds = 60,
	now = Date.now(),
): boolean =>
	Boolean(source.expiresAt) && Date.parse(source.expiresAt!) - marginSeconds * 1000 <= now

type IframeParams = (options: VideoPlayerOptions) => Record<string, string | undefined>

/**
 * @description How each provider's iframe player takes the player options, keyed by
 * `source.provider`. Pure data, so a new provider is one more row. Unknown providers get the iframe
 * URL unchanged.
 */
export const IFRAME_PARAMS: Record<string, IframeParams> = {
	cloudflare: (options) => ({
		autoplay: options.autoplay ? 'true' : undefined,
		// Browsers block unmuted autoplay, so autoplay always plays muted.
		muted: options.muted || options.autoplay ? 'true' : undefined,
		loop: options.loop ? 'true' : undefined,
		controls: options.controls === false ? 'false' : undefined,
		startTime: options.startTime ? `${options.startTime}s` : undefined,
		preload: options.preload,
		defaultTextTrack: options.defaultTextTrack,
		poster: options.poster,
	}),
	// Bunny's player autoplays by default, so autoplay is always explicit. It has no `controls` or
	// `poster` parameter.
	bunny: (options) => ({
		autoplay: options.autoplay ? 'true' : 'false',
		muted: options.muted || options.autoplay ? 'true' : undefined,
		loop: options.loop ? 'true' : undefined,
		t: options.startTime ? `${options.startTime}s` : undefined,
		preload:
			options.preload === undefined ? undefined : options.preload === 'none' ? 'false' : 'true',
		captions: options.defaultTextTrack,
	}),
	// https://player.mux.com/reference.md – booleans are on when present; no default-caption parameter.
	mux: (options) => ({
		autoplay: options.autoplay ? 'true' : undefined,
		muted: options.muted || options.autoplay ? 'true' : undefined,
		loop: options.loop ? 'true' : undefined,
		controls: options.controls === false ? 'false' : undefined,
		'start-time': options.startTime ? String(options.startTime) : undefined,
		preload: options.preload,
		poster: options.poster,
	}),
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
	if (options.aspectRatio && options.aspectRatio !== 'auto') {
		return options.aspectRatio
	}
	if (source?.width && source.height) {
		return `${source.width} / ${source.height}`
	}
	return '16 / 9'
}

/** @description Reads the player settings stored on a video block (see `videoBlock`). */
export const blockPlayerOptions = (block: unknown): VideoPlayerOptions => {
	if (!isObject(block)) {
		return {}
	}
	const bool = (key: string) =>
		typeof block[key] === 'boolean' ? (block[key] as boolean) : undefined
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
