/**
 * @description Viewing stats through the core: endpoints, access, caching and capability checks
 * (stub provider).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { getVideo } from '../../src/index.js'
import { setupTestPayload, SLUG } from '../helpers/payload.js'
import type { TestContext } from '../helpers/payload.js'
import { StubProvider } from '../helpers/stubProvider.js'

let ctx: TestContext
let stub: StubProvider

beforeAll(async () => {
	stub = new StubProvider({ stats: true })
	ctx = await setupTestPayload({ extraProviders: [stub] })
})

afterAll(async () => {
	await ctx?.cleanup()
})

const stubVideo = async () => {
	const res = await ctx.api('POST', `/${SLUG}/upload`, {
		as: 'editor',
		body: { provider: 'stub', size: 10, title: 'stats' },
	})
	const body = (await res.json()) as { id: number | string; upload: { ref: { uploadId?: string } } }
	const assetId = stub.completeUpload(body.upload.ref.uploadId!)
	stub.setStatus(assetId, 'ready')
	await ctx.api('POST', `/${SLUG}/${body.id}/sync`, { as: 'editor' })
	return { assetId, id: body.id }
}

describe('viewing stats', () => {
	it('returns a video’s stats in the neutral shape, for editors', async () => {
		const { assetId, id } = await stubVideo()
		const res = await ctx.api('GET', `/${SLUG}/${id}/stats?range=7d`, { as: 'editor' })
		expect(res.status).toBe(200)
		const body = (await res.json()) as Record<string, any>
		expect(body).toMatchObject({
			cached: false,
			clamped: false,
			granularity: 'day',
			provider: 'stub',
			totals: { views: 7, watchTimeSeconds: 420 },
		})
		expect(body.series).toHaveLength(7)
		expect(body.definitions.views).toBe('Stub views')
		expect(stub.calls).toContain(`stats:${assetId}`)
	})

	it('caches results per video and range, and `refresh` skips the cache', async () => {
		const { assetId, id } = await stubVideo()
		const count = () => stub.calls.filter((c) => c === `stats:${assetId}`).length
		await ctx.api('GET', `/${SLUG}/${id}/stats?range=30d`, { as: 'editor' })
		const second = (await (
			await ctx.api('GET', `/${SLUG}/${id}/stats?range=30d`, { as: 'editor' })
		).json()) as { cached: boolean }
		expect(second.cached).toBe(true)
		expect(count()).toBe(1)
		await ctx.api('GET', `/${SLUG}/${id}/stats?range=7d`, { as: 'editor' })
		expect(count()).toBe(2)
		await ctx.api('GET', `/${SLUG}/${id}/stats?range=30d&refresh=true`, { as: 'editor' })
		expect(count()).toBe(3)
	})

	it('clamps ranges to the provider’s history', async () => {
		const { id } = await stubVideo()
		const body = (await (
			await ctx.api('GET', `/${SLUG}/${id}/stats?range=90d`, { as: 'editor' })
		).json()) as { clamped: boolean; series: unknown[] }
		expect(body.clamped).toBe(true)
		expect(body.series.length).toBeLessThanOrEqual(31)
	})

	it('needs update access by default, and validates the query', async () => {
		const { id } = await stubVideo()
		// Reads are public in these tests; updating is not.
		expect((await ctx.api('GET', `/${SLUG}/${id}/stats`)).status).toBe(403)
		expect((await ctx.api('GET', `/${SLUG}/${id}/stats`, { as: 'viewer' })).status).toBe(403)
		expect((await ctx.api('GET', `/${SLUG}/${id}/stats?range=1y`, { as: 'editor' })).status).toBe(
			400,
		)
		expect(
			(await ctx.api('GET', `/${SLUG}/${id}/stats?granularity=hour`, { as: 'editor' })).status,
		).toBe(400)
	})

	it('answers 501 for providers without stats', async () => {
		const res = await ctx.api('POST', `/${SLUG}/upload`, {
			as: 'editor',
			body: { size: 10, title: 'no stats' },
		})
		const { id } = (await res.json()) as { id: number | string }
		// The test provider's video has no asset until its upload completes; give it one directly (one the
		// Fake knows, so providers with stats answer for it).
		const { assetId, playbackId } = ctx.fake.addAsset({ status: 'ready' })
		const data = { assetId, ...(playbackId ? { playbackId } : {}), status: 'ready' }
		await ctx.payload.update({
			id,
			collection: SLUG,
			context: { videoSkipSync: true },
			data: data as never,
			overrideAccess: true,
		})
		const caps = getVideo(ctx.payload).providers.get(ctx.providerId).capabilities
		const status = (await ctx.api('GET', `/${SLUG}/${id}/stats`, { as: 'editor' })).status
		expect(status).toBe(caps.stats ? 200 : 501)
	})

	it('returns library stats for unrestricted editors, by provider', async () => {
		const res = await ctx.api('GET', `/${SLUG}/stats/library?provider=stub&range=7d`, {
			as: 'admin',
		})
		expect(res.status).toBe(200)
		await expect(res.json()).resolves.toMatchObject({ provider: 'stub', totals: { views: 7 } })
		expect(
			(await ctx.api('GET', `/${SLUG}/stats/library?provider=stub`, { as: 'viewer' })).status,
		).toBe(403)
	})

	it('is available from server code', async () => {
		const { id } = await stubVideo()
		const stats = await getVideo(ctx.payload).stats(id, { range: '7d' })
		expect(stats).toMatchObject({ provider: 'stub', totals: { views: 7 } })
		const library = await getVideo(ctx.payload).libraryStats({ provider: 'stub', range: '7d' })
		expect(library.series).toHaveLength(7)
	})
})
