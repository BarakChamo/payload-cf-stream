import { Upload } from 'tus-js-client'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { getVideo } from '../../../src/index.js'
import { createLocalRequest } from '../../../src/utils/localReq.js'
/**
 * @description Cloudflare upload protocols: basic POST and tus, the settings Cloudflare receives,
 * and API errors.
 */
import { defined } from '../../helpers/defined.js'
import { setupCloudflarePayload, SLUG, waitFor } from '../../helpers/payload.js'
import { cleanup, json, readDoc } from '../_helpers.js'
import type { DocResponse } from '../_helpers.js'

/** @description `POST /upload` with Cloudflare (or its error body). */
interface CloudflareUploadBody {
	assetId: string
	id: number | string
	provider: string
	providerErrors?: { code: number; message: string }[]
	upload: {
		chunkSize?: number
		fileName?: string
		protocol: string
		ref: { assetId?: string }
		uploadUrl?: string
		url?: string
	}
}

const ISO_SECONDS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/u

let ctx: Awaited<ReturnType<typeof setupCloudflarePayload>>

beforeAll(async () => {
	ctx = await setupCloudflarePayload({
		providerOptions: {
			upload: {
				directUploadMaxBytes: 1024 * 1024,
				maxDurationSeconds: 600,
				tusChunkSize: 5 * 1024 * 1024,
			},
		},
	})
})

afterAll(async () => {
	await cleanup(ctx)
})

const uploadJson = async (body: object) => {
	const res = await ctx.api('POST', `/${SLUG}/upload`, { as: 'editor', body })
	return { body: await json<CloudflareUploadBody>(res), res }
}

/** @description The fake's record of a video. */
const video = (assetId: null | string | undefined) =>
	defined(ctx.fake.videos.get(defined(assetId, 'assetId')), `video ${assetId}`)

/** @description Whether a fake request path concerns the asset (or creates a direct upload). */
const concerns = (path: string, assetId: string) =>
	path.includes(assetId) || path.endsWith('/direct_upload')

/** @description Syncs the document until it is ready to stream, returning it. */
const syncUntilReady = async (id: number | string) => {
	const doc = await waitFor(async () => {
		const res = await ctx.api('POST', `/${SLUG}/${id}/sync`, { as: 'editor' })
		const body = await json<DocResponse>(res)
		return body.doc.readyToStream === true ? body.doc : null
	})
	return defined(doc, 'ready document')
}

/** @description Whether a fake request is a tus PATCH (a chunk) for the asset. */
const isTusPatch = (r: { method: string; path: string }, assetId: string) =>
	r.method === 'PATCH' && r.path === `/tus/${assetId}`

/** @description Rejects the fake's API token from now on (or accepts `token` again). */
const setFakeApiToken = (token: string) => {
	// `apiToken` is readonly in the fake's type; the test swaps it to provoke an auth failure.
	Reflect.set(ctx.fake, 'apiToken', token)
}

