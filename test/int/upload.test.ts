import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import type { VideoProvider } from '../../src/core/provider.js'
/**
 * @description Uploads, imports, replacement and manual sync through the REST API, for any provider.
 * Protocol details (upload URLs, tus) are covered per provider, e.g. in cloudflare/upload.test.ts.
 */
import { defined } from '../helpers/defined.js'
import {
	assetOf,
	CAPABILITIES,
	pendingId,
	setupTestPayload,
	SLUG,
	USERS,
	waitFor,
} from '../helpers/payload.js'
import type { TestContext } from '../helpers/payload.js'
import { cleanup, json, orNull, readDoc, jsonOf, statusOf } from './_helpers.js'
import type { Doc, DocResponse, UploadResponse } from './_helpers.js'

let ctx: TestContext
let allowUpload: boolean

beforeAll(async () => {
	ctx = await setupTestPayload({ pluginOptions: { access: { upload: () => allowUpload } } })
})

beforeEach(() => {
	allowUpload = true
})

afterAll(async () => {
	await cleanup(ctx)
})

const uploadJson = async (
	body: object,
	as: 'admin' | 'editor' | 'viewer' | undefined = 'editor',
) => {
	const res = await ctx.api('POST', `/${SLUG}/upload`, { as, body })
	return { body: await json<UploadResponse>(res), res }
}

/** @description The status `POST /upload` answers with for `body`. */
const uploadStatus = async (
	body: object,
	as: 'admin' | 'editor' | 'viewer' = 'editor',
): Promise<number> => statusOf(ctx.api('POST', `/${SLUG}/upload`, { as, body }))

/** @description The status `POST /import` answers with for `body`. */
const importStatus = async (as: 'editor' | 'viewer', body: object): Promise<number> =>
	statusOf(ctx.api('POST', `/${SLUG}/import`, { as, body }))

/** @description Finishes an upload, marks its asset ready at the provider and syncs its document. */
const settle = async (body: UploadResponse): Promise<Doc> => {
	const { assetId } = ctx.fake.simulateUpload(body.upload.ref)
	ctx.fake.setStatus(assetId, 'ready')
	const res = await ctx.api('POST', `/${SLUG}/${body.id}/sync`, { as: 'editor' })
	const { doc } = await json<DocResponse>(res)
	return doc
}

/** @description The id a document tracks its pending video by: its asset id, or its upload id. */
const pendingRefOf = (doc: Doc): null | string | undefined => doc.assetId ?? doc.uploadId

/** @description An id no document has, in the format of the database's ids. */
const missingIdLike = (id: number | string): number | string =>
	typeof id === 'number' ? 999_999 : '64b7f0f0f0f0f0f0f0f0f0f0'

/** @description The provider's resolved options (every built-in provider exposes them). */
const providerOptions = (provider: VideoProvider): { signedPlayback?: boolean } => {
	if (
		!('options' in provider) ||
		typeof provider.options !== 'object' ||
		provider.options === null
	) {
		throw new Error(`provider "${provider.id}" exposes no options`)
	}
	return provider.options
}

describe('POST /upload (direct creator uploads)', () => {
	it('creates an upload and a waiting document', async () => {
		const { body, res } = await uploadJson({ filename: 'Holiday clip.mp4', size: 1000 })
		expect(res.status).toBe(201)
		expect(body.provider).toBe(ctx.providerId)
		expect(CAPABILITIES.uploadProtocols).toContain(body.upload.protocol)
		expect(orNull(body.upload.ref.assetId)).toBe(orNull(body.assetId))

		const doc = await readDoc(ctx, body.id)
		expect(doc).toMatchObject({
			provider: ctx.providerId,
			readyToStream: false,
			signedPlayback: false,
			size: 1000,
			status: 'waiting',
			title: 'Holiday clip',
		})
		expect(pendingRefOf(doc)).toMatch(/./u)
	})

	it('stores the uploading user as creator', async () => {
		const editor = await ctx.payload.find({
			collection: 'users',
			overrideAccess: true,
			where: { email: { equals: USERS.editor.email } },
		})
		const { body } = await uploadJson({ size: 10, title: 'Explicit title' })
		const doc = await readDoc(ctx, body.id)
		expect(doc.creator).toBe(String(defined(editor.docs[0], 'the editor').id))
		expect(doc.title).toBe('Explicit title')
	})

	it("signs uploads by the provider's setting, not the request", async () => {
		const options = providerOptions(ctx.provider)
		const before = options.signedPlayback
		try {
			const ignored = await uploadJson({ signedPlayback: before !== true, size: 10 })
			const ignoredDoc = await readDoc(ctx, ignored.body.id)
			expect(ignoredDoc.signedPlayback).toBe(before === true)
			options.signedPlayback = true
			const signed = await uploadJson({ size: 10 })
			const signedDoc = await readDoc(ctx, signed.body.id)
			expect(signedDoc.signedPlayback).toBe(true)
		} finally {
			options.signedPlayback = before
		}
	})

	it('syncs the document to ready once the provider has processed the video', async () => {
		const { body } = await uploadJson({ filename: 'small.mp4', size: 3 })
		const doc = await settle(body)
		expect(doc).toMatchObject({ provider: ctx.providerId, readyToStream: true, status: 'ready' })
		expect(doc.duration).toBeGreaterThan(0)
		expect(doc.lastSyncedAt).toMatch(/./u)
	})

	it('replaces a ready video, keeping the old one until the replacement is ready', async () => {
		const first = await uploadJson({ size: 10, title: 'Keep my title' })
		const settled = await settle(first.body)
		const firstAssetId = defined(settled.assetId, 'the first asset id')

		const second = await uploadJson({ id: first.body.id, size: 20 })
		expect(second.res.status).toBe(201)
		expect(second.body.id).toBe(first.body.id)
		expect(pendingId(second.body)).toMatch(/./u)
		expect(pendingId(second.body)).not.toBe(firstAssetId)
		// The old asset survives while the replacement is pending (e.g. if the upload is cancelled).
		expect(ctx.fake.hasAsset(firstAssetId)).toBe(true)
		await expect(readDoc(ctx, first.body.id)).resolves.toMatchObject({
			assetId: orNull(second.body.assetId),
			replacedAssetId: firstAssetId,
			size: 20,
			status: 'waiting',
			title: 'Keep my title',
		})

		const replaced = await settle(second.body)
		expect(replaced).toMatchObject({ readyToStream: true, replacedAssetId: null })
		expect(replaced.assetId).not.toBe(firstAssetId)
		expect(ctx.fake.hasAsset(firstAssetId)).toBe(false)
	})

	it('discards a never-finished upload immediately when replaced again', async () => {
		const first = await uploadJson({ size: 10 })
		const second = await uploadJson({ id: first.body.id, size: 20 })
		// Deleted, or (two-step providers) the pending upload cancelled.
		expect(ctx.fake.hasAsset(pendingId(first.body))).toBe(false)
		await expect(readDoc(ctx, first.body.id)).resolves.toMatchObject({
			assetId: orNull(second.body.assetId),
			replacedAssetId: null,
		})
	})

	it('validates input', async () => {
		await expect(uploadStatus({})).resolves.toBe(400)
		await expect(uploadStatus({ size: -1 })).resolves.toBe(400)
		await expect(uploadStatus({ provider: 'nope', size: 10 })).resolves.toBe(400)
		const res = await ctx.api('POST', `/${SLUG}/upload`, {
			as: 'editor',
			body: '{not json',
			headers: { 'content-type': 'application/json' },
		})
		expect(res.status).toBe(400)
	})

	it('enforces collection create/update access', async () => {
		await expect(uploadStatus({ size: 10 }, 'viewer')).resolves.toBe(403)
		await expect(
			statusOf(ctx.api('POST', `/${SLUG}/upload`, { body: { size: 10 } })),
		).resolves.toBe(403)
		const { body } = await uploadJson({ size: 10 })
		await expect(uploadStatus({ id: body.id, size: 10 }, 'viewer')).resolves.toBe(403)
	})

	it('enforces the access.upload option', async () => {
		allowUpload = false
		const { res } = await uploadJson({ size: 10 }, 'admin')
		expect(res.status).toBe(403)
	})
})

