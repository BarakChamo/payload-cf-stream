import { describe, expect, it, vi } from 'vitest'

import type { StatsQuery } from '../../../src/core/stats.js'
import {
	analyticsError,
	buildStatsRequest,
	mapStatsResponse,
	splitRange,
	StreamAnalytics,
	WATCH_TIME_DEFINITION,
} from '../../../src/providers/cloudflare/analytics.js'
import { cloudflareOptionsFromEnv } from '../../../src/providers/cloudflare/env.js'
import { cloudflareStream } from '../../../src/providers/cloudflare/provider.js'
import { defined } from '../../helpers/defined.js'
import { typed } from '../../helpers/typed.js'
import { requestUrl } from '../_fetch.js'

/** @description The headers a fetch double was called with (plain objects in these tests). */
const headersOf = (init: RequestInit | undefined) =>
	typed<Record<string, string>>(defined(init, 'request init').headers)

/** @description The parsed JSON body a fetch double was called with. */
const jsonBodyOf = (init: RequestInit | undefined) => {
	const body: unknown = JSON.parse(typed<string>(defined(init, 'request init').body))
	return typed<{ variables: Record<string, unknown> }>(body)
}

const day = (d: string) => new Date(`${d}T00:00:00Z`)
const q = (
	from: string,
	to: string,
	granularity: StatsQuery['granularity'] = 'day',
): StatsQuery => ({ from: day(from), granularity, to: day(to) })

describe('splitRange', () => {
	it('keeps ranges up to 32 days in one piece', () => {
		expect(splitRange(q('2026-11-02', '2026-12-04'))).toStrictEqual([
			{ from: day('2026-11-02'), to: day('2026-12-04') },
		])
	})

	it('splits longer ranges into consecutive 32-day chunks', () => {
		expect(splitRange(q('2026-09-05', '2026-12-04'))).toStrictEqual([
			{ from: day('2026-09-05'), to: day('2026-10-07') },
			{ from: day('2026-10-07'), to: day('2026-11-08') },
			{ from: day('2026-11-08'), to: day('2026-12-04') },
		])
	})
})

describe('buildStatsRequest', () => {
	it('asks for one video’s minutes by day and by country, per chunk, in one request', () => {
		const { query, variables } = buildStatsRequest(q('2026-09-05', '2026-12-04'), {
			accountTag: 'acc',
			uid: 'v1',
		})
		expect(variables).toMatchObject({
			accountTag: 'acc',
			from0: '2026-09-05T00:00:00.000Z',
			to2: '2026-12-04T00:00:00.000Z',
			uid: 'v1',
		})
		expect(query).toContain('accounts(filter: { accountTag: $accountTag })')
		expect(query).toContain(
			's0: streamMinutesViewedAdaptiveGroups(filter: { uid: $uid, datetime_geq: $from0, datetime_lt: $to0 }',
		)
		expect(query).toContain('orderBy: [date_ASC]) { sum { minutesViewed } dimensions { date } }')
		expect(query).toContain('c2: streamMinutesViewedAdaptiveGroups(')
		expect(query).toContain(
			'orderBy: [sum_minutesViewed_DESC]) { sum { minutesViewed } dimensions { clientCountryName } }',
		)
		expect(query.match(/streamMinutesViewedAdaptiveGroups/gu)).toHaveLength(6)
	})

	it('groups by hour, and covers the whole account without a uid', () => {
		const { query, variables } = buildStatsRequest(q('2026-12-01', '2026-12-02', 'hour'), {
			accountTag: 'acc',
		})
		expect(variables).not.toHaveProperty('uid')
		expect(query).not.toContain('$uid')
		expect(query).toContain('dimensions { datetimeHour }')
		expect(query).toContain('orderBy: [datetimeHour_ASC]')
	})
})