describe('Cloudflare direct uploads', () => {
	it('creates a basic (POST) upload for small files', async () => {
		const { body, res } = await uploadJson({ filename: 'Holiday clip.mp4', size: 1000 })
		expect(res.status).toBe(201)
		// The file is sent named after the title: Cloudflare renames the video after the uploaded file.
		const doc = await readDoc(ctx, body.id)
		expect(body.upload).toStrictEqual({
			fileName: doc.title,
			protocol: 'post',
			ref: { assetId: body.assetId },
			url: `${ctx.fake.url}/upload/${body.assetId}`,
		})
		expect(doc).toMatchObject({ assetId: body.assetId, provider: 'cloudflare', status: 'waiting' })

		const created = video(body.assetId)
		expect(created.maxDurationSeconds).toBe(600)
		expect(created.meta).toStrictEqual({ name: 'Holiday clip' })
		expect(created.uploadExpiry).toMatch(ISO_SECONDS)
	})

	it('uses tus for files above directUploadMaxBytes, signed when the provider is', async () => {
		const options = ctx.provider.options as { signedPlayback?: boolean }
		options.signedPlayback = true
		try {
			const { body, res } = await uploadJson({ filename: 'big.mov', size: 6 * 1024 * 1024 })
			expect(res.status).toBe(201)
			expect(body.upload).toMatchObject({
				chunkSize: 5 * 1024 * 1024,
				protocol: 'tus',
				uploadUrl: `${ctx.fake.url}/tus/${body.assetId}`,
			})
			const created = video(body.assetId)
			expect(created.requireSignedURLs).toBe(true)
			expect(created.meta).toStrictEqual({ name: 'big' })
		} finally {
			options.signedPlayback = undefined
		}
	})

	it('sets custom meta on tus uploads right after creating them', async () => {
		const before = ctx.fake.requests.length
		const result = await getVideo(ctx.payload).createUpload({
			data: { meta: { campaign: 'spring', 'x-ref': 42 } },
			filename: 'meta.mov',
			req: await createLocalRequest(ctx.payload),
			size: 6 * 1024 * 1024,
		})
		expect(result.upload.protocol).toBe('tus')
		const created = video(result.assetId)
		expect(created.status?.state).toBe('pendingupload')
		expect(created.meta).toStrictEqual({ campaign: 'spring', name: 'meta', 'x-ref': 42 })
		const writes = ctx.fake.requests
			.slice(before)
			.filter((r) => r.method === 'POST')
			.map((r) => r.path)
		expect(writes).toStrictEqual([
			expect.stringMatching(/\/stream\?direct_user=true$/u),
			expect.stringMatching(new RegExp(`/stream/${result.assetId}$`, 'u')),
		])
	})

	it('makes no update call for tus uploads that only have a name', async () => {
		const before = ctx.fake.requests.length
		const { body } = await uploadJson({ filename: 'plain.mov', size: 6 * 1024 * 1024 })
		expect(
			ctx.fake.requests.slice(before).filter((r) => r.path.endsWith(`/stream/${body.assetId}`)),
		).toStrictEqual([])
	})

	it('server uploads send every setting when the upload is created, with no update afterwards', async () => {
		const options = ctx.provider.options as {
			signedPlayback?: boolean
			upload: { watermarkUID?: string }
		}
		options.signedPlayback = true
		options.upload.watermarkUID = 'wm-profile'
		try {
			const before = ctx.fake.requests.length
			const doc = await getVideo(ctx.payload).uploadFile({
				data: { meta: { campaign: 'spring' }, title: 'Server clip' },
				file: new Uint8Array([1, 2, 3, 4]),
				filename: 'server.mp4',
				req: await createLocalRequest(ctx.payload),
			})
			const assetId = defined(doc.assetId, 'assetId')
			const created = video(assetId)
			expect(created).toMatchObject({
				maxDurationSeconds: 600,
				meta: { campaign: 'spring', name: 'Server clip' },
				requireSignedURLs: true,
				watermark: { uid: 'wm-profile' },
			})
			expect(created.size).toBeTypeOf('number')
			expect(created.uploadExpiry).toMatch(ISO_SECONDS)
			expect(doc.signedPlayback).toBe(true)
			const calls = ctx.fake.requests.slice(before).filter((r) => concerns(r.path, assetId))
			expect(calls.filter((r) => r.method === 'POST').map((r) => r.path)).toStrictEqual([
				expect.stringMatching(/\/stream\/direct_upload$/u),
				`/upload/${assetId}`,
			])
		} finally {
			options.signedPlayback = undefined
			options.upload.watermarkUID = undefined
		}
	})

	it('end-to-end: browser POST upload → processing → sync to ready', async () => {
		const { body } = await uploadJson({ filename: 'small.mp4', size: 3 })
		const form = new FormData()
		form.append('file', new Blob([new Uint8Array([1, 2, 3])], { type: 'video/mp4' }), 'small.mp4')
		const uploadRes = await fetch(defined(body.upload.url, 'upload.url'), {
			body: form,
			method: 'POST',
		})
		expect(uploadRes.status).toBe(200)

		const doc = await syncUntilReady(body.id)
		expect(doc).toMatchObject({
			duration: 5,
			height: 720,
			progress: 100,
			readyToStream: true,
			status: 'ready',
			width: 1280,
		})
		expect(doc.uploadedAt).toMatch(/\S/u)
		expect(doc.readyAt).toMatch(/\S/u)
		expect(doc.lastSyncedAt).toMatch(/\S/u)
		expect(doc.providerData).toMatchObject({ uid: body.assetId })
	})

	it('end-to-end: resumable tus upload with tus-js-client in chunks', async () => {
		const size = 6 * 1024 * 1024 + 123
		const { body } = await uploadJson({ filename: 'resumable.mp4', size })
		expect(body.upload.protocol).toBe('tus')
		const data = Buffer.alloc(size, 7)
		await new Promise<void>((resolve, reject) => {
			const upload = new Upload(data, {
				chunkSize: body.upload.chunkSize,
				onError: reject,
				onSuccess: () => {
					resolve()
				},
				retryDelays: [],
				uploadSize: size,
				uploadUrl: body.upload.uploadUrl,
			})
			upload.start()
		})
		const patches = ctx.fake.requests.filter((r) => isTusPatch(r, body.assetId))
		expect(patches).toHaveLength(2)
		await waitFor(() => ctx.fake.videos.get(body.assetId)?.readyToStream)
		const res = await ctx.api('POST', `/${SLUG}/${body.id}/sync`, { as: 'admin' })
		const { doc } = await json<DocResponse>(res)
		expect(doc).toMatchObject({ readyToStream: true, size })
	})

	it('surfaces Cloudflare errors as 502 with details', async () => {
		const original = ctx.fake.apiToken
		setFakeApiToken('rotated')
		try {
			const { body, res } = await uploadJson({ size: 10 })
			expect(res.status).toBe(502)
			expect(body.provider).toBe('cloudflare')
			expect(body.providerErrors).toStrictEqual([
				{ code: 10_002, message: 'Authorization Failure' },
			])
		} finally {
			setFakeApiToken(original)
		}
	})
})

describe('Cloudflare import by URL', () => {
	it('reports `downloading` as queued and names the video', async () => {
		const res = await ctx.api('POST', `/${SLUG}/import`, {
			as: 'editor',
			body: { url: 'https://example.com/media/My%20Trailer.mp4' },
		})
		const { doc } = await json<DocResponse>(res)
		expect(doc).toMatchObject({
			providerData: { status: { state: 'downloading' } },
			status: 'queued',
		})
		expect(video(doc.assetId).meta).toStrictEqual({ name: 'My Trailer' })
	})
})
