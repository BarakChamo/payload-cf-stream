import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import type { VideoStats } from '../../../src/core/stats.js'
import { FAKE_BUNNY_WATCH_SECONDS } from '../../../src/testing/bunny.js'
/**
 * @description Bunny viewing stats through the plugin's endpoints, against the fake's deterministic
 * statistics.
 */
import { defined } from '../../helpers/defined.js'
import { createVideoDoc, setupBunnyPayload, SLUG } from '../../helpers/payload.js'
import { cleanup, json } from '../_helpers.js'

let ctx: Awaited<ReturnType<typeof setupBunnyPayload>>

beforeAll(async () => {
	ctx = await setupBunnyPayload()
})

afterAll(async () => {
	await cleanup(ctx)
})

type Body = VideoStats & { clamped?: boolean; provider: string }
const get = async (path: string) => {
	const res = await ctx.api('GET', path, { as: 'admin' })
	return { body: await json<Body>(res), status: res.status }
}
const statsCalls = () => ctx.fake.requests.filter((r) => r.path.includes('/statistics'))
/** @description The query of the last statistics request the fake received. */
const lastStatsQuery = () =>
	new URL(defined(statsCalls().at(-1), 'a statistics request').path, 'http://x').searchParams

describe('Bunny viewing stats', () => {
	it('maps a video’s views, watch time (seconds), countries and heatmap', async () => {
		const { assetId, doc } = await createVideoDoc(ctx)
		const { body, status } = await get(`/${SLUG}/${doc.id}/stats?range=7d`)
		expect(status).toBe(200)
		// One view an hour in the fake: 24 a day, over 7 whole days.
		expect(body).toMatchObject({
			granularity: 'day',
			provider: 'bunny',
			totals: { views: 168, watchTimeSeconds: 168 * FAKE_BUNNY_WATCH_SECONDS },
		})
		expect(body.totals.uniqueViewers).toBeUndefined()
		expect(body.series).toHaveLength(7)
		expect(body.series[0]).toStrictEqual({
			t: body.from,
			views: 24,
			watchTimeSeconds: 24 * FAKE_BUNNY_WATCH_SECONDS,
		})
		expect(defined(body.countries, 'countries').map((c) => c.country)).toStrictEqual(['US', 'DE'])
		expect(body.retention).toStrictEqual([1, 0.9, 0.8, 0.7, 0.6, 0.5, 0.4, 0.3, 0.2, 0.1])
		expect(body.definitions.views).toMatch(/playback starts/iu)

		// One day past the range is asked for (Bunny's `dateTo` is an inclusive day) and dropped.
		const query = lastStatsQuery()
		expect(query.get('videoGuid')).toBe(assetId)
		expect(query.get('hourly')).toBe('false')
		expect(query.get('dateFrom')).toBe(body.from.replace('.000Z', 'Z'))
		const dateTo = new Date(defined(query.get('dateTo'), 'dateTo'))
		expect(dateTo.getTime()).toBe(new Date(body.to).getTime() - 1000)
	})

	it('reports by hour, keeping only the hours in range', async () => {
		const { doc } = await createVideoDoc(ctx)
		const to = new Date(Date.UTC(2026, 10, 3, 12))
		const from = new Date(to.getTime() - 5 * 3_600_000)
		const { body } = await get(
			`/${SLUG}/${doc.id}/stats?granularity=hour&from=${from.toISOString()}&to=${to.toISOString()}`,
		)
		expect(body.series.map((p) => p.t)).toStrictEqual(
			Array.from({ length: 5 }, (_, i) => new Date(from.getTime() + i * 3_600_000).toISOString()),
		)
		expect(body.totals).toStrictEqual({ views: 5, watchTimeSeconds: 5 * FAKE_BUNNY_WATCH_SECONDS })
		expect(lastStatsQuery().get('hourly')).toBe('true')
	})

	it('leaves retention out when Bunny has no heatmap', async () => {
		ctx.fake.library.heatmap = false
		try {
			const { doc } = await createVideoDoc(ctx)
			const { body, status } = await get(`/${SLUG}/${doc.id}/stats?range=7d`)
			expect(status).toBe(200)
			expect(body).not.toHaveProperty('retention')
		} finally {
			ctx.fake.library.heatmap = true
		}
	})

	it('returns library totals across every finished video', async () => {
		await createVideoDoc(ctx)
		const finished = [...ctx.fake.videos.values()].filter((v) => v.status === 4).length
		const { body, status } = await get(`/${SLUG}/stats/library?provider=bunny&range=7d`)
		expect(status).toBe(200)
		expect(body.totals.views).toBe(finished * 168)
		expect(body).not.toHaveProperty('retention')
		expect(lastStatsQuery().has('videoGuid')).toBe(false)
	})

	it('clamps ranges to a year of history', async () => {
		const { doc } = await createVideoDoc(ctx)
		const { body, status } = await get(
			`/${SLUG}/${doc.id}/stats?from=2000-01-01&to=${new Date().toISOString()}`,
		)
		expect(status).toBe(200)
		expect(body.clamped).toBe(true)
		expect(body.series.length).toBeLessThanOrEqual(366)
	})
})
