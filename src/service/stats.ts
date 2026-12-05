import type { PayloadRequest } from 'payload'

import { UnsupportedFeatureError } from '../core/errors.js'
import type { VideoProvider } from '../core/provider.js'
import type { StatsOptions, StatsQuery, VideoStats, VideoStatsResult } from '../core/stats.js'
import { resolveStatsQuery } from '../core/stats.js'
import type { VideoService } from '../service.js'
import { filled, hasCapability, httpError, missingMethod, PKG } from './shared.js'
import type { LibraryStatsOptions } from './types.js'

/** @description KV key prefix of cached viewing stats. */
const STATS_KV_PREFIX = 'payload-video-streaming:stats:'
interface CachedStats {
	clamped: boolean
	fetchedAt: string
	stats: VideoStats
}

export const statsEnabled = (service: VideoService, provider: VideoProvider): boolean => {
	const { enabled, providers } = service.options.stats
	return (
		enabled &&
		hasCapability(provider.capabilities.stats) &&
		Boolean(provider.stats) &&
		(!providers || providers.includes(provider.id))
	)
}

/** @description Why a provider's stats can't be served. */
const statsOff = (service: VideoService, provider: VideoProvider): Error => {
	if (!service.options.stats.enabled) {
		return httpError(404, 'Viewing stats are turned off (`stats: false`)')
	}
	if (provider.stats) {
		return httpError(
			404,
			`Viewing stats are turned off for ${provider.label} (\`stats.providers\`)`,
		)
	}
	return new UnsupportedFeatureError(
		filled(provider.label) ? provider.label : provider.id,
		'viewing stats',
	)
}

const cachedStats = async (
	service: VideoService,
	request: { options: StatsOptions; provider: VideoProvider; target: string },
	req: PayloadRequest,
	fetchStats: (query: StatsQuery) => Promise<VideoStats>,
): Promise<VideoStatsResult> => {
	const { options, provider, target } = request
	const capability = provider.capabilities.stats
	if (!service.statsEnabled(provider) || !hasCapability(capability)) {
		throw statsOff(service, provider)
	}
	const hasFrom = options.from !== undefined && options.from !== ''
	const namedRange = options.range ?? service.options.stats.defaultRange
	const range = hasFrom ? options.range : namedRange
	const { clamped, query } = resolveStatsQuery({ ...options, range }, capability)
	const ttl = service.options.stats.cacheSeconds
	// Named ranges end "now", so they share an entry until it expires; explicit dates have their own.
	const span = hasFrom ? `${query.from.toISOString()}_${query.to.toISOString()}` : namedRange
	const key = `${STATS_KV_PREFIX}${provider.id}:${target}:${query.granularity}:${span}`
	if (ttl > 0 && !(options.refresh ?? false)) {
		const hit = await req.payload.kv.get<CachedStats>(key).catch(() => null)
		if (hit && Date.now() - Date.parse(hit.fetchedAt) < ttl * 1000) {
			return {
				...hit.stats,
				cached: true,
				clamped: hit.clamped,
				fetchedAt: hit.fetchedAt,
				provider: provider.id,
			}
		}
	}
	const stats = await fetchStats(query)
	const fetchedAt = new Date().toISOString()
	if (ttl > 0) {
		// Awaited (a background write can be cut off on serverless hosts, and the next request would miss
		// the cache); a failed write still returns the stats.
		try {
			await req.payload.kv.set(key, { clamped, fetchedAt, stats } satisfies CachedStats)
		} catch (error) {
			req.payload.logger.debug({ error, msg: `[${PKG}] could not cache stats` })
		}
	}
	return { ...stats, cached: false, clamped, fetchedAt, provider: provider.id }
}

export const videoStats = async (
	service: VideoService,
	request: {
		assetId: string
		options: StatsOptions
		provider: VideoProvider
		ref: { assetId: string; playbackId?: null | string }
	},
	req: PayloadRequest,
): Promise<VideoStatsResult> => {
	const { assetId, options, provider, ref } = request
	return cachedStats(service, { options, provider, target: assetId }, req, async (query) =>
		provider.stats ? provider.stats.video(ref, query) : missingMethod('stats.video'),
	)
}

export const libraryStats = async (
	service: VideoService,
	options: LibraryStatsOptions,
	req: PayloadRequest,
): Promise<VideoStatsResult> => {
	const provider = service.providers.get(options.provider ?? service.providers.defaultId)
	const capability = provider.capabilities.stats
	service.providers.require(
		provider,
		'library-wide viewing stats',
		hasCapability(capability) && capability.library,
	)
	return cachedStats(service, { options, provider, target: '*' }, req, async (query) =>
		provider.stats?.library ? provider.stats.library(query) : missingMethod('stats.library'),
	)
}