describe('mapStatsResponse', () => {
	// Shaped like a real response: dates as YYYY-MM-DD, hours as RFC 3339, alpha-2 countries.
	it('maps minutes to seconds, fills every bucket and merges chunks', () => {
		const stats = mapStatsResponse(q('2026-11-01', '2026-11-04'), {
			c0: [
				{ dimensions: { clientCountryName: 'US' }, sum: { minutesViewed: 10 } },
				{ dimensions: { clientCountryName: 'DE' }, sum: { minutesViewed: 4 } },
				{ dimensions: { clientCountryName: 'XX' }, sum: { minutesViewed: 1 } },
			],
			c1: [{ dimensions: { clientCountryName: 'DE' }, sum: { minutesViewed: 7.5 } }],
			s0: [
				{ dimensions: { date: '2026-11-01' }, sum: { minutesViewed: 12 } },
				{ dimensions: { date: '2026-11-02' }, sum: { minutesViewed: 3 } },
			],
			s1: [{ dimensions: { date: '2026-11-03' }, sum: { minutesViewed: 7.5 } }],
		})
		expect(stats.series).toStrictEqual([
			{ t: '2026-11-01T00:00:00.000Z', watchTimeSeconds: 720 },
			{ t: '2026-11-02T00:00:00.000Z', watchTimeSeconds: 180 },
			{ t: '2026-11-03T00:00:00.000Z', watchTimeSeconds: 450 },
		])
		expect(stats.totals).toStrictEqual({ watchTimeSeconds: 1350 })
		expect(stats.countries).toStrictEqual([
			{ country: 'DE', watchTimeSeconds: 690 },
			{ country: 'US', watchTimeSeconds: 600 },
		])
		expect(stats.definitions).toStrictEqual({ watchTime: WATCH_TIME_DEFINITION })
		expect(stats.definitions.watchTime).toMatch(/CDN.*sampled.*not exactly/u)
		// No views or viewers at Cloudflare: absent, not zero.
		expect(stats.totals).not.toHaveProperty('views')
		expect(stats.series[0]).not.toHaveProperty('views')
		expect(stats.retention).toBeUndefined()
	})

	it('reads hourly buckets', () => {
		const query: StatsQuery = {
			from: new Date('2026-12-01T10:00:00Z'),
			granularity: 'hour',
			to: new Date('2026-12-01T13:00:00Z'),
		}
		const stats = mapStatsResponse(query, {
			c0: [],
			s0: [{ dimensions: { datetimeHour: '2026-12-01T11:00:00Z' }, sum: { minutesViewed: 2 } }],
		})
		expect(stats.series.map((p) => p.watchTimeSeconds)).toStrictEqual([0, 120, 0])
		expect(stats.countries).toStrictEqual([])
	})
})

describe('analyticsError', () => {
	it('explains missing Account Analytics permission (GraphQL answers HTTP 200)', () => {
		const err = analyticsError(
			[{ extensions: { code: 'authz' }, message: 'not authorized for that account', path: null }],
			200,
		)
		expect(err.status).toBe(403)
		expect(err.message).toMatch(/Account Analytics: Read/u)
		expect(err.message).toMatch(/analyticsToken/u)
	})

	it('treats a rejected token the same way, and passes other errors on', () => {
		expect(analyticsError([{ message: 'Authentication failed (status: 400)' }], 400).status).toBe(
			403,
		)
		expect(
			analyticsError([{ message: 'rate limiter budget depleted, try again after 5 minutes' }], 200)
				.status,
		).toBe(429)
		const quota = analyticsError(
			[{ extensions: { code: 'quota' }, message: 'cannot request data older than 13w1d' }],
			200,
		)
		expect(quota.status).toBe(400)
		expect(quota.message).toMatch(/older than/u)
	})
})

describe('StreamAnalytics', () => {
	it('posts the query with the analytics token and throws GraphQL errors', async () => {
		const fetchMock = vi.fn<typeof fetch>(async () =>
			Response.json({
				data: null,
				errors: [
					{ extensions: { code: 'authz' }, message: 'not authorized for that account', path: null },
				],
			}),
		)
		const analytics = new StreamAnalytics({
			accountId: 'acc',
			fetch: fetchMock,
			token: 'analytics',
			url: 'https://x/graphql',
		})
		await expect(analytics.stats(q('2026-11-01', '2026-11-04'), 'v1')).rejects.toMatchObject({
			status: 403,
		})
		const [url, init] = defined(fetchMock.mock.calls[0])
		expect(url).toBe('https://x/graphql')
		expect(headersOf(init).Authorization).toBe('Bearer analytics')
		expect(jsonBodyOf(init).variables.uid).toBe('v1')
	})

	it('is wired into the provider: analyticsToken falls back to apiToken, URL from apiBaseUrl', async () => {
		const calls: [string, string][] = []
		const fetchMock: typeof fetch = async (url, init) => {
			calls.push([requestUrl(url), defined(headersOf(init).Authorization)])
			return Response.json({ data: { viewer: { accounts: [{ c0: [], s0: [] }] } }, errors: null })
		}
		const query = q('2026-11-01', '2026-11-02')
		await cloudflareStream({
			accountId: 'acc',
			apiBaseUrl: 'http://fake/client/v4',
			apiToken: 'stream',
			fetch: fetchMock,
		}).stats.video({ assetId: 'v' }, query)
		const { stats } = cloudflareStream({
			accountId: 'acc',
			analyticsToken: 'an',
			apiToken: 'stream',
			fetch: fetchMock,
		})
		await defined(stats.library?.(query), 'stats.library')
		expect(calls).toStrictEqual([
			['http://fake/client/v4/graphql', 'Bearer stream'],
			['https://api.cloudflare.com/client/v4/graphql', 'Bearer an'],
		])
	})

	it('reads analyticsToken from CLOUDFLARE_STREAM_ANALYTICS_TOKEN', () => {
		expect(
			cloudflareOptionsFromEnv({
				CLOUDFLARE_ACCOUNT_ID: 'a',
				CLOUDFLARE_STREAM_ANALYTICS_TOKEN: 'an',
				CLOUDFLARE_STREAM_API_TOKEN: 't',
			}),
		).toStrictEqual({
			accountId: 'a',
			analyticsToken: 'an',
			apiToken: 't',
		})
	})
})