describe.skipIf(!CAPABILITIES.importFromUrl)('POST /import (copy from URL)', () => {
	it('imports a video by URL and tracks it to ready', async () => {
		const res = await ctx.api('POST', `/${SLUG}/import`, {
			as: 'editor',
			body: { url: 'https://example.com/media/My%20Trailer.mp4' },
		})
		expect(res.status).toBe(201)
		const { doc } = await json<DocResponse>(res)
		expect(doc).toMatchObject({ provider: ctx.providerId, title: 'My Trailer' })
		// Cloudflare queues the download; Mux reports the asset as preparing straight away.
		expect(['queued', 'processing']).toContain(doc.status)
		await waitFor(async () => {
			const synced = await jsonOf<DocResponse>(
				ctx.api('POST', `/${SLUG}/${doc.id}/sync`, { as: 'editor' }),
			)
			return synced.doc.status === 'ready'
		})
	})

	it('validates the URL and access', async () => {
		await expect(importStatus('editor', {})).resolves.toBe(400)
		await expect(importStatus('editor', { url: 'nope' })).resolves.toBe(400)
		await expect(importStatus('editor', { url: 'ftp://x/y.mp4' })).resolves.toBe(400)
		await expect(importStatus('viewer', { url: 'https://x/y.mp4' })).resolves.toBe(403)
	})
})

describe('POST /:id/sync', () => {
	it('records provider processing errors', async () => {
		const { body } = await uploadJson({ size: 10 })
		ctx.fake.setStatus(assetOf(ctx, body), 'error', {
			code: 'ERR_NON_VIDEO',
			message: 'The upload is not a video',
		})
		const res = await ctx.api('POST', `/${SLUG}/${body.id}/sync`, { as: 'editor' })
		const { doc } = await json<DocResponse>(res)
		expect(doc).toMatchObject({
			error: { code: 'ERR_NON_VIDEO', message: 'The upload is not a video' },
			readyToStream: false,
			status: 'error',
		})
	})

	it('requires update access and returns 404 for unknown ids', async () => {
		const { body } = await uploadJson({ size: 10 })
		await expect(
			statusOf(ctx.api('POST', `/${SLUG}/${body.id}/sync`, { as: 'viewer' })),
		).resolves.toBe(403)
		const missing = missingIdLike(body.id)
		await expect(
			statusOf(ctx.api('POST', `/${SLUG}/${missing}/sync`, { as: 'admin' })),
		).resolves.toBe(404)
	})

	it('returns 404 when the asset vanished at the provider', async () => {
		const { body } = await uploadJson({ size: 10 })
		ctx.fake.removeAsset(pendingId(body))
		await expect(
			statusOf(ctx.api('POST', `/${SLUG}/${body.id}/sync`, { as: 'editor' })),
		).resolves.toBe(404)
	})

	it('is a no-op for documents without a video', async () => {
		const doc = await ctx.payload.create({
			collection: SLUG,
			data: { title: 'empty' },
			overrideAccess: true,
		})
		const res = await ctx.api('POST', `/${SLUG}/${doc.id}/sync`, { as: 'admin' })
		expect(res.status).toBe(200)
	})
})
