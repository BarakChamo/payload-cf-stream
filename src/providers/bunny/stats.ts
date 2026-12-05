import type { StatsQuery, VideoStats } from '../../core/stats.js'
import { fillSeries } from '../../core/stats.js'
import type { BunnyHeatmap, BunnyStatistics } from './types.js'

/** @description What Bunny's numbers mean (https://bunny.net/docs/stream/statistics). */
const BUNNY_STATS_DEFINITIONS: VideoStats['definitions'] = {
	views: "Playback starts in Bunny's player, counted once per viewer session per video",
	watchTime: "Time spent watching in Bunny's player, as the player reports it; rewatches add to it",
}

const iso = (d: Date): string => d.toISOString().replace(/\.\d{3}Z$/u, 'Z')

/**
 * @description Query parameters for `GET /library/{id}/statistics`. Bunny works in whole UTC days:
 * it returns every bucket from the day of `dateFrom` through the day of `dateTo` (inclusive), so
 * `dateTo` is the last second before the exclusive end, and buckets outside the query are dropped
 * when mapping.
 */
export const bunnyStatsParams = (
	query: StatsQuery,
): { dateFrom: string; dateTo: string; hourly: boolean } => ({
	dateFrom: iso(query.from),
	dateTo: iso(new Date(query.to.getTime() - 1000)),
	hourly: query.granularity === 'hour',
})

/**
 * @description Bunny reports watch time in seconds (undocumented; checked against a real library,
 * December 2026).
 */
const seconds = (value: number | undefined) => Math.round(value ?? 0)

/**
 * @description Bucket keys (`2026-11-01T00:00:00Z`) → normalised ISO strings, as `fillSeries`
 * expects.
 */
const byBucket = (chart: null | Record<string, number> | undefined): Map<string, number> => {
	const out = new Map<string, number>()
	for (const [key, value] of Object.entries(chart ?? {})) {
		const t = new Date(/[Z+]|-\d\d:\d\d$/u.test(key) ? key : `${key}Z`)
		if (!Number.isNaN(t.getTime()) && typeof value === 'number') {
			out.set(t.toISOString(), (out.get(t.toISOString()) ?? 0) + value)
		}
	}
	return out
}

/**
 * @description Country keys are ISO 3166-1 alpha-2 codes; anything else (unknown locations) is
 * dropped.
 */
const countryCode = (key: string): null | string =>
	/^[a-z]{2}$/iu.test(key.trim()) ? key.trim().toUpperCase() : null

const countries = (stats: BunnyStatistics): VideoStats['countries'] => {
	const merged = new Map<string, { views: number; watchTimeSeconds: number }>()
	const add = (
		chart: null | Record<string, number> | undefined,
		field: 'views' | 'watchTimeSeconds',
	) => {
		for (const [key, value] of Object.entries(chart ?? {})) {
			const country = countryCode(key)
			if (country !== null && typeof value === 'number') {
				const entry = merged.get(country) ?? { views: 0, watchTimeSeconds: 0 }
				entry[field] += field === 'watchTimeSeconds' ? seconds(value) : value
				merged.set(country, entry)
			}
		}
	}
	add(stats.countryViewCounts, 'views')
	add(stats.countryWatchTime, 'watchTimeSeconds')
	return [...merged]
		.map(([country, v]) => ({ country, views: v.views, watchTimeSeconds: v.watchTimeSeconds }))
		.toSorted(
			(a, b) =>
				b.views - a.views ||
				b.watchTimeSeconds - a.watchTimeSeconds ||
				a.country.localeCompare(b.country),
		)
}

/**
 * @description Bunny's heatmap (segment index → 0–100, the most-watched segment is 100, missing segments are 0)
 * as retention points (0–1). Absent when Bunny has no heatmap for the video.
 */
export const heatmapToRetention = (
	heatmap: BunnyHeatmap | null | undefined,
): number[] | undefined => {
	const points = Object.entries(heatmap?.heatmap ?? {})
		.map(([key, value]) => [Number(key), value] as const)
		.filter(([i, value]) => Number.isInteger(i) && i >= 0 && typeof value === 'number')
	// Also true without points.
	if (points.every(([, value]) => !value)) {
		return undefined
	}
	const out = Array.from({ length: Math.max(...points.map(([i]) => i)) + 1 }, () => 0)
	for (const [i, value] of points) {
		out[i] = Math.min(1, Math.max(0, value / 100))
	}
	return out
}

/**
 * @description Bunny statistics (and a video's heatmap) in the neutral shape, limited to the
 * query's buckets.
 */
export const statisticsToNeutral = (
	stats: BunnyStatistics,
	query: StatsQuery,
	heatmap?: BunnyHeatmap | null,
): VideoStats => {
	const views = byBucket(stats.viewsChart)
	const watch = byBucket(stats.watchTimeChart)
	const values = new Map<string, { views: number; watchTimeSeconds: number }>()
	for (const t of new Set([...views.keys(), ...watch.keys()])) {
		values.set(t, { views: views.get(t) ?? 0, watchTimeSeconds: seconds(watch.get(t)) })
	}
	const series = fillSeries(query, values, { views: true, watchTime: true })
	const retention = heatmapToRetention(heatmap)
	return {
		countries: countries(stats),
		definitions: BUNNY_STATS_DEFINITIONS,
		from: query.from.toISOString(),
		granularity: query.granularity,
		...(retention ? { retention } : {}),
		series,
		to: query.to.toISOString(),
		totals: {
			views: series.reduce((sum, p) => sum + (p.views ?? 0), 0),
			watchTimeSeconds: series.reduce((sum, p) => sum + (p.watchTimeSeconds ?? 0), 0),
		},
	}
}
