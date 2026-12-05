/**
 * @description Viewing stats, in one shape for every provider. Providers measure different things
 * (Cloudflare counts minutes its CDN delivered, Mux and Bunny count views and time watched), so
 * every result says what its numbers mean (`definitions`), and absent metrics are left out rather
 * than reported as zero.
 */

import { optional } from '../utils/guards.js'

/** @description A metric a provider can report. */
export type StatsMetric = 'countries' | 'retention' | 'uniqueViewers' | 'views' | 'watchTime'

/** @description Time buckets of a series. */
export type StatsGranularity = 'day' | 'hour'

/** @description What a provider's stats cover. `false`: no stats. */
export type StatsCapability =
	| false
	| {
			/** @description Finest buckets the provider reports. */
			granularities: readonly StatsGranularity[]
			/** @description How far back data goes, in days. */
			historyDays: number
			/** @description Library-wide totals (`stats.library`). */
			library: boolean
			metrics: readonly StatsMetric[]
	  }

/**
 * @description A query, resolved by the core: `to` is exclusive, and `from` is within the
 * provider's history.
 */
export interface StatsQuery {
	from: Date
	granularity: StatsGranularity
	to: Date
}

/** @description One bucket of a series. */
export interface StatsPoint {
	/** @description Start of the bucket (ISO 8601, UTC). */
	t: string
	views?: number
	watchTimeSeconds?: number
}

export interface VideoStats {
	/** @description By country (ISO 3166-1 alpha-2), most watched first. */
	countries?: { country: string; views?: number; watchTimeSeconds?: number }[]
	/**
	 * @description What the numbers mean at this provider, e.g. `watchTime: 'Minutes delivered by the
	 * CDN (sampled)'`.
	 */
	definitions: Partial<Record<'uniqueViewers' | 'views' | 'watchTime', string>>
	/** @description Start of the range (ISO 8601). */
	from: string
	granularity: StatsGranularity
	/**
	 * @description Audience retention: the share of viewers (0–1) still watching at evenly spaced
	 * points through the video, first point at the start. Providers with a heatmap only.
	 */
	retention?: number[]
	series: StatsPoint[]
	/** @description End of the range, exclusive (ISO 8601). */
	to: string
	totals: { uniqueViewers?: number; views?: number; watchTimeSeconds?: number }
}

/** @description Implemented by providers with `capabilities.stats`. */
export interface ProviderStats {
	/** @description Library-wide stats. Present when `capabilities.stats.library`. */
	library?(query: StatsQuery): Promise<VideoStats>
	/** @description One video's stats. */
	video(
		ref: { assetId: string; playbackId?: null | string },
		query: StatsQuery,
	): Promise<VideoStats>
}

/** @description Tables of the admin's stats panel, in display order. */
export const STATS_ADMIN_SECTIONS = ['totals', 'daily', 'countries', 'retention'] as const
export type StatsAdminSection = (typeof STATS_ADMIN_SECTIONS)[number]

/** @description Ranges the endpoint and `stats()` accept by name. */
export const STATS_RANGES = { '7d': 7, '30d': 30, '90d': 90 } as const
export type StatsRangeName = keyof typeof STATS_RANGES

const DAY = 86_400_000

/**
 * @description Resolves a named range or explicit dates to a query: whole UTC days (or hours) ending now, with
 * `from` moved forward to the provider's history limit.
 */
export const resolveStatsQuery = (
	input: {
		from?: Date | string
		granularity?: StatsGranularity
		range?: StatsRangeName
		to?: Date | string
	},
	capability: Exclude<StatsCapability, false>,
	now: Date = new Date(),
): { clamped: boolean; query: StatsQuery } => {
	const granularity = input.granularity ?? 'day'
	if (!capability.granularities.includes(granularity)) {
		throw Object.assign(
			new Error(
				`This provider reports stats by ${capability.granularities.join(' or ')}, not by ${granularity}`,
			),
			{ status: 400 },
		)
	}
	const unit = granularity === 'hour' ? 3_600_000 : DAY
	const ceil = (d: Date) => new Date(Math.ceil(d.getTime() / unit) * unit)
	const floor = (d: Date) => new Date(Math.floor(d.getTime() / unit) * unit)
	const to = ceil(input.to === undefined || input.to === '' ? now : new Date(input.to))
	let from: Date
	if (input.from !== undefined && input.from !== '') {
		from = floor(new Date(input.from))
	} else {
		// Typed as a known range, but endpoints pass whatever the query string says.
		const days = optional(STATS_RANGES[input.range ?? '30d'])
		if (days === undefined) {
			throw Object.assign(
				new Error(
					`Unknown range "${String(input.range)}": use ${Object.keys(STATS_RANGES).join(', ')} or from/to`,
				),
				{ status: 400 },
			)
		}
		from = new Date(to.getTime() - days * DAY)
	}
	if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from >= to) {
		throw Object.assign(new Error('`from` must be a date before `to`'), { status: 400 })
	}
	const earliest = floor(new Date(now.getTime() - capability.historyDays * DAY))
	const clamped = from < earliest
	return { clamped, query: { from: clamped ? earliest : from, granularity, to } }
}

/**
 * @description Empty buckets for a query, so series have no gaps (providers fill in what they
 * have).
 */
export const statsBuckets = (query: StatsQuery): string[] => {
	const unit = query.granularity === 'hour' ? 3_600_000 : DAY
	const out: string[] = []
	for (let t = query.from.getTime(); t < query.to.getTime(); t += unit) {
		out.push(new Date(t).toISOString())
	}
	return out
}

/**
 * @description Fills a series from bucket start → values, in order, with every bucket of the query
 * present.
 */
export const fillSeries = (
	query: StatsQuery,
	values: Map<string, Omit<StatsPoint, 't'>>,
	metrics: { views?: boolean; watchTime?: boolean },
): StatsPoint[] =>
	statsBuckets(query).map((t) => {
		const v = values.get(t) ?? {}
		const point: StatsPoint = { t }
		if (metrics.views === true) {
			point.views = v.views ?? 0
		}
		if (metrics.watchTime === true) {
			point.watchTimeSeconds = v.watchTimeSeconds ?? 0
		}
		return point
	})

/**
 * @description Options of `stats()` and `libraryStats()`: a named range (default `30d`) or explicit
 * dates.
 */
export interface StatsOptions {
	from?: Date | string
	granularity?: StatsGranularity
	range?: StatsRangeName
	/** @description Skip the cache and ask the provider. */
	refresh?: boolean
	to?: Date | string
}

export type VideoStatsResult = {
	/** @description Served from the cache (see `stats.cacheSeconds`). */
	cached: boolean
	/** @description `from` was moved forward to the provider's history limit. */
	clamped: boolean
	/** @description When the provider was asked (ISO 8601). */
	fetchedAt: string
	/** @description Provider id. */
	provider: string
} & VideoStats
