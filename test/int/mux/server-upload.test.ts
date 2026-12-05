/**
 * @description Mux server uploads (through a direct upload, with chunk retries) and imports by URL.
 * Assets become ready on their own here (the fake's `autoProcess`).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { getVideo } from '../../../src/index.js'
import { SLUG, waitFor } from '../../helpers/payload.js'
import { cleanup, json } from '../_helpers.js'
import type { DocResponse } from '../_helpers.js'
import { muxAsset, setupMux } from './_shared.js'
import type { MuxContext } from './_shared.js'

let ctx: MuxContext

beforeAll(async () => {
	ctx = await setupMux({ autoProcess: true })
})

beforeEach(() => {
	ctx.fake.setWebhook(null)
})

afterAll(async () => {
	await cleanup(ctx)
})

/** @description Whether a fake request is a chunk sent to an upload URL. */
const isChunk = (r: { method: string; path: string }) =>
	r.method === 'PUT' && r.path.startsWith('/upload/')

const syncedStatus = async (id: number | string) => {
	const doc = await getVideo(ctx.payload).sync(id)
	return doc.status
}

describe('server uploads and imports', () => {
	it('uploads a file from the server through a direct upload and waits for the asset', async () => {
		const doc = await getVideo(ctx.payload).uploadFile({
			data: { meta: { source: 'script' } },
			file: new Uint8Array(1234),
			filename: 'server.mp4',
		})
		expect(doc).toMatchObject({ provider: 'mux', status: 'processing', title: 'server' })
		const asset = muxAsset(ctx.fake, doc.assetId)
		expect(asset).toMatchObject({ meta: { title: 'server' }, passthrough: '{"source":"script"}' })
		expect(ctx.fake.uploads.get(String(asset.upload_id))).toMatchObject({
			cors_origin: '*',
			received: 1234,
		})
	})

	describe('failed chunks', () => {
		let delay: unknown
		let chunkSize: number
		beforeAll(() => {
			// The client's backoff is private; shorten it so retries don't slow the suite down.
			delay = Reflect.get(ctx.provider.client, 'retryBaseDelayMs')
			chunkSize = ctx.provider.options.upload.chunkSize
			Reflect.set(ctx.provider.client, 'retryBaseDelayMs', 1)
			ctx.provider.options.upload.chunkSize = 256 * 1024
		})

		afterAll(() => {
			Reflect.set(ctx.provider.client, 'retryBaseDelayMs', delay)
			ctx.provider.options.upload.chunkSize = chunkSize
		})

		it('resends a chunk after a dropped connection or a 5xx, and the upload completes', async () => {
			const before = ctx.fake.requests.length
			ctx.fake.failUploadRequests('disconnect', 503)
			const doc = await getVideo(ctx.payload).uploadFile({
				file: new Uint8Array(600 * 1024),
				filename: 'flaky.mp4',
			})
			const asset = muxAsset(ctx.fake, doc.assetId)
			expect(ctx.fake.uploads.get(String(asset.upload_id))).toMatchObject({
				received: 600 * 1024,
				status: 'asset_created',
			})
			// 3 chunks, the first one sent three times.
			expect(ctx.fake.requests.slice(before).filter((r) => isChunk(r))).toHaveLength(5)
		})

		it('gives up after a few attempts with a clear error', async () => {
			ctx.fake.failUploadRequests(502, 502, 502, 502)
			await expect(
				getVideo(ctx.payload).uploadFile({ file: new Uint8Array(1234), filename: 'down.mp4' }),
			).rejects.toThrow(
				/Mux upload failed \(HTTP 502\) sending the file \(1234 bytes\) after 4 attempts/u,
			)
		})
	})

	it("imports from a URL with the provider's playback policy (signedPlayback setting)", async () => {
		const { options } = ctx.provider
		options.signedPlayback = true
		try {
			const res = await ctx.api('POST', `/${SLUG}/import`, {
				as: 'editor',
				body: { url: 'https://example.com/a.mp4' },
			})
			const { doc } = await json<DocResponse>(res)
			expect(doc).toMatchObject({ signedPlayback: true, status: 'processing', title: 'a' })
			const policies = muxAsset(ctx.fake, doc.assetId).playback_ids?.map((p) => p.policy)
			expect(policies).toStrictEqual(['signed'])
			await waitFor(async () => (await syncedStatus(doc.id)) === 'ready')
		} finally {
			options.signedPlayback = undefined
		}
	})
})
