import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { ChunkedUpload } from '../../../src/components/chunkedUpload.js'
import { getVideo } from '../../../src/index.js'
/**
 * @description Mux direct uploads: uploads become assets through manual sync and syncPending; the
 * uploadId link; a real chunked upload. Webhooks are in webhook.test.ts, server uploads and imports
 * in server-upload.test.ts.
 */
import { defined } from '../../helpers/defined.js'
import { SLUG } from '../../helpers/payload.js'
import { cleanup, json, readDoc } from '../_helpers.js'
import type { DocResponse } from '../_helpers.js'
import { muxAsset, setupMux, upload as createUpload } from './_shared.js'
import type { MuxContext } from './_shared.js'

let ctx: MuxContext

beforeAll(async () => {
	ctx = await setupMux({ autoProcess: false })
})

beforeEach(() => {
	ctx.fake.setWebhook(null)
})

afterAll(async () => {
	await cleanup(ctx)
})

const upload = async (body: object = {}, headers: Record<string, string> = {}) =>
	createUpload(ctx, body, headers)

describe('direct uploads', () => {
	it('returns a put-chunked upload locked to the browser origin, and a document waiting on the upload id', async () => {
		const body = await upload({}, { origin: 'https://cms.example.com' })
		expect(body.assetId).toBeUndefined()
		expect(body.upload).toMatchObject({
			chunkSize: 16 * 1024 * 1024,
			protocol: 'put-chunked',
		})
		expect(body.upload.ref.uploadId).toBeTypeOf('string')
		expect(ctx.fake.uploads.get(body.upload.ref.uploadId)).toMatchObject({
			cors_origin: 'https://cms.example.com',
			new_asset_settings: { meta: { title: 'Clip' }, playback_policies: ['public'] },
		})
		await expect(readDoc(ctx, body.id)).resolves.toMatchObject({
			assetId: null,
			playbackId: null,
			status: 'waiting',
			uploadId: body.upload.ref.uploadId,
		})
	})

	it('accepts a real chunked upload (Content-Range, 308s, 256 KiB chunks)', async () => {
		const body = await upload({ size: 600 * 1024 })
		const file = new Blob([new Uint8Array(600 * 1024)])
		const progress: number[] = []
		await new ChunkedUpload({
			chunkSize: 256 * 1024,
			file,
			onProgress: (loaded) => {
				progress.push(loaded)
			},
			url: body.upload.url,
		}).start()
		expect(progress).toStrictEqual([256 * 1024, 512 * 1024, 600 * 1024])
		expect(ctx.fake.uploads.get(body.upload.ref.uploadId)).toMatchObject({
			received: 600 * 1024,
			status: 'asset_created',
		})

		// Chunks that are not a multiple of 256 KiB are refused (except the last).
		const bad = await upload({ size: 600 * 1024 })
		await expect(
			new ChunkedUpload({ chunkSize: 100_000, file, url: bad.upload.url }).start(),
		).rejects.toThrow(/HTTP 400/u)
	})

	it('links the asset through sync once the file has arrived', async () => {
		const body = await upload()
		const { assetId } = ctx.fake.simulateUpload(body.upload.ref)
		const res = await ctx.api('POST', `/${SLUG}/${body.id}/sync`, { as: 'editor' })
		const { doc } = await json<DocResponse>(res)
		expect(doc).toMatchObject({ assetId, status: 'processing', uploadId: body.upload.ref.uploadId })
		const playbackId = defined(muxAsset(ctx.fake, assetId).playback_ids?.[0], 'playback id').id
		expect(doc.playbackId).toBe(playbackId)

		ctx.fake.setStatus(assetId, 'ready')
		await expect(getVideo(ctx.payload).syncPending()).resolves.toMatchObject({ failed: 0 })
		await expect(readDoc(ctx, body.id)).resolves.toMatchObject({
			duration: 5,
			height: 720,
			readyToStream: true,
			status: 'ready',
			width: 1280,
		})
	})

	it('records uploads that expired or were cancelled', async () => {
		const body = await upload()
		ctx.fake.failUpload(body.upload.ref.uploadId, 'timed_out')
		await getVideo(ctx.payload).syncPending()
		await expect(readDoc(ctx, body.id)).resolves.toMatchObject({
			error: { code: 'upload_timed_out' },
			status: 'error',
		})
	})

	it('cancels the upload when the document is deleted before the file arrives', async () => {
		const body = await upload()
		const res = await ctx.api('DELETE', `/${SLUG}/${body.id}`, { as: 'admin' })
		expect(res.status).toBe(200)
		expect(ctx.fake.uploads.get(body.upload.ref.uploadId)?.status).toBe('cancelled')
	})
})
