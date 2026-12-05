import { describe, expect, it } from 'vitest'

import { fillSeries, resolveStatsQuery, statsBuckets } from '../../src/core/stats.js'
import { typed } from '../helpers/typed.js'

const CAP = {
	granularities: ['day', 'hour'] as const,
	historyDays: 92,
	library: true,
	metrics: ['views'] as const,
}
const NOW = new Date('2026-12-04T13:20:00Z')

describe('resolveStatsQuery', () => {
	it('resolves named ranges to whole UTC days ending after now', () => {
		const { clamped, query } = resolveStatsQuery({ range: '7d' }, CAP, NOW)
		expect(query).toStrictEqual({
			from: new Date('2026-11-28T00:00:00Z'),
			granularity: 'day',
			to: new Date('2026-12-05T00:00:00Z'),
		})
		expect(clamped).toBe(false)
		expect(resolveStatsQuery({}, CAP, NOW).query.from).toStrictEqual(
			new Date('2026-11-05T00:00:00Z'),
		)
	})

	it('rounds explicit dates to buckets and hours by hour', () => {
		const { query } = resolveStatsQuery(
			{ from: '2026-12-04T09:30:00Z', granularity: 'hour', to: '2026-12-04T11:10:00Z' },
			CAP,
			NOW,
		)
		expect(query).toStrictEqual({
			from: new Date('2026-12-04T09:00:00Z'),
			granularity: 'hour',
			to: new Date('2026-12-04T12:00:00Z'),
		})
	})

	it("moves `from` forward to the provider's history and says so", () => {
		const { clamped, query } = resolveStatsQuery({ range: '90d' }, { ...CAP, historyDays: 30 }, NOW)
		expect(clamped).toBe(true)
		expect(query.from).toStrictEqual(new Date('2026-11-04T00:00:00Z'))
	})

	it('rejects unsupported granularities, unknown ranges and backwards dates (400)', () => {
		expect(() =>
			resolveStatsQuery({ granularity: 'hour' }, { ...CAP, granularities: ['day'] }, NOW),
		).toThrow(/by day/u)
		expect(() => resolveStatsQuery({ range: typed('1y') }, CAP, NOW)).toThrow(/Unknown range/u)
		expect(() => resolveStatsQuery({ from: '2026-12-04', to: '2026-12-01' }, CAP, NOW)).toThrow(
			/before/u,
		)
		expect(() => resolveStatsQuery({ from: 'nope' }, CAP, NOW)).toThrow(
			expect.objectContaining({ status: 400 }),
		)
	})
})

describe('statsBuckets and fillSeries', () => {
	const query = {
		from: new Date('2026-12-01T00:00:00Z'),
		granularity: 'day' as const,
		to: new Date('2026-12-04T00:00:00Z'),
	}

	it('lists every bucket start', () => {
		expect(statsBuckets(query)).toStrictEqual([
			'2026-12-01T00:00:00.000Z',
			'2026-12-02T00:00:00.000Z',
			'2026-12-03T00:00:00.000Z',
		])
	})

	it('fills gaps with zeros for the metrics asked for', () => {
		const series = fillSeries(query, new Map([['2026-12-02T00:00:00.000Z', { views: 4 }]]), {
			views: true,
		})
		expect(series).toStrictEqual([
			{ t: '2026-12-01T00:00:00.000Z', views: 0 },
			{ t: '2026-12-02T00:00:00.000Z', views: 4 },
			{ t: '2026-12-03T00:00:00.000Z', views: 0 },
		])
	})
})
