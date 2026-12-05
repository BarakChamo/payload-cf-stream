/**
 * @description Builds plugin options from environment variables. This is the one module that knows
 * every provider: it creates each provider whose variables are present.
 */
import type { StatsRangeName } from './core/stats.js'
import { bunnyOptionsFromEnv } from './providers/bunny/env.js'
import type { BunnyStreamOptions } from './providers/bunny/options.js'
import { bunnyStream } from './providers/bunny/provider.js'
import { cloudflareOptionsFromEnv, envNumber } from './providers/cloudflare/env.js'
import type { CloudflareStreamOptions } from './providers/cloudflare/options.js'
import { cloudflareStream } from './providers/cloudflare/provider.js'
import { muxOptionsFromEnv } from './providers/mux/env.js'
import type { MuxVideoOptions } from './providers/mux/options.js'
import { muxVideo } from './providers/mux/provider.js'
import type { VideoPluginOptions } from './types.js'

type Env = Record<string, string | undefined>

const envBool = (value: string | undefined): boolean | undefined =>
	value === undefined || value === ''
		? undefined
		: ['1', 'on', 'true', 'yes'].includes(value.toLowerCase())

export type VideoOptionsFromEnvOverrides = {
	/** @description Merged into the Bunny Stream options read from `BUNNY_*`. */
	bunny?: Partial<BunnyStreamOptions>
	/** @description Merged into the Cloudflare options read from `CLOUDFLARE_*`. */
	cloudflare?: Partial<CloudflareStreamOptions>
	/** @description Merged into the Mux options read from `MUX_*`. */
	mux?: Partial<MuxVideoOptions>
} & Partial<VideoPluginOptions>

/**
 * @description Plugin options from environment variables. Every provider whose variables are set is configured;
 * anything passed in `overrides` wins (`overrides.providers` replaces the detected providers).
 *
 * Core:
 *
 * | Variable                                                             | Option                  |
 * | -------------------------------------------------------------------- | ----------------------- |
 * | `VIDEO_DEFAULT_PROVIDER`                                             | `defaultProvider`       |
 * | `VIDEO_SIGNED_PLAYBACK` (or `CLOUDFLARE_STREAM_REQUIRE_SIGNED_URLS`) | `upload.signedPlayback` |
 * | `VIDEO_TOKEN_TTL_SECONDS` (or `CLOUDFLARE_STREAM_TOKEN_TTL_SECONDS`) | `playback.expiresIn`    |
 * | `VIDEO_SYNC_CRON` (or `CLOUDFLARE_STREAM_SYNC_CRON`)                 | `syncPendingTask.cron`  |
 * | `VIDEO_STATS` (`false` turns viewing stats off)                      | `stats`                 |
 * | `VIDEO_STATS_CACHE_SECONDS`                                          | `stats.cacheSeconds`    |
 * | `VIDEO_STATS_DEFAULT_RANGE` (`7d`, `30d`, `90d`)                     | `stats.defaultRange`    |
 * | `VIDEO_STATS_PROVIDERS` (comma-separated ids)                        | `stats.providers`       |
 *
 * Cloudflare Stream: `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_STREAM_API_TOKEN` and the other
 * `CLOUDFLARE_STREAM_*` variables (see `cloudflareOptionsFromEnv`).
 *
 * Bunny Stream: `BUNNY_STREAM_LIBRARY_ID`, `BUNNY_STREAM_API_KEY`, `BUNNY_STREAM_CDN_HOSTNAME` and
 * the other `BUNNY_*` variables (see `bunnyOptionsFromEnv`). Mux: `MUX_TOKEN_ID`,
 * `MUX_TOKEN_SECRET`, `MUX_SIGNING_KEY_ID`, `MUX_SIGNING_KEY_PRIVATE`, `MUX_WEBHOOK_SECRET` and the
 * other `MUX_*` variables (see `muxOptionsFromEnv`).
 */
export const videoOptionsFromEnv = (
	overrides: VideoOptionsFromEnvOverrides = {},
	env: Env = process.env,
): VideoPluginOptions => {
	const {
		bunny: bunnyOverrides,
		cloudflare: cloudflareOverrides,
		mux: muxOverrides,
		...pluginOverrides
	} = overrides

	const providers: VideoPluginOptions['providers'] = []
	const cloudflare = cloudflareOptionsFromEnv(env)
	if (cloudflare) {
		providers.push(
			cloudflareStream({
				...cloudflare,
				...cloudflareOverrides,
				upload: { ...cloudflare.upload, ...cloudflareOverrides?.upload },
			} as CloudflareStreamOptions),
		)
	}
	const bunny = bunnyOptionsFromEnv(env)
	if (bunny) {
		providers.push(
			bunnyStream({
				...bunny,
				...bunnyOverrides,
				upload: { ...bunny.upload, ...bunnyOverrides?.upload },
			} as BunnyStreamOptions),
		)
	}
	const mux = muxOptionsFromEnv(env)
	if (mux) {
		providers.push(
			muxVideo({
				...mux,
				...muxOverrides,
				playback: { ...mux.playback, ...muxOverrides?.playback },
				upload: { ...mux.upload, ...muxOverrides?.upload },
			} as MuxVideoOptions),
		)
	}

	const signedPlayback = envBool(
		env.VIDEO_SIGNED_PLAYBACK ?? env.CLOUDFLARE_STREAM_REQUIRE_SIGNED_URLS,
	)
	const expiresIn = envNumber(
		env.VIDEO_TOKEN_TTL_SECONDS ?? env.CLOUDFLARE_STREAM_TOKEN_TTL_SECONDS,
	)
	const cron = env.VIDEO_SYNC_CRON || env.CLOUDFLARE_STREAM_SYNC_CRON || undefined
	const statsCache = envNumber(env.VIDEO_STATS_CACHE_SECONDS)
	const statsProviders = env.VIDEO_STATS_PROVIDERS?.split(',')
		.map((s) => s.trim())
		.filter(Boolean)
	const stats: VideoPluginOptions['stats'] =
		envBool(env.VIDEO_STATS) === false
			? false
			: {
					...(statsCache !== undefined ? { cacheSeconds: statsCache } : {}),
					...(env.VIDEO_STATS_DEFAULT_RANGE
						? { defaultRange: env.VIDEO_STATS_DEFAULT_RANGE as StatsRangeName }
						: {}),
					...(statsProviders?.length ? { providers: statsProviders } : {}),
				}

	return {
		...(env.VIDEO_DEFAULT_PROVIDER ? { defaultProvider: env.VIDEO_DEFAULT_PROVIDER } : {}),
		...(cron ? { syncPendingTask: { cron } } : {}),
		...pluginOverrides,
		stats:
			pluginOverrides.stats === false || stats === false
				? false
				: { ...stats, ...pluginOverrides.stats },
		playback: { ...(expiresIn !== undefined ? { expiresIn } : {}), ...pluginOverrides.playback },
		providers: pluginOverrides.providers ?? providers,
		upload: {
			...(signedPlayback !== undefined ? { signedPlayback } : {}),
			...pluginOverrides.upload,
		},
	}
}
