/**
 * @description Bunny captions (base64 upload, AI transcription), library MP4 fallback and adopting
 * a large library.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { getVideo } from '../../../src/index.js'
import type { FakeServerOptions } from '../../../src/testing/types.js'
import { createVideoDoc, getDoc, setupBunnyPayload, SLUG, waitFor } from '../../helpers/payload.js'

const VTT = 'WEBVTT\n\n00:00.000 --> 00:01.000\nBonjour\n'
let ctx: Awaited<ReturnType<typeof setupBunnyPayload>>

beforeAll(async () => {
	// Small pages, so adopting walks several of them.
	ctx = await setupBunnyPayload({ fakeOptions: { maxItemsPerPage: 10 } as FakeServerOptions })
})
afterAll(async () => {
	await ctx?.cleanup()
})

describe('captions', () => {
	it('uploads WebVTT base64-encoded and serves it from the CDN', async () => {
		const { assetId, doc } = await createVideoDoc(ctx)
		const form = new FormData()
		form.append('file', new Blob([VTT], { type: 'text/vtt' }), 'fr.vtt')
		const res = await ctx.api('PUT', `/${SLUG}/${doc.id}/captions/fr`, { as: 'editor', body: form })
		expect(res.status).toBe(200)
		expect(((await res.json()) as any).captions).toEqual([
			{ generated: false, label: 'fr', language: 'fr', status: 'ready' },
		])
		expect(ctx.fake.videos.get(assetId)!.captionFiles.get('fr')).toBe(VTT)
		expect(await (await fetch(`${ctx.fake.cdnBaseUrl}/${assetId}/captions/fr.vtt`)).text()).toBe(
			VTT,
		)

		const del = await ctx.api('DELETE', `/${SLUG}/${doc.id}/captions/fr`, { as: 'editor' })
		expect(((await del.json()) as any).captions).toEqual([])
	})

	it('transcribes with AI into an -auto track', async () => {
		const { assetId, doc } = await createVideoDoc(ctx)
		const res = await ctx.api('POST', `/${SLUG}/${doc.id}/captions/de/generate`, { as: 'editor' })
		expect(res.status).toBe(200)
		const body = (await res.json()) as any
		expect(body.caption).toEqual({
			generated: true,
			label: 'de (auto-generated)',
			language: 'de-auto',
			status: 'processing',
		})
		expect(body.captions).toEqual([body.caption])
		expect(
			ctx.fake.requests.some(
				(r) => r.method === 'POST' && r.path.endsWith(`/videos/${assetId}/transcribe`),
			),
		).toBe(true)
		await waitFor(async () => {
			const list = (await (
				await ctx.api('GET', `/${SLUG}/${doc.id}/captions`, { as: 'viewer' })
			).json()) as any
			return list.captions[0]?.status === 'ready'
		})
		expect((await getDoc(ctx, doc.id)).captions).toMatchObject([
			{ generated: true, language: 'de-auto', status: 'ready' },
		])
	})

	it('rejects languages Bunny cannot transcribe into', async () => {
		const { doc } = await createVideoDoc(ctx)
		expect(
			(await ctx.api('POST', `/${SLUG}/${doc.id}/captions/deu/generate`, { as: 'editor' })).status,
		).toBe(400)
	})
})

describe('MP4 fallback (library setting)', () => {
	it('adds an MP4 download URL for videos that have one, and has no per-video downloads API', async () => {
		ctx.fake.library.mp4Fallback = false
		const without = await createVideoDoc(ctx)
		await ctx.api('POST', `/${SLUG}/${without.doc.id}/sync`, { as: 'editor' })
		expect(
			((await (await ctx.api('GET', `/${SLUG}/${without.doc.id}/playback`)).json()) as any).urls
				.downloadMp4,
		).toBeUndefined()

		ctx.fake.library.mp4Fallback = true
		try {
			const { assetId, doc } = await createVideoDoc(ctx)
			ctx.fake.setStatus(assetId, 'ready') // finished after the library setting changed
			await ctx.api('POST', `/${SLUG}/${doc.id}/sync`, { as: 'editor' })
			const playback = (await (await ctx.api('GET', `/${SLUG}/${doc.id}/playback`)).json()) as any
			expect(playback.urls.downloadMp4).toBe(`${ctx.fake.cdnBaseUrl}/${assetId}/play_720p.mp4`)
			expect((await fetch(playback.urls.downloadMp4)).status).toBe(200)
			expect(
				(
					await ctx.api('POST', `/${SLUG}/${doc.id}/downloads`, {
						as: 'editor',
						body: { type: 'default' },
					})
				).status,
			).toBe(501)
		} finally {
			ctx.fake.library.mp4Fallback = false
		}
	})
})

describe('adoptExisting', () => {
	it('pages through the whole library', async () => {
		for (const id of ctx.fake.assetIds()) {
			ctx.fake.removeAsset(id)
		}
		const { docs } = await ctx.payload.find({
			collection: SLUG,
			limit: 0,
			overrideAccess: true,
			pagination: false,
		})
		for (const doc of docs) {
			await ctx.payload.delete({ id: doc.id, collection: SLUG, overrideAccess: true })
		}
		for (let i = 0; i < 25; i++) {
			ctx.fake.addAsset({
				creator: i % 5 === 0 ? 'team-a' : undefined,
				title: `Library video ${i}`,
			})
		}
		const before = ctx.fake.requests.length
		expect(await getVideo(ctx.payload).adoptExisting({ creator: 'team-a' })).toEqual({
			created: 5,
			skipped: 0,
		})
		expect(await getVideo(ctx.payload).adoptExisting()).toEqual({ created: 20, skipped: 5 })
		const pages = ctx.fake.requests
			.slice(before)
			.filter((r) => r.method === 'GET' && /\/videos\?/.test(r.path))
			.map((r) => new URL(r.path, 'http://x').searchParams.get('page'))
		expect(pages).toEqual(['1', '2', '3', '1', '2', '3'])
		const adopted = await ctx.payload.count({ collection: SLUG, overrideAccess: true })
		expect(adopted.totalDocs).toBe(25)
	})
})
