/** @description Player options and how each provider's iframe player takes them. */

/** @description Player settings, e.g. from a video block. Every player maps these to its own props. */
export interface VideoPlayerOptions {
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

/** @description A non-empty string, else `undefined`. */
export const text = (value: null | string | undefined): string | undefined =>
	typeof value === 'string' && value !== '' ? value : undefined

/** @description A number other than zero (or NaN): an option or dimension that is set. */
export const isSet = (value: null | number | undefined): value is number =>
	typeof value === 'number' && value !== 0 && !Number.isNaN(value)

/** @description An on/off option (or flag) that is on. */
export const on = (value: boolean | null | undefined): boolean => value === true

/** @description `'true'` for an option that is on, else left out. */
const onParam = (value: boolean | undefined): 'true' | undefined => (on(value) ? 'true' : undefined)

/** @description Muted when asked, and always for autoplay (browsers block unmuted autoplay). */
const mutedParam = (options: VideoPlayerOptions): 'true' | undefined =>
	on(options.muted) || on(options.autoplay) ? 'true' : undefined

/** @description Bunny's `preload` takes a boolean: anything but `none` preloads. */
const bunnyPreload = (preload: VideoPlayerOptions['preload']): 'false' | 'true' | undefined => {
	if (preload === undefined) {
		return undefined
	}
	return preload === 'none' ? 'false' : 'true'
}

type IframeParams = (options: VideoPlayerOptions) => Record<string, string | undefined>

/**
 * @description How each provider's iframe player takes the player options, keyed by
 * `source.provider`. Pure data, so a new provider is one more row. Unknown providers get the iframe
 * URL unchanged.
 */
export const IFRAME_PARAMS: Record<string, IframeParams> = {
	cloudflare: (options) => ({
		autoplay: onParam(options.autoplay),
		// Browsers block unmuted autoplay, so autoplay always plays muted.
		muted: mutedParam(options),
		loop: onParam(options.loop),
		controls: options.controls === false ? 'false' : undefined,
		startTime: isSet(options.startTime) ? `${options.startTime}s` : undefined,
		preload: options.preload,
		defaultTextTrack: options.defaultTextTrack,
		poster: options.poster,
	}),
	// Bunny's player autoplays by default, so autoplay is always explicit. It has no `controls` or
	// `poster` parameter.
	bunny: (options) => ({
		autoplay: on(options.autoplay) ? 'true' : 'false',
		muted: mutedParam(options),
		loop: onParam(options.loop),
		t: isSet(options.startTime) ? `${options.startTime}s` : undefined,
		preload: bunnyPreload(options.preload),
		captions: options.defaultTextTrack,
	}),
	// https://player.mux.com/reference.md – booleans are on when present; no default-caption parameter.
	mux: (options) => ({
		autoplay: onParam(options.autoplay),
		muted: mutedParam(options),
		loop: onParam(options.loop),
		controls: options.controls === false ? 'false' : undefined,
		'start-time': isSet(options.startTime) ? String(options.startTime) : undefined,
		preload: options.preload,
		poster: options.poster,
	}),
}
