import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { getVideo } from '../../src/index.js'
/**
 * @description Core behaviour that only some providers trigger, checked with an in-memory stub next to the test
 * provider: failed two-step uploads, cancelled pending uploads, playback ids that change with the
 * signing policy, and caption files published at a signed URL for providers that fetch them.
 */
import { defined } from '../helpers/defined.js'
import { setupTestPayload, SLUG } from '../helpers/payload.js'
import type { TestContext } from '../helpers/payload.js'
import { StubProvider } from '../helpers/stubProvider.js'
import { untyped } from '../helpers/typed.js'
import { cleanup, json, readDoc } from './_helpers.js'

const VTT = 'WEBVTT\n\n00:00.000 --> 00:01.000\nHello\n'
let ctx: TestContext
let stub: StubProvider

beforeAll(async () => {
	stub = new StubProvider({ captions: true })
	ctx = await setupTestPayload({ extraProviders: [stub] })
})

afterAll(async () => {
	await cleanup(ctx)
})

const uploadToStub = async (id?: number | string) => {
	const res = await ctx.api('POST', `/${SLUG}/upload`, {
		as: 'editor',
		body: { id, provider: 'stub', size: 10 },
	})
	expect(res.status).toBe(201)
	return json<{ id: number | string; upload: { ref: { uploadId: string } } }>(res)
}

/** @description The last `:`-separated segment of a KV key (the caption file's name). */
const keySuffix = (key: string): string => defined(key.split(':').at(-1), `suffix of ${key}`)

/** @description The status of an unauthenticated `GET` of `path`. */
const getStatus = async (path: string): Promise<number> => {
	const res = await ctx.api('GET', path)
	return res.status
}

const readyStubVideo = async () => {
	const upload = await uploadToStub()
	const assetId = stub.completeUpload(upload.upload.ref.uploadId)
	stub.setStatus(assetId, 'ready')
	await getVideo(ctx.payload).sync(upload.id)
	return { assetId, id: upload.id }
}

describe('two-step uploads', () => {
	it('records why an upload will never become a video', async () => {
		const upload = await uploadToStub()
		defined(stub.uploads.get(upload.upload.ref.uploadId), 'pending upload').error = {
			code: 'upload_timed_out',
			message: 'The upload URL expired',
		}
		const res = await ctx.api('POST', `/${SLUG}/${upload.id}/sync`, { as: 'editor' })
		expect(res.status).toBe(200)
		await expect(readDoc(ctx, upload.id)).resolves.toMatchObject({
			assetId: null,
			error: { code: 'upload_timed_out', message: 'The upload URL expired' },
			readyToStream: false,
			status: 'error',
		})
	})

	it('cancels a pending upload when it is replaced or its document deleted', async () => {
		const first = await uploadToStub()
		const second = await uploadToStub(first.id)
		expect(stub.calls).toContain(`cancelUpload:${first.upload.ref.uploadId}`)
		expect(stub.uploads.has(first.upload.ref.uploadId)).toBe(false)

		await ctx.payload.delete({ id: first.id, collection: SLUG, overrideAccess: true })
		expect(stub.calls).toContain(`cancelUpload:${second.upload.ref.uploadId}`)
	})
})

describe('provider-assigned playback ids', () => {
	it('stores the playback id a provider returns when an edit changes it', async () => {
		const { id } = await readyStubVideo()
		const before = await readDoc(ctx, id)
		const res = await ctx.api('PATCH', `/${SLUG}/${id}`, {
			as: 'editor',
			body: { signedPlayback: true },
		})
		expect(res.status).toBe(200)
		const after = await readDoc(ctx, id)
		expect(after.signedPlayback).toBe(true)
		expect(after.playbackId).toMatch(/^pb_stub_/u)
		expect(after.playbackId).not.toBe(before.playbackId)
	})
})

describe('caption files published for the provider', () => {
	it('serves the uploaded file at a signed, expiring URL without a session', async () => {
		const { assetId, id } = await readyStubVideo()
		const res = await ctx.api('PUT', `/${SLUG}/${id}/captions/en`, {
			as: 'editor',
			body: VTT,
			headers: { 'content-type': 'text/vtt' },
		})
		expect(res.status).toBe(200)
		const { url } = defined(stub.captionFiles.get(assetId)?.[0], 'published caption file')
		expect(url).toMatch(
			new RegExp(
				`^http://localhost:3000/api/${SLUG}/caption-source/[a-f0-9]{32}\\.vtt\\?expires=\\d+&sig=`,
				'u',
			),
		)

		const path = url.replace('http://localhost:3000/api', '')
		const served = await ctx.api('GET', path)
		expect(served.status).toBe(200)
		expect(served.headers.get('content-type')).toContain('text/vtt')
		await expect(served.text()).resolves.toBe(VTT)

		// Tampered signature, expiry or id: 404.
		const parsed = new URL(url)
		const sig = defined(parsed.searchParams.get('sig'), 'sig')
		const expires = Number(parsed.searchParams.get('expires'))
		const file = defined(parsed.pathname.split('/').pop(), 'file name')
		const variant = async (f: string, e: number, s: string) =>
			getStatus(`/${SLUG}/caption-source/${f}?expires=${e}&sig=${s}`)
		await expect(variant(file, expires, `${sig.slice(0, -2)}xx`)).resolves.toBe(404)
		await expect(variant(file, expires + 60, sig)).resolves.toBe(404)
		await expect(variant(`${'0'.repeat(32)}.vtt`, expires, sig)).resolves.toBe(404)
		await expect(getStatus(`/${SLUG}/caption-source/${file}`)).resolves.toBe(404)
	})

	it('rejects expired URLs and prunes expired files', async () => {
		const { id } = await readyStubVideo()
		const service = getVideo(ctx.payload)
		const realNow = Date.now
		try {
			Date.now = () => realNow() - 2 * 3_600_000
			const res = await ctx.api('PUT', `/${SLUG}/${id}/captions/fr`, {
				as: 'editor',
				body: VTT,
				headers: { 'content-type': 'text/vtt' },
			})
			expect(res.status).toBe(200)
		} finally {
			Date.now = realNow
		}
		const doc = await readDoc(ctx, id)
		const assetId = defined(doc.assetId, 'assetId')
		const files = defined(stub.captionFiles.get(assetId), 'published caption files')
		const old = new URL(
			defined(
				files.find((c) => c.language === 'fr'),
				'fr caption file',
			).url,
		)
		await expect(getStatus(`${old.pathname.replace('/api', '')}${old.search}`)).resolves.toBe(404)

		const allBefore = await ctx.payload.kv.keys()
		const keysBefore = allBefore.filter((k) => k.includes('caption-source'))
		expect(keysBefore.some((k) => old.pathname.includes(keySuffix(k)))).toBe(true)
		await service.publishCaptionSource(
			'de',
			VTT,
			untyped({
				payload: ctx.payload,
				url: 'http://localhost:3000/api',
			}),
		)
		const allAfter = await ctx.payload.kv.keys()
		const keysAfter = allAfter.filter((k) => k.includes('caption-source'))
		expect(keysAfter.some((k) => old.pathname.includes(keySuffix(k)))).toBe(false)
	})
})
