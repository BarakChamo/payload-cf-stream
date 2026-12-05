import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { getVideo } from '../../src/index.js'
/**
 * @description Several providers at once: per-provider uploads and webhooks, capability gating
 * (501), provider endpoints and the two-step upload → asset flow, using an in-memory stub next to
 * the test provider.
 */
import { defined } from '../helpers/defined.js'
import { setupTestPayload, SLUG } from '../helpers/payload.js'
import type { TestContext } from '../helpers/payload.js'
import { StubProvider } from '../helpers/stubProvider.js'
import { cleanup, json, readDoc } from './_helpers.js'
import type { ErrorResponse } from './_helpers.js'

const STUB_SECRET = 'stub-secret'
let ctx: TestContext
let stub: StubProvider

beforeAll(async () => {
	stub = new StubProvider({ webhookSecret: STUB_SECRET })
	ctx = await setupTestPayload({ extraProviders: [stub] })
})

afterAll(async () => {
	await cleanup(ctx)
})

const uploadTo = async (provider?: string) => {
	const res = await ctx.api('POST', `/${SLUG}/upload`, {
		as: 'editor',
		body: { provider, size: 10, title: `on ${provider}` },
	})
	expect(res.status).toBe(201)
	return json<StubUpload>(res)
}

interface StubUpload {
	assetId?: string
	id: number | string
	provider: string
	upload: { protocol: string; ref: { uploadId?: string } }
}

/** @description The upload id of a two-step upload (the stub's uploads all have one). */
const uploadIdOf = (upload: StubUpload): string =>
	defined(upload.upload.ref.uploadId, 'the upload id')

const errorMessage = async (res: Response) => {
	const body = await json<ErrorResponse>(res)
	return defined(body.errors?.[0], 'an error').message
}

/** @description The status of a response, once it arrives. */
const statusOf = async (res: Promise<Response>): Promise<number> => {
	const response = await res
	return response.status
}

/** @description A webhook acknowledgement, once it arrives. */
const ackOf = async (res: Promise<Response>) => json<{ matched: boolean; ok: boolean }>(await res)

