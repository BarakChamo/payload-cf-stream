import { describe, expect, it } from 'vitest'

import type { StatsQuery } from '../../../src/core/stats.js'
import { MuxClient, MuxError } from '../../../src/providers/mux/client.js'
import {
	createMuxStats,
	muxCountries,
	muxDataAccessError,
	muxRetention,
	muxStatsResult,
	muxTimeframe,
	muxTimeseriesValues,
} from '../../../src/providers/mux/stats.js'
import type {
	MuxEngagementHeatmap,
	MuxMetricBreakdown,
	MuxMetricOverall,
	MuxMetricTimeseries,
} from '../../../src/providers/mux/types.js'
/**
 * @description Mux viewing stats: Data API answers → the neutral shape, and the calls made for a
 * query.
 */
import { defined } from '../../helpers/defined.js'
import { instanceOf } from './_helpers.js'

const query = (granularity: 'day' | 'hour' = 'day'): StatsQuery =>
	granularity === 'day'
		? { from: new Date('2026-12-01T00:00:00Z'), granularity, to: new Date('2026-12-04T00:00:00Z') }
		: { from: new Date('2026-12-04T07:00:00Z'), granularity, to: new Date('2026-12-04T10:00:00Z') }

// Shaped like live answers (December 2026): numbers sometimes as strings, `null` for empty buckets,
// the timeframe snapped to Mux's buckets.
const viewsSeries: MuxMetricTimeseries = {
	data: [
		['2026-12-01T00:00:00Z', 12, 12],
		['2026-12-02T00:00:00Z', null, null],
		['2026-12-03T00:00:00Z', '3', '3'],
	],
	meta: { aggregation: 'view_start', granularity: 'day' },
	timeframe: [1_796_083_200, 1_796_342_399],
	total_row_count: 3,
}
const playingSeries: MuxMetricTimeseries = {
	data: [
		['2026-12-01T00:00:00Z', 360_400, 12],
		['2026-12-02T00:00:00Z', null, null],
		['2026-12-03T00:00:00Z', '90000', '3'],
	],
	meta: { aggregation: 'view_start', granularity: 'day' },
	timeframe: [1_796_083_200, 1_796_342_399],
	total_row_count: 3,
}
const unique: MuxMetricOverall = {
	data: {
		global_value: null,
		total_playing_time: 450_400,
		total_views: 15,
		total_watch_time: 470_000,
		value: 6,
	},
	meta: { aggregation: 'view_start', granularity: 'day' },
	timeframe: [1_796_083_200, 1_796_342_399],
	total_row_count: null,
}
const countries: MuxMetricBreakdown = {
	data: [
		{
			field: 'GB',
			negative_impact: 0,
			total_playing_time: 90_000,
			total_watch_time: 95_000,
			value: 3,
			views: 3,
		},
		{
			field: 'US',
			negative_impact: 1,
			total_playing_time: 360_400,
			total_watch_time: 375_000,
			value: 12,
			views: 12,
		},
		{
			field: null,
			negative_impact: 0,
			total_playing_time: 1000,
			total_watch_time: 1000,
			value: 1,
			views: 1,
		},
	],
	meta: { aggregation: 'view_start', granularity: 'day' },
	timeframe: [1_796_083_200, 1_796_342_399],
	total_row_count: 3,
}
const heatmap: MuxEngagementHeatmap = {
	data: { asset_id: 'asset1', heatmap: [0.42, 0.55, 0.61, 0.58, 0.47] },
	timeframe: [1_796_083_200, 1_796_342_399],
	total_row_count: 1,
}

