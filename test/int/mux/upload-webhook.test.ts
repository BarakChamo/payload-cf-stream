/**
 * @description Mux creates an asset only once the file has arrived: uploads → assets through webhooks, manual
 * sync and syncPending; the uploadId link; a real chunked upload; server uploads and imports.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { ChunkedUpload } from '../../../src/components/chunkedUpload.js'
import { getVideo } from '../../../src/index.js'
import { getDoc, setupMuxPayload, SLUG, waitFor } from '../../helpers/payload.js'

const SECRET = 'mux-whsec'
let ctx: Awaited<ReturnType<typeof setupMuxPayload>>

beforeAll(async () => {
	ctx = await setupMuxPayload({
		fakeOptions: { autoProcess: false },
		providerOptions: (fake) => fake.webhookOptions(SECRET),
	})
})

afterAll(async () => {
	await ctx?.cleanup()
})
beforeEach(() => {
	ctx.fake.setWebhook(null)
})

interface UploadBody {
	assetId?: string
	id: number | string
	upload: { chunkSize: number; protocol: string; ref: { uploadId: string }; url: string }
}

const upload = async (body: object = {}, headers: Record<string, string> = {}) => {
	const res = await ctx.api('POST', `/${SLUG}/upload`, {
		as: 'editor',
		body: { size: 10, title: 'Clip', ...body },
		headers,
	})
	expect(res.status).toBe(201)
	return (await res.json()) as UploadBody
}

const postWebhook = async ({ body, headers }: { body: string; headers: Record<string, string> }) =>
	ctx.api('POST', `/${SLUG}/webhook/mux`, { body, headers })

describe('direct uploads', () => {
	it('returns a put-chunked upload locked to the browser origin, and a document waiting on the upload id', async () => {
		const body = await upload({}, { origin: 'https://cms.example.com' })
		expect(body.assetId).toBeUndefined()
		expect(body.upload).toMatchObject({
			chunkSize: 16 * 1024 * 1024,
			protocol: 'put-chunked',
			ref: { uploadId: expect.any(String) },
		})
		expect(ctx.fake.uploads.get(body.upload.ref.uploadId)).toMatchObject({
			cors_origin: 'https://cms.example.com',
			new_asset_settings: { meta: { title: 'Clip' }, playback_policies: ['public'] },
		})
		await expect(getDoc(ctx, body.id)).resolves.toMatchObject({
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
			onProgress: (loaded) => progress.push(loaded),
			url: body.upload.url,
		}).start()
		expect(progress).toEqual([256 * 1024, 512 * 1024, 600 * 1024])
		expect(ctx.fake.uploads.get(body.upload.ref.uploadId)).toMatchObject({
			received: 600 * 1024,
			status: 'asset_created',
		})

		// Chunks that are not a multiple of 256 KiB are refused (except the last).
		const bad = await upload({ size: 600 * 1024 })
		await expect(
			new ChunkedUpload({ chunkSize: 100_000, file, url: bad.upload.url }).start(),
		).rejects.toThrow(/HTTP 400/)
	})

	it('links the asset through sync once the file has arrived', async () => {
		const body = await upload()
		const { assetId } = ctx.fake.simulateUpload(body.upload.ref)
		const res = await ctx.api('POST', `/${SLUG}/${body.id}/sync`, { as: 'editor' })
		const { doc } = (await res.json()) as { doc: Record<string, any> }
		expect(doc).toMatchObject({ assetId, status: 'processing', uploadId: body.upload.ref.uploadId })
		expect(doc.playbackId).toBe(ctx.fake.assets.get(assetId)!.playback_ids![0]!.id)

		ctx.fake.setStatus(assetId, 'ready')
		await expect(getVideo(ctx.payload).syncPending()).resolves.toMatchObject({ failed: 0 })
		await expect(getDoc(ctx, body.id)).resolves.toMatchObject({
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
		await expect(getDoc(ctx, body.id)).resolves.toMatchObject({
			error: { code: 'upload_timed_out' },
			status: 'error',
		})
	})

	it('cancels the upload when the document is deleted before the file arrives', async () => {
		const body = await upload()
		expect((await ctx.api('DELETE', `/${SLUG}/${body.id}`, { as: 'admin' })).status).toBe(200)
		expect(ctx.fake.uploads.get(body.upload.ref.uploadId)!.status).toBe('cancelled')
	})
})

describe('webhooks', () => {
	it('follows video.upload.asset_created, then video.asset.ready', async () => {
		const body = await upload()
		const { assetId } = ctx.fake.simulateUpload(body.upload.ref)
		const created = await postWebhook(ctx.fake.buildUploadWebhook(body.upload.ref.uploadId, SECRET))
		await expect(created.json()).resolves.toEqual({ matched: true, ok: true })
		await expect(getDoc(ctx, body.id)).resolves.toMatchObject({
			assetId,
			status: 'processing',
			uploadId: body.upload.ref.uploadId,
		})

		ctx.fake.setStatus(assetId, 'ready')
		await expect(
			(await postWebhook(ctx.fake.buildWebhook(assetId, SECRET))).json(),
		).resolves.toEqual({
			matched: true,
			ok: true,
		})
		await expect(getDoc(ctx, body.id)).resolves.toMatchObject({
			readyToStream: true,
			status: 'ready',
		})
	})

	it('links an asset event by its upload id when video.upload.asset_created was missed', async () => {
		const body = await upload()
		const { assetId } = ctx.fake.simulateUpload(body.upload.ref)
		ctx.fake.setStatus(assetId, 'ready')
		// The document has no asset id yet: only `data.upload_id` ties the event to it.
		expect((await getDoc(ctx, body.id)).assetId).toBeNull()
		await expect(
			(await postWebhook(ctx.fake.buildWebhook(assetId, SECRET))).json(),
		).resolves.toEqual({
			matched: true,
			ok: true,
		})
		await expect(getDoc(ctx, body.id)).resolves.toMatchObject({
			assetId,
			status: 'ready',
			uploadId: body.upload.ref.uploadId,
		})
	})

	it('reads the current state, so duplicate and out-of-order deliveries are harmless', async () => {
		const body = await upload()
		const { assetId } = ctx.fake.simulateUpload(body.upload.ref)
		const stale = ctx.fake.buildWebhook(assetId, SECRET) // Sent while preparing…
		ctx.fake.setStatus(assetId, 'ready')
		const ready = ctx.fake.buildWebhook(assetId, SECRET)
		await postWebhook(ready)
		await postWebhook(stale) // …delivered after "ready"
		await expect(getDoc(ctx, body.id)).resolves.toMatchObject({ status: 'ready' })

		const before = ctx.fake.requests.length
		await postWebhook(ready) // A duplicate delivery of the same event id
		expect(ctx.fake.requests).toHaveLength(before)
	})

	it('accepts webhooks the fake sends on its own, end to end', async () => {
		// No HTTP server in these tests: deliver the fake's webhooks through the Payload handler.
		const delivered: Promise<Response>[] = []
		const realFetch = globalThis.fetch
		globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input)
			if (url.startsWith('http://payload.test/')) {
				const response = ctx.api('POST', `/${SLUG}/webhook/mux`, {
					body: String(init!.body),
					headers: init!.headers as Record<string, string>,
				})
				delivered.push(response)
				return response
			}
			return realFetch(input, init)
		}
		try {
			ctx.fake.setWebhook('http://payload.test/webhook', SECRET)
			const body = await upload()
			const { assetId } = ctx.fake.simulateUpload(body.upload.ref)
			await waitFor(async () => delivered.length >= 2)
			await Promise.all(delivered)
			await expect(getDoc(ctx, body.id)).resolves.toMatchObject({ assetId, status: 'processing' })
		} finally {
			globalThis.fetch = realFetch
		}
	})

	it('rejects stale, tampered and unsigned notifications', async () => {
		const { assetId } = ctx.fake.addAsset()
		const event = ctx.fake.event(
			'video.asset.ready',
			'asset',
			assetId,
			ctx.fake.assets.get(assetId)!,
		)
		expect(
			(await postWebhook(ctx.fake.signedEvent(event, SECRET, Math.floor(Date.now() / 1000) - 3600)))
				.status,
		).toBe(401)
		const good = ctx.fake.signedEvent(event, SECRET)
		expect(
			(await postWebhook({ body: good.body.replace(assetId, 'other'), headers: good.headers }))
				.status,
		).toBe(401)
		expect(
			(await postWebhook({ body: good.body, headers: { 'content-type': 'application/json' } }))
				.status,
		).toBe(401)
	})
})

describe('server uploads and imports', () => {
	beforeAll(() => {
		// Assets must become ready on their own here.
		;(ctx.fake as unknown as { options: { autoProcess: boolean } }).options.autoProcess = true
	})

	afterAll(() => {
		;(ctx.fake as unknown as { options: { autoProcess: boolean } }).options.autoProcess = false
	})

	it('uploads a file from the server through a direct upload and waits for the asset', async () => {
		const doc = await getVideo(ctx.payload).uploadFile({
			data: { meta: { source: 'script' } },
			file: new Uint8Array(1234),
			filename: 'server.mp4',
		})
		expect(doc).toMatchObject({ provider: 'mux', status: 'processing', title: 'server' })
		const asset = ctx.fake.assets.get(doc.assetId!)!
		expect(asset).toMatchObject({ meta: { title: 'server' }, passthrough: '{"source":"script"}' })
		expect(ctx.fake.uploads.get(asset.upload_id!)).toMatchObject({
			cors_origin: '*',
			received: 1234,
		})
	})

	describe('failed chunks', () => {
		const client = () => ctx.provider.client as unknown as { retryBaseDelayMs: number }
		let delay: number
		let chunkSize: number
		beforeAll(() => {
			delay = client().retryBaseDelayMs
			chunkSize = ctx.provider.options.upload.chunkSize
			client().retryBaseDelayMs = 1
			;(ctx.provider.options.upload as { chunkSize: number }).chunkSize = 256 * 1024
		})

		afterAll(() => {
			client().retryBaseDelayMs = delay
			;(ctx.provider.options.upload as { chunkSize: number }).chunkSize = chunkSize
		})

		it('resends a chunk after a dropped connection or a 5xx, and the upload completes', async () => {
			const before = ctx.fake.requests.length
			ctx.fake.failUploadRequests('disconnect', 503)
			const doc = await getVideo(ctx.payload).uploadFile({
				file: new Uint8Array(600 * 1024),
				filename: 'flaky.mp4',
			})
			const asset = ctx.fake.assets.get(doc.assetId!)!
			expect(ctx.fake.uploads.get(asset.upload_id!)).toMatchObject({
				received: 600 * 1024,
				status: 'asset_created',
			})
			// 3 chunks, the first one sent three times.
			expect(
				ctx.fake.requests
					.slice(before)
					.filter((r) => r.method === 'PUT' && r.path.startsWith('/upload/')),
			).toHaveLength(5)
		})

		it('gives up after a few attempts with a clear error', async () => {
			ctx.fake.failUploadRequests(502, 502, 502, 502)
			await expect(
				getVideo(ctx.payload).uploadFile({ file: new Uint8Array(1234), filename: 'down.mp4' }),
			).rejects.toThrow(
				/Mux upload failed \(HTTP 502\) sending the file \(1234 bytes\) after 4 attempts/,
			)
		})
	})

	it("imports from a URL with the provider's playback policy (signedPlayback setting)", async () => {
		const options = ctx.provider.options as { signedPlayback?: boolean }
		options.signedPlayback = true
		try {
			const res = await ctx.api('POST', `/${SLUG}/import`, {
				as: 'editor',
				body: { url: 'https://example.com/a.mp4' },
			})
			const { doc } = (await res.json()) as { doc: Record<string, any> }
			expect(doc).toMatchObject({ signedPlayback: true, status: 'processing', title: 'a' })
			expect(ctx.fake.assets.get(doc.assetId)!.playback_ids!.map((p) => p.policy)).toEqual([
				'signed',
			])
			await waitFor(async () => (await getVideo(ctx.payload).sync(doc.id)).status === 'ready')
		} finally {
			options.signedPlayback = undefined
		}
	})
})
