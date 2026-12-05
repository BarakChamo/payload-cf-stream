/**
 * @description Core behaviour that only some providers trigger, checked with an in-memory stub next to the test
 * provider: failed two-step uploads, cancelled pending uploads, playback ids that change with the
 * signing policy, and caption files published at a signed URL for providers that fetch them.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { getVideo } from '../../src/index.js'
import { getDoc, setupTestPayload, SLUG } from '../helpers/payload.js'
import type { TestContext } from '../helpers/payload.js'
import { StubProvider } from '../helpers/stubProvider.js'

const VTT = 'WEBVTT\n\n00:00.000 --> 00:01.000\nHello\n'
let ctx: TestContext
let stub: StubProvider

beforeAll(async () => {
	stub = new StubProvider({ captions: true })
	ctx = await setupTestPayload({ extraProviders: [stub] })
})

afterAll(async () => {
	await ctx?.cleanup()
})

const uploadToStub = async (id?: number | string) => {
	const res = await ctx.api('POST', `/${SLUG}/upload`, {
		as: 'editor',
		body: { id, provider: 'stub', size: 10 },
	})
	expect(res.status).toBe(201)
	return (await res.json()) as { id: number | string; upload: { ref: { uploadId: string } } }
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
		stub.uploads.get(upload.upload.ref.uploadId)!.error = {
			code: 'upload_timed_out',
			message: 'The upload URL expired',
		}
		const res = await ctx.api('POST', `/${SLUG}/${upload.id}/sync`, { as: 'editor' })
		expect(res.status).toBe(200)
		await expect(getDoc(ctx, upload.id)).resolves.toMatchObject({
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
		const before = await getDoc(ctx, id)
		const res = await ctx.api('PATCH', `/${SLUG}/${id}`, {
			as: 'editor',
			body: { signedPlayback: true },
		})
		expect(res.status).toBe(200)
		const after = await getDoc(ctx, id)
		expect(after.signedPlayback).toBe(true)
		expect(after.playbackId).toMatch(/^pb_stub_/)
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
		const { url } = stub.captionFiles.get(assetId)![0]!
		expect(url).toMatch(
			new RegExp(
				`^http://localhost:3000/api/${SLUG}/caption-source/[a-f0-9]{32}\\.vtt\\?expires=\\d+&sig=`,
			),
		)

		const path = url.replace('http://localhost:3000/api', '')
		const served = await ctx.api('GET', path)
		expect(served.status).toBe(200)
		expect(served.headers.get('content-type')).toContain('text/vtt')
		await expect(served.text()).resolves.toBe(VTT)

		// Tampered signature, expiry or id: 404.
		const parsed = new URL(url)
		const sig = parsed.searchParams.get('sig')!
		const expires = Number(parsed.searchParams.get('expires'))
		const file = parsed.pathname.split('/').pop()!
		const variant = async (f: string, e: number, s: string) =>
			ctx.api('GET', `/${SLUG}/caption-source/${f}?expires=${e}&sig=${s}`)
		expect((await variant(file, expires, `${sig.slice(0, -2)}xx`)).status).toBe(404)
		expect((await variant(file, expires + 60, sig)).status).toBe(404)
		expect((await variant(`${'0'.repeat(32)}.vtt`, expires, sig)).status).toBe(404)
		expect((await ctx.api('GET', `/${SLUG}/caption-source/${file}`)).status).toBe(404)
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
		const { assetId } = (await getDoc(ctx, id)) as { assetId: string }
		const old = new URL(stub.captionFiles.get(assetId)!.find((c) => c.language === 'fr')!.url)
		expect((await ctx.api('GET', `${old.pathname.replace('/api', '')}${old.search}`)).status).toBe(
			404,
		)

		const keysBefore = (await ctx.payload.kv.keys()).filter((k) => k.includes('caption-source'))
		expect(keysBefore.some((k) => old.pathname.includes(k.split(':').pop()!))).toBe(true)
		await service.publishCaptionSource('de', VTT, {
			payload: ctx.payload,
			url: 'http://localhost:3000/api',
		} as never)
		const keysAfter = (await ctx.payload.kv.keys()).filter((k) => k.includes('caption-source'))
		expect(keysAfter.some((k) => old.pathname.includes(k.split(':').pop()!))).toBe(false)
	})
})
