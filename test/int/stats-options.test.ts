import { afterAll, beforeAll, describe, expect, it } from 'vitest'

/** @description Stats settings: a default range, no caching, and stats limited to some providers. */
import { defined } from '../helpers/defined.js'
import { setupTestPayload, SLUG, testProvider } from '../helpers/payload.js'
import type { TestContext } from '../helpers/payload.js'
import { StubProvider } from '../helpers/stubProvider.js'
import { cleanup, json, firstError } from './_helpers.js'
import type { ErrorResponse, UploadResponse } from './_helpers.js'

let ctx: TestContext
const served = new StubProvider({ id: 'served', stats: true })
const hidden = new StubProvider({ id: 'hidden', stats: true })

beforeAll(async () => {
	ctx = await setupTestPayload({
		extraProviders: [served, hidden],
		pluginOptions: {
			stats: { cacheSeconds: 0, defaultRange: '7d', providers: [testProvider(), 'served'] },
		},
	})
})

afterAll(async () => {
	await cleanup(ctx)
})

const videoOn = async (stub: StubProvider) => {
	const res = await ctx.api('POST', `/${SLUG}/upload`, {
		as: 'editor',
		body: { provider: stub.id, size: 10, title: stub.id },
	})
	const body = await json<UploadResponse>(res)
	const assetId = stub.completeUpload(defined(body.upload.ref.uploadId, 'the upload id'))
	stub.setStatus(assetId, 'ready')
	await ctx.api('POST', `/${SLUG}/${body.id}/sync`, { as: 'editor' })
	return { assetId, id: body.id }
}

describe('stats options', () => {
	it('use the default range and skip the cache when cacheSeconds is 0', async () => {
		const { assetId, id } = await videoOn(served)
		const first = await json<{ cached: boolean; series: unknown[] }>(
			await ctx.api('GET', `/${SLUG}/${id}/stats`, { as: 'editor' }),
		)
		expect(first.series).toHaveLength(7)
		const second = await json<{ cached: boolean }>(
			await ctx.api('GET', `/${SLUG}/${id}/stats`, { as: 'editor' }),
		)
		expect(second.cached).toBe(false)
		expect(served.calls.filter((c) => c === `stats:${assetId}`)).toHaveLength(2)
	})

	it('serve no stats for providers left out of `stats.providers`', async () => {
		const { id } = await videoOn(hidden)
		const res = await ctx.api('GET', `/${SLUG}/${id}/stats`, { as: 'editor' })
		expect(res.status).toBe(404)
		expect(firstError(await json<ErrorResponse>(res))).toMatch(/turned off for Stub \(hidden\)/u)
		const library = await ctx.api('GET', `/${SLUG}/stats/library?provider=hidden`, { as: 'admin' })
		expect(library.status).toBe(404)
		expect(hidden.calls.some((c) => c.startsWith('stats:'))).toBe(false)
	})
})
