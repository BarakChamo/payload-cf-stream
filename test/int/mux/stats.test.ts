/** @description Mux viewing stats through the plugin's endpoints, against the fake's Mux Data API. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { getVideo } from '../../../src/index.js'
import { FAKE_MUX_DATA } from '../../../src/testing/mux.js'
import { createVideoDoc, setupMuxPayload, SLUG } from '../../helpers/payload.js'
import { cleanup, json } from '../_helpers.js'

let ctx: Awaited<ReturnType<typeof setupMuxPayload>>

beforeAll(async () => {
	ctx = await setupMuxPayload()
})

afterAll(async () => {
	await cleanup(ctx)
})

const HOURS = 7 * 24
const MS = FAKE_MUX_DATA.playingTimeMsPerView

interface MuxStats {
	countries: { country: string; views: number; watchTimeSeconds: number }[]
	definitions: Record<string, string>
	errors?: { message: string }[]
	provider: string
	retention?: number[]
	series: { t: string; views: number; watchTimeSeconds: number }[]
	totals: Record<string, number>
}

const stats = async (path: string, as: 'admin' | 'editor' = 'editor') => {
	const res = await ctx.api('GET', `/${SLUG}${path}`, { as })
	return { body: await json<MuxStats>(res), status: res.status }
}

describe('Mux viewing stats', () => {
	it('declares what Mux Data reports', () => {
		expect(getVideo(ctx.payload).providers.get('mux').capabilities.stats).toStrictEqual({
			granularities: ['day', 'hour'],
			historyDays: 100,
			library: true,
			metrics: ['countries', 'retention', 'uniqueViewers', 'views', 'watchTime'],
		})
	})

	it('returns a video’s views, playing time, unique viewers, countries and retention', async () => {
		const { assetId, doc } = await createVideoDoc(ctx)
		const { body, status } = await stats(`/${doc.id}/stats?range=7d`)
		expect(status).toBe(200)
		expect(body).toMatchObject({
			cached: false,
			clamped: false,
			granularity: 'day',
			provider: 'mux',
			totals: { uniqueViewers: 7, views: HOURS, watchTimeSeconds: (HOURS * MS) / 1000 },
		})
		expect(body.series).toHaveLength(7)
		expect(body.series.map((p) => [p.views, p.watchTimeSeconds])).toStrictEqual(
			Array.from({ length: 7 }, () => [24, (24 * MS) / 1000]),
		)
		expect(body.countries).toStrictEqual([
			{ country: 'US', views: (HOURS * 2) / 3, watchTimeSeconds: (((HOURS * 2) / 3) * MS) / 1000 },
			{ country: 'GB', views: HOURS / 3, watchTimeSeconds: ((HOURS / 3) * MS) / 1000 },
		])
		expect(body.retention).toHaveLength(10)
		expect(body.retention?.[0]).toBe(1)
		expect(body.retention?.[9]).toBeCloseTo(0.6)
		expect(body.definitions.views).toMatch(/Mux Data SDK/u)

		const calls = ctx.fake.requests.filter((r) => r.path.startsWith('/data/v1/'))
		expect(calls).toHaveLength(5)
		expect(
			calls.slice(0, 4).every((r) => r.path.includes(encodeURIComponent(`asset_id:${assetId}`))),
		).toBe(true)
	})

	it('reports by hour', async () => {
		const { doc } = await createVideoDoc(ctx)
		const { body } = await stats(`/${doc.id}/stats?range=7d&granularity=hour`)
		expect(body.series).toHaveLength(HOURS)
		expect(body.series[0]).toMatchObject({ views: 1, watchTimeSeconds: MS / 1000 })
		expect(body.totals.views).toBe(HOURS)
	})

	it('returns library totals over every asset', async () => {
		await createVideoDoc(ctx)
		const { body, status } = await stats(
			'/stats/library?provider=mux&range=7d&refresh=true',
			'admin',
		)
		expect(status).toBe(200)
		expect(body.totals.views).toBe(HOURS * ctx.fake.assets.size)
		expect(body).not.toHaveProperty('retention')
	})

	it('says the token needs Mux Data access when Mux refuses', async () => {
		const { doc } = await createVideoDoc(ctx)
		ctx.fake.setDataAccess(false)
		try {
			const { body, status } = await stats(`/${doc.id}/stats?range=7d&refresh=true`)
			expect(status).toBe(502)
			expect(body.provider).toBe('mux')
			expect(body.errors?.[0]?.message).toMatch(/"Mux Data" read permission/u)
			expect(body.errors?.[0]?.message).toMatch(/cannot be added to an existing token/u)
		} finally {
			ctx.fake.setDataAccess(true)
		}
	})
})
