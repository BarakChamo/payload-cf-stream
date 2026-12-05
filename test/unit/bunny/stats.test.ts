import { describe, expect, it } from 'vitest'

import type { StatsQuery } from '../../../src/core/stats.js'
import {
	bunnyStatsParams,
	heatmapToRetention,
	statisticsToNeutral,
} from '../../../src/providers/bunny/stats.js'
import type { BunnyStatistics } from '../../../src/providers/bunny/types.js'

const day: StatsQuery = {
	from: new Date('2026-11-01T00:00:00Z'),
	granularity: 'day',
	to: new Date('2026-11-04T00:00:00Z'),
}

/**
 * @description Shaped like a real response: every day from `dateFrom` through `dateTo`, keys with a
 * `Z`.
 */
const response: BunnyStatistics = {
	countryViewCounts: { DE: 1, GB: 3, US: 3 },
	countryWatchTime: { DE: 40, GB: 30, US: 95.4 },
	engagementScore: -1,
	viewsChart: {
		'2026-11-01T00:00:00Z': 2,
		'2026-11-02T00:00:00Z': 0,
		'2026-11-03T00:00:00Z': 5,
		'2026-11-04T00:00:00Z': 9,
	},
	watchTimeChart: {
		'2026-11-01T00:00:00Z': 60,
		'2026-11-02T00:00:00Z': 0,
		'2026-11-03T00:00:00Z': 105.4,
		'2026-11-04T00:00:00Z': 300,
	},
}

describe('bunnyStatsParams', () => {
	it('asks for whole UTC days, ending the second before the exclusive end', () => {
		expect(bunnyStatsParams(day)).toStrictEqual({
			dateFrom: '2026-11-01T00:00:00Z',
			dateTo: '2026-11-03T23:59:59Z',
			hourly: false,
		})
		expect(bunnyStatsParams({ ...day, granularity: 'hour' }).hourly).toBe(true)
	})
})

describe('statisticsToNeutral', () => {
	it('maps charts to a gap-free series within the query, and totals from it', () => {
		const stats = statisticsToNeutral(response, day)
		expect(stats.series).toStrictEqual([
			{ t: '2026-11-01T00:00:00.000Z', views: 2, watchTimeSeconds: 60 },
			{ t: '2026-11-02T00:00:00.000Z', views: 0, watchTimeSeconds: 0 },
			{ t: '2026-11-03T00:00:00.000Z', views: 5, watchTimeSeconds: 105 },
		])
		expect(stats.totals).toStrictEqual({ views: 7, watchTimeSeconds: 165 })
		expect(stats).toMatchObject({
			from: '2026-11-01T00:00:00.000Z',
			granularity: 'day',
			to: '2026-11-04T00:00:00.000Z',
		})
		expect(stats.definitions.views).toMatch(/playback starts/iu)
		expect(stats.totals).not.toHaveProperty('uniqueViewers')
	})

	it('lists countries most watched first, by alpha-2 code', () => {
		expect(
			statisticsToNeutral(
				{ ...response, countryViewCounts: { ...response.countryViewCounts, Unknown: 4 } },
				day,
			).countries,
		).toStrictEqual([
			{ country: 'US', views: 3, watchTimeSeconds: 95 },
			{ country: 'GB', views: 3, watchTimeSeconds: 30 },
			{ country: 'DE', views: 1, watchTimeSeconds: 40 },
		])
	})

	it('keeps only the hours in range for hourly queries', () => {
		const hour: StatsQuery = {
			from: new Date('2026-11-01T05:00:00Z'),
			granularity: 'hour',
			to: new Date('2026-11-01T07:00:00Z'),
		}
		const chart = Object.fromEntries(
			Array.from({ length: 24 }, (_, h) => [`2026-11-01T${String(h).padStart(2, '0')}:00:00Z`, h]),
		)
		const stats = statisticsToNeutral({ viewsChart: chart, watchTimeChart: chart }, hour)
		expect(stats.series.map((p) => p.views)).toStrictEqual([5, 6])
		expect(stats.totals).toStrictEqual({ views: 11, watchTimeSeconds: 11 })
	})

	it('handles an empty library (no charts, no countries)', () => {
		const stats = statisticsToNeutral(
			{ countryViewCounts: {}, countryWatchTime: {}, engagementScore: -1 },
			day,
		)
		expect(stats.series).toHaveLength(3)
		expect(stats.totals).toStrictEqual({ views: 0, watchTimeSeconds: 0 })
		expect(stats.countries).toStrictEqual([])
		expect(stats).not.toHaveProperty('retention')
	})
})

describe('heatmapToRetention', () => {
	it('turns segment intensities into 0–1 points, missing segments as 0', () => {
		expect(heatmapToRetention({ heatmap: { '0': 100, '1': 50, '3': 25 } })).toStrictEqual([
			1, 0.5, 0, 0.25,
		])
	})

	it('is absent without a heatmap', () => {
		expect(heatmapToRetention(null)).toBeUndefined()
		expect(heatmapToRetention({ heatmap: null })).toBeUndefined()
		expect(heatmapToRetention({ heatmap: {} })).toBeUndefined()
		expect(heatmapToRetention({ heatmap: { '0': 0 } })).toBeUndefined()
	})
})