describe('Mux stats mapping', () => {
	it('turns the exclusive range into an inclusive timeframe in epoch seconds', () => {
		expect(muxTimeframe(query())).toStrictEqual([1_796_083_200, 1_796_342_399])
		expect(muxTimeframe(query('hour'))).toStrictEqual([1_796_367_600, 1_796_378_399])
	})

	it('reads timeseries rows keyed like the core’s buckets', () => {
		expect([...muxTimeseriesValues(viewsSeries.data)]).toStrictEqual([
			['2026-12-01T00:00:00.000Z', 12],
			['2026-12-02T00:00:00.000Z', 0],
			['2026-12-03T00:00:00.000Z', 3],
		])
		expect(muxTimeseriesValues(undefined).size).toBe(0)
	})

	it('maps views, playing time (ms → s), unique viewers, countries and retention', () => {
		const stats = muxStatsResult(query(), {
			countries,
			heatmap,
			playingTime: playingSeries,
			uniqueViewers: unique,
			views: viewsSeries,
		})
		expect(stats.totals).toStrictEqual({ uniqueViewers: 6, views: 15, watchTimeSeconds: 450 })
		expect(stats.series).toStrictEqual([
			{ t: '2026-12-01T00:00:00.000Z', views: 12, watchTimeSeconds: 360 },
			{ t: '2026-12-02T00:00:00.000Z', views: 0, watchTimeSeconds: 0 },
			{ t: '2026-12-03T00:00:00.000Z', views: 3, watchTimeSeconds: 90 },
		])
		expect(stats.countries).toStrictEqual([
			{ country: 'US', views: 12, watchTimeSeconds: 360 },
			{ country: 'GB', views: 3, watchTimeSeconds: 90 },
		])
		expect(stats.retention).toStrictEqual([0.42, 0.55, 0.61, 0.58, 0.47])
		expect(stats).toMatchObject({
			from: '2026-12-01T00:00:00.000Z',
			granularity: 'day',
			to: '2026-12-04T00:00:00.000Z',
		})
		expect(stats.definitions.views).toMatch(/Mux Data SDK/u)
		expect(stats.definitions.watchTime).toMatch(/Playing time/u)
		expect(stats.definitions.uniqueViewers).toMatch(/viewer/u)
	})

	it('reports an account without views as zeros, with every bucket and no retention', () => {
		// Live answer for a library with no views (all buckets `null`, overall 0, empty breakdown).
		const empty: MuxMetricTimeseries = {
			data: [['2026-12-01T00:00:00Z', null, null]],
			total_row_count: 1,
		}
		const stats = muxStatsResult(query(), {
			countries: { data: [], total_row_count: 0 },
			heatmap: {
				data: { asset_id: 'a', heatmap: Array.from({ length: 100 }, () => 0) },
				total_row_count: null,
			},
			playingTime: empty,
			uniqueViewers: {
				data: {
					global_value: null,
					total_playing_time: null,
					total_views: 0,
					total_watch_time: null,
					value: 0,
				},
			},
			views: empty,
		})
		expect(stats.totals).toStrictEqual({ uniqueViewers: 0, views: 0, watchTimeSeconds: 0 })
		expect(stats.series).toHaveLength(3)
		expect(stats.countries).toStrictEqual([])
		expect(stats).not.toHaveProperty('retention')
	})

	it('normalises heatmaps to 0–1, in either documented shape', () => {
		expect(muxRetention({ heatmap: [2, 1, 0.5] })).toStrictEqual([1, 0.5, 0.25])
		expect(muxRetention({ total_views: 1024, value: [0.9, 0.3] })).toStrictEqual([0.9, 0.3])
		expect(muxRetention({ heatmap: [] })).toBeUndefined()
		expect(muxRetention({ heatmap: [0.5], total_views: 0 })).toBeUndefined()
		expect(muxRetention(undefined)).toBeUndefined()
	})

	it('merges and orders countries, skipping unknown codes', () => {
		expect(
			muxCountries([
				{ field: 'us', total_playing_time: 1000, views: 1 },
				{ field: 'FR', total_playing_time: 9000, views: 1 },
				{ field: 'Unknown', views: 5 },
			]),
		).toStrictEqual([
			{ country: 'FR', views: 1, watchTimeSeconds: 9 },
			{ country: 'US', views: 1, watchTimeSeconds: 1 },
		])
	})

	it('explains a token without Mux Data access', () => {
		for (const status of [401, 403]) {
			const returned = muxDataAccessError(
				new MuxError('nope', status, { messages: ['Unauthorized request'], type: 'unauthorized' }),
			)
			expect(returned).toBeInstanceOf(MuxError)
			const err = instanceOf(returned, MuxError)
			expect(err.status).toBe(403)
			expect(err.message).toMatch(/"Mux Data" read permission/u)
			expect(err.message).toMatch(/create a new one/u)
		}
		const other = new MuxError('rate limited', 429)
		expect(muxDataAccessError(other)).toBe(other)
	})
})

