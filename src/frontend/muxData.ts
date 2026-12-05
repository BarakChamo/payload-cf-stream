/**
 * @description Mux Data for players you bring yourself. The plugin doesn't depend on `mux-embed`: install it in
 * your app and pass it in, so apps that don't use it never bundle it.
 *
 * Import mux from 'mux-embed'
 * const stop = monitorMuxData(mux, videoElement, source, { hls, Hls, playerName: 'Site player' })
 * // later: stop()
 *
 * Pure functions with no React import, so they work with any player and framework.
 */
import { isTruthy } from '../utils/guards.js'
import { isSet, text } from './playerOptions.js'
import type { VideoSource } from './source.js'

/** @description The part of `mux-embed`'s default export these helpers use. */
export interface MuxEmbed {
	destroyMonitor?: (element: HTMLMediaElement | string) => void
	monitor: (element: HTMLMediaElement | string, options: Record<string, unknown>) => void
	utils?: { now?: () => number }
}

export interface MuxDataOptions {
	/**
	 * @description Extra Mux Data metadata (`video_series`, `custom_1`…), merged over the generated
	 * fields.
	 */
	data?: Record<string, unknown>
	/** @description Log `mux-embed`'s events to the console. Default false. */
	debug?: boolean
	/**
	 * @description Mux Data environment key. Default: `source.muxDataEnvKey` (the Mux provider's `data.envKey`).
	 * Needed to report plays of Cloudflare or Bunny videos to your Mux Data environment.
	 */
	envKey?: string
	/**
	 * @description The hls.js instance playing the video, so Mux Data sees renditions, bandwidth and
	 * errors.
	 */
	hls?: unknown
	/** @description The hls.js class (`import Hls from 'hls.js'`), required with `hls`. */
	Hls?: unknown
	/** @description When the player was created (ms since epoch), for startup time. Default: now. */
	playerInitTime?: number
	/** @description `player_name` in Mux Data. Default `payload-video-streaming`. */
	playerName?: string
	/** @description An anonymous id for the viewer (never an email or name). */
	viewerUserId?: string
}

/**
 * @description The Mux Data metadata for a video: `env_key` (when known), `player_name`, `player_init_time`,
 * `video_id` (the Payload document id, else the provider's asset id), `video_title`,
 * `video_duration` (ms) and `video_stream_type`.
 */
export const muxDataMetadata = (
	source: VideoSource,
	options: MuxDataOptions = {},
	now = Date.now(),
): Record<string, unknown> => {
	const envKey = options.envKey ?? source.muxDataEnvKey
	return {
		...(text(envKey) === undefined ? {} : { env_key: envKey }),
		player_init_time: options.playerInitTime ?? now,
		player_name: options.playerName ?? 'payload-video-streaming',
		video_id: String(source.id ?? source.assetId),
		...(text(source.title) === undefined ? {} : { video_title: source.title }),
		...(isSet(source.duration) ? { video_duration: Math.round(source.duration * 1000) } : {}),
		video_stream_type: 'on-demand',
		...(text(options.viewerUserId) === undefined ? {} : { viewer_user_id: options.viewerUserId }),
		...options.data,
	}
}

/**
 * @description Starts Mux Data monitoring on a `<video>` element (played natively or with hls.js) and returns a
 * function that stops it. Plays of other providers' videos need an environment key (`envKey`).
 */
export const monitorMuxData = (
	mux: MuxEmbed,
	video: HTMLMediaElement,
	source: VideoSource,
	options: MuxDataOptions = {},
): (() => void) => {
	const data = muxDataMetadata(source, options, mux.utils?.now?.() ?? Date.now())
	mux.monitor(video, {
		data,
		debug: Boolean(options.debug),
		...(isTruthy(options.hls)
			? { hlsjs: options.hls, ...(isTruthy(options.Hls) ? { Hls: options.Hls } : {}) }
			: {}),
	})
	return () => {
		if (mux.destroyMonitor) {
			mux.destroyMonitor(video)
		} else {
			// Without destroyMonitor (older mux-embed), the element carries its monitor.
			const monitor: unknown = 'mux' in video ? video.mux : undefined
			const destroy: unknown =
				typeof monitor === 'object' && monitor !== null && 'destroy' in monitor
					? monitor.destroy
					: undefined
			if (typeof destroy === 'function') {
				destroy.call(monitor)
			}
		}
	}
}