describe('several providers', () => {
	it('uploads to the default provider unless another is chosen', async () => {
		const onDefault = await uploadTo()
		expect(onDefault.provider).toBe(ctx.providerId)
		const onStub = await uploadTo('stub')
		expect(onStub).toMatchObject({ provider: 'stub', upload: { protocol: 'put-chunked' } })
		expect(onStub.assetId).toBeUndefined()
		await expect(readDoc(ctx, onStub.id)).resolves.toMatchObject({
			assetId: null,
			provider: 'stub',
			status: 'waiting',
			uploadId: onStub.upload.ref.uploadId,
		})
	})

	it('resolves a pending upload to its asset when syncing (two-step providers)', async () => {
		const onStub = await uploadTo('stub')
		const uploadId = uploadIdOf(onStub)
		// Nothing uploaded yet: the document stays waiting.
		await expect(getVideo(ctx.payload).syncPending()).resolves.toMatchObject({
			failed: 0,
			missing: 0,
		})
		const waiting = await readDoc(ctx, onStub.id)
		expect(waiting.status).toBe('waiting')

		const assetId = stub.completeUpload(uploadId)
		stub.setStatus(assetId, 'ready')
		await getVideo(ctx.payload).syncPending()
		await expect(readDoc(ctx, onStub.id)).resolves.toMatchObject({
			assetId,
			provider: 'stub',
			readyToStream: true,
			status: 'ready',
			uploadId,
		})

		const playbackRes = await ctx.api('GET', `/${SLUG}/${onStub.id}/playback`)
		const playback = await json<{ urls: { dash?: string; hls?: string } }>(playbackRes)
		expect(playback).toMatchObject({
			assetId,
			provider: 'stub',
			signed: false,
			urls: { hls: `https://stub.invalid/stub/${assetId}.m3u8` },
		})
		expect(playback.urls.dash).toBeUndefined()
	})

	it('marks uploads the provider no longer knows as missing', async () => {
		const onStub = await uploadTo('stub')
		stub.uploads.delete(uploadIdOf(onStub))
		const result = await getVideo(ctx.payload).syncPending()
		expect(result.missing).toBeGreaterThanOrEqual(1)
		await expect(readDoc(ctx, onStub.id)).resolves.toMatchObject({
			error: { code: 'notFound' },
			status: 'error',
		})
	})

	it('answers 501 for features the document’s provider lacks', async () => {
		const onStub = await uploadTo('stub')
		const assetId = stub.completeUpload(uploadIdOf(onStub))
		stub.setStatus(assetId, 'ready')
		await ctx.api('POST', `/${SLUG}/${onStub.id}/sync`, { as: 'editor' })

		for (const [method, path, body] of [
			['GET', `/${SLUG}/${onStub.id}/captions`],
			['POST', `/${SLUG}/${onStub.id}/captions/en/generate`],
			['GET', `/${SLUG}/${onStub.id}/downloads`],
			['POST', `/${SLUG}/${onStub.id}/downloads`, { type: 'default' }],
			['POST', `/${SLUG}/import`, { provider: 'stub', url: 'https://example.com/a.mp4' }],
		] as [string, string, object?][]) {
			const res = await ctx.api(method, path, { as: 'editor', body })
			expect(res.status, `${method} ${path}`).toBe(501)
			await expect(errorMessage(res)).resolves.toMatch(/"Stub \(stub\)" provider does not support/u)
		}
		await expect(getVideo(ctx.payload).adoptExisting({ provider: 'stub' })).rejects.toThrow(
			/does not support listing/u,
		)
	})

	it('pushes edits to the document’s own provider, skipping settings it cannot store', async () => {
		const onStub = await uploadTo('stub')
		const assetId = stub.completeUpload(uploadIdOf(onStub))
		stub.setStatus(assetId, 'ready')
		await ctx.api('POST', `/${SLUG}/${onStub.id}/sync`, { as: 'editor' })
		const res = await ctx.api('PATCH', `/${SLUG}/${onStub.id}`, {
			as: 'editor',
			body: { allowedOrigins: ['example.com'], signedPlayback: true, title: 'Renamed on stub' },
		})
		expect(res.status).toBe(200)
		expect(stub.assets.get(assetId)).toMatchObject({
			signedPlayback: true,
			title: 'Renamed on stub',
		})
	})

	it('keeps a replacement on the same provider', async () => {
		const onStub = await uploadTo('stub')
		const res = await ctx.api('POST', `/${SLUG}/upload`, {
			as: 'editor',
			body: { id: onStub.id, provider: ctx.providerId, size: 10 },
		})
		expect(res.status).toBe(400)
		await expect(errorMessage(res)).resolves.toMatch(/same provider/u)
	})

	it('routes webhooks to the provider named in the path', async () => {
		const onStub = await uploadTo('stub')
		const uploadId = uploadIdOf(onStub)
		const assetId = stub.completeUpload(uploadId)
		stub.setStatus(assetId, 'ready')
		const body = JSON.stringify({ assetId, eventId: 'evt-1', uploadId })
		const post = async (provider: string, secret = STUB_SECRET) =>
			ctx.api('POST', `/${SLUG}/webhook/${provider}`, {
				body,
				headers: { 'content-type': 'application/json', 'x-stub-signature': secret },
			})

		// The stub's notification, sent to the stub: verified, matched by upload id, and the asset fetched.
		const res = await post('stub')
		expect(res.status).toBe(200)
		await expect(json(res)).resolves.toStrictEqual({ matched: true, ok: true })
		await expect(readDoc(ctx, onStub.id)).resolves.toMatchObject({ assetId, status: 'ready' })

		// A duplicate delivery is acknowledged without being applied again.
		const fetches = stub.calls.filter((c) => c === 'getAsset').length
		await expect(ackOf(post('stub'))).resolves.toStrictEqual({ matched: false, ok: true })
		expect(stub.calls.filter((c) => c === 'getAsset')).toHaveLength(fetches)

		await expect(statusOf(post('stub', 'wrong'))).resolves.toBe(401)
		// The test provider has no webhook secret configured, so its route is off.
		await expect(statusOf(post(ctx.providerId))).resolves.toBe(404)
		await expect(statusOf(post('unknown'))).resolves.toBe(404)
	})

	it('applies a retried delivery when the first attempt failed', async () => {
		const onStub = await uploadTo('stub')
		const uploadId = uploadIdOf(onStub)
		const assetId = stub.completeUpload(uploadId)
		stub.setStatus(assetId, 'ready')
		const body = JSON.stringify({ assetId, eventId: 'evt-retry', uploadId })
		const post = async () =>
			ctx.api('POST', `/${SLUG}/webhook/stub`, {
				body,
				headers: { 'content-type': 'application/json', 'x-stub-signature': STUB_SECRET },
			})
		stub.failNextGetAsset = true
		const failed = await post()
		expect(failed.status).toBeGreaterThanOrEqual(500)
		// The provider retries the same event: it must not be dropped as a duplicate.
		await expect(ackOf(post())).resolves.toStrictEqual({ matched: true, ok: true })
		await expect(readDoc(ctx, onStub.id)).resolves.toMatchObject({ assetId, status: 'ready' })
	})

	it('marks a video whose asset was deleted at the provider', async () => {
		const onStub = await uploadTo('stub')
		const uploadId = uploadIdOf(onStub)
		const assetId = stub.completeUpload(uploadId)
		stub.setStatus(assetId, 'ready')
		const post = async (eventId: string) =>
			ctx.api('POST', `/${SLUG}/webhook/stub`, {
				body: JSON.stringify({ assetId, eventId, uploadId }),
				headers: { 'content-type': 'application/json', 'x-stub-signature': STUB_SECRET },
			})
		await post('evt-ready')
		stub.assets.delete(assetId)
		await expect(ackOf(post('evt-deleted'))).resolves.toStrictEqual({ matched: true, ok: true })
		await expect(readDoc(ctx, onStub.id)).resolves.toMatchObject({
			error: { code: 'notFound' },
			readyToStream: false,
			status: 'error',
		})
	})

	it('mounts endpoints contributed by providers, for editors unless they say otherwise', async () => {
		const res = await ctx.api('GET', `/${SLUG}/providers/stub/ping`, { as: 'editor' })
		expect(res.status).toBe(200)
		await expect(json(res)).resolves.toStrictEqual({ pong: 'stub' })
		await expect(statusOf(ctx.api('GET', `/${SLUG}/providers/stub/ping`))).resolves.toBe(401)
		await expect(statusOf(ctx.api('GET', `/${SLUG}/providers/stub/public-ping`))).resolves.toBe(200)
		// Videos are readable by anyone in these tests; viewers can't update them.
		await expect(statusOf(ctx.api('GET', `/${SLUG}/providers/stub/read-ping`))).resolves.toBe(200)
		await expect(
			statusOf(ctx.api('GET', `/${SLUG}/providers/stub/ping`, { as: 'viewer' })),
		).resolves.toBe(403)
	})
})
