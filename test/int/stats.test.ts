import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import type { ProviderCapabilities } from '../../src/core/provider.js'
import type { VideoStats } from '../../src/core/stats.js'
import { getVideo } from '../../src/index.js'
/**
 * @description Viewing stats through the core: endpoints, access, caching and capability checks
 * (stub provider).
 */
import { defined } from '../helpers/defined.js'
import { setupTestPayload, SLUG } from '../helpers/payload.js'
import type { TestContext } from '../helpers/payload.js'
import { StubProvider } from '../helpers/stubProvider.js'
import { untyped } from '../helpers/typed.js'
import { cleanup, json, jsonOf, statusOf } from './_helpers.js'
import type { UploadResponse } from './_helpers.js'

type StatsResponse = VideoStats & { cached: boolean; clamped: boolean; provider: string }

/** @description Document data for a fake asset: its id, plus its playback id when it has one. */
const assetData = ({ assetId, playbackId }: { assetId: string; playbackId?: string }) => ({
	assetId,
	...(playbackId === undefined ? {} : { playbackId }),
	status: 'ready',
})

/** @description What the stats endpoint answers for a provider: 200 with stats, 501 without. */
const statsStatus = (caps: ProviderCapabilities): number =>
	caps.stats === undefined || caps.stats === false ? 501 : 200

let ctx: TestContext
let stub: StubProvider

beforeAll(async () => {
	stub = new StubProvider({ stats: true })
	ctx = await setupTestPayload({ extraProviders: [stub] })
})

afterAll(async () => {
	await cleanup(ctx)
})

const stubVideo = async () => {
	const res = await ctx.api('POST', `/${SLUG}/upload`, {
		as: 'editor',
		body: { provider: 'stub', size: 10, title: 'stats' },
	})
	const body = await json<UploadResponse>(res)
	const assetId = stub.completeUpload(defined(body.upload.ref.uploadId, 'the upload id'))
	stub.setStatus(assetId, 'ready')
	await ctx.api('POST', `/${SLUG}/${body.id}/sync`, { as: 'editor' })
	return { assetId, id: body.id }
}

describe('viewing stats', () => {
	it('returns a video’s stats in the neutral shape, for editors', async () => {
		const { assetId, id } = await stubVideo()
		const res = await ctx.api('GET', `/${SLUG}/${id}/stats?range=7d`, { as: 'editor' })
		expect(res.status).toBe(200)
		const body = await json<StatsResponse>(res)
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
		const second = await jsonOf<StatsResponse>(
			ctx.api('GET', `/${SLUG}/${id}/stats?range=30d`, { as: 'editor' }),
		)
		expect(second.cached).toBe(true)
		expect(count()).toBe(1)
		await ctx.api('GET', `/${SLUG}/${id}/stats?range=7d`, { as: 'editor' })
		expect(count()).toBe(2)
		await ctx.api('GET', `/${SLUG}/${id}/stats?range=30d&refresh=true`, { as: 'editor' })
		expect(count()).toBe(3)
	})

	it('clamps ranges to the provider’s history', async () => {
		const { id } = await stubVideo()
		const body = await jsonOf<StatsResponse>(
			ctx.api('GET', `/${SLUG}/${id}/stats?range=90d`, { as: 'editor' }),
		)
		expect(body.clamped).toBe(true)
		expect(body.series.length).toBeLessThanOrEqual(31)
	})

	it('needs update access by default, and validates the query', async () => {
		const { id } = await stubVideo()
		// Reads are public in these tests; updating is not.
		await expect(statusOf(ctx.api('GET', `/${SLUG}/${id}/stats`))).resolves.toBe(403)
		await expect(statusOf(ctx.api('GET', `/${SLUG}/${id}/stats`, { as: 'viewer' }))).resolves.toBe(
			403,
		)
		await expect(
			statusOf(ctx.api('GET', `/${SLUG}/${id}/stats?range=1y`, { as: 'editor' })),
		).resolves.toBe(400)
		await expect(
			statusOf(ctx.api('GET', `/${SLUG}/${id}/stats?granularity=hour`, { as: 'editor' })),
		).resolves.toBe(400)
	})

	it('answers 501 for providers without stats', async () => {
		const res = await ctx.api('POST', `/${SLUG}/upload`, {
			as: 'editor',
			body: { size: 10, title: 'no stats' },
		})
		const { id } = await json<UploadResponse>(res)
		// The test provider's video has no asset until its upload completes; give it one directly (one the
		// fake knows, so providers with stats answer for it).
		const asset = ctx.fake.addAsset({ status: 'ready' })
		await ctx.payload.update({
			id,
			collection: SLUG,
			context: { videoSkipSync: true },
			data: untyped(assetData(asset)),
			overrideAccess: true,
		})
		const caps = getVideo(ctx.payload).providers.get(ctx.providerId).capabilities
		await expect(statusOf(ctx.api('GET', `/${SLUG}/${id}/stats`, { as: 'editor' }))).resolves.toBe(
			statsStatus(caps),
		)
	})

	it('returns library stats for unrestricted editors, by provider', async () => {
		const res = await ctx.api('GET', `/${SLUG}/stats/library?provider=stub&range=7d`, {
			as: 'admin',
		})
		expect(res.status).toBe(200)
		await expect(res.json()).resolves.toMatchObject({ provider: 'stub', totals: { views: 7 } })
		await expect(
			statusOf(ctx.api('GET', `/${SLUG}/stats/library?provider=stub`, { as: 'viewer' })),
		).resolves.toBe(403)
	})

	it('is available from server code', async () => {
		const { id } = await stubVideo()
		const stats = await getVideo(ctx.payload).stats(id, { range: '7d' })
		expect(stats).toMatchObject({ provider: 'stub', totals: { views: 7 } })
		const library = await getVideo(ctx.payload).libraryStats({ provider: 'stub', range: '7d' })
		expect(library.series).toHaveLength(7)
	})
})