const setup = (respond: (url: URL) => Response) => {
	const urls: URL[] = []
	const fetchMock = async (input: RequestInfo | URL) => {
		const url = new URL(input instanceof Request ? input.url : input)
		urls.push(url)
		return respond(url)
	}
	const client = new MuxClient({
		fetch: fetchMock,
		maxRetries: 0,
		tokenId: 'id',
		tokenSecret: 'secret',
	})
	return { stats: createMuxStats(client), urls }
}
const ok = (body: unknown) => Response.json(body)
const answer = (url: URL): Response => {
	if (url.pathname.includes('/heatmap')) {
		return ok(heatmap)
	}
	if (url.pathname.endsWith('/breakdown')) {
		return ok(countries)
	}
	if (url.pathname.endsWith('/overall')) {
		return ok(unique)
	}
	return ok(url.pathname.includes('/playing_time/') ? playingSeries : viewsSeries)
}

const answerWithoutHeatmap = (url: URL): Response =>
	url.pathname.includes('/heatmap')
		? Response.json({ error: { messages: ['Not Found'], type: 'not_found' } }, { status: 404 })
		: answer(url)

describe('createMuxStats', () => {
	it('asks for one video with an asset filter, the timeframe and explicit buckets, in five calls', async () => {
		const { stats, urls } = setup(answer)
		const result = await stats.video({ assetId: 'asset1' }, query())
		expect(result.totals).toStrictEqual({ uniqueViewers: 6, views: 15, watchTimeSeconds: 450 })
		expect(result.retention).toHaveLength(5)
		expect(urls.map((u) => u.pathname)).toStrictEqual([
			'/data/v1/metrics/views/timeseries',
			'/data/v1/metrics/playing_time/timeseries',
			'/data/v1/metrics/unique_viewers/overall',
			'/data/v1/metrics/views/breakdown',
			'/data/v1/engagement/assets/asset1/heatmap',
		])
		for (const url of urls) {
			expect(url.searchParams.getAll('timeframe[]')).toStrictEqual(['1796083200', '1796342399'])
		}
		for (const url of urls.slice(0, 4)) {
			expect(url.searchParams.getAll('filters[]')).toStrictEqual(['asset_id:asset1'])
		}
		expect(defined(urls[0]).searchParams.get('group_by')).toBe('day')
		expect(defined(urls[3]).searchParams.get('group_by')).toBe('country')
	})

	it('asks for the library without filters or heatmap, by hour', async () => {
		const { stats, urls } = setup(answer)
		await stats.library(query('hour'))
		expect(urls).toHaveLength(4)
		expect(urls.every((u) => !u.searchParams.has('filters[]'))).toBe(true)
		expect(defined(urls[1]).searchParams.get('group_by')).toBe('hour')
	})

	it('leaves retention out when the heatmap is unavailable', async () => {
		const { stats } = setup(answerWithoutHeatmap)
		const result = await stats.video({ assetId: 'asset1' }, query())
		expect(result).not.toHaveProperty('retention')
		expect(result.totals.views).toBe(15)
	})

	it('fails clearly when the token has no Mux Data access', async () => {
		const { stats } = setup(() =>
			Response.json(
				{ error: { messages: ['Unauthorized request'], type: 'unauthorized' } },
				{ status: 403 },
			),
		)
		await expect(stats.library(query())).rejects.toMatchObject({ provider: 'mux', status: 403 })
		await expect(stats.video({ assetId: 'a' }, query())).rejects.toThrow(
			/"Mux Data" read permission/u,
		)
	})
})
