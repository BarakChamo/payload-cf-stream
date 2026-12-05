import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import {
	CAPABILITIES,
	createVideoDoc,
	getDoc,
	setupTestPayload,
	SLUG,
	type TestContext,
	waitFor,
} from '../helpers/payload.js'

const VTT = 'WEBVTT\n\n00:00.000 --> 00:01.000\nHello\n'
let ctx: TestContext

beforeAll(async () => {
	ctx = await setupTestPayload()
})
afterAll(async () => {
	await ctx?.cleanup()
})

const captions = CAPABILITIES.captions
const downloads = CAPABILITIES.downloads

describe.skipIf(!captions || !captions.upload)('caption uploads', () => {
	it('uploads a VTT file (multipart) and mirrors captions onto the doc', async () => {
		const { doc } = await createVideoDoc(ctx)
		const form = new FormData()
		form.append('file', new Blob([VTT], { type: 'text/vtt' }), 'en.vtt')
		const res = await ctx.api('PUT', `/${SLUG}/${doc.id}/captions/en`, { as: 'editor', body: form })
		expect(res.status).toBe(200)
		const body = (await res.json()) as any
		expect(body.caption).toMatchObject({ language: 'en' })
		expect(body.captions).toMatchObject([{ language: 'en' }])
		// Ready at once (Cloudflare), or once the provider has fetched the file (Mux).
		expect(['processing', 'ready']).toContain(body.captions[0].status)
		await waitFor(async () => {
			const list = (await (
				await ctx.api('GET', `/${SLUG}/${doc.id}/captions`, { as: 'viewer' })
			).json()) as any
			return list.captions?.[0]?.status === 'ready'
		})
		expect((await getDoc(ctx, doc.id)).captions).toMatchObject([
			{ language: 'en', status: 'ready' },
		])
	})

	it('accepts a raw text/vtt body', async () => {
		const { doc } = await createVideoDoc(ctx)
		const res = await ctx.api('PUT', `/${SLUG}/${doc.id}/captions/pt-BR`, {
			as: 'editor',
			body: VTT,
			headers: { 'content-type': 'text/vtt' },
		})
		expect(res.status).toBe(200)
	})

	it('validates language tags and file contents', async () => {
		const { doc } = await createVideoDoc(ctx)
		const bad = (path: string, body: string) =>
			ctx.api('PUT', `/${SLUG}/${doc.id}/captions/${path}`, {
				as: 'editor',
				body,
				headers: { 'content-type': 'text/vtt' },
			})
		expect((await bad('not_a_lang!', VTT)).status).toBe(400)
		expect((await bad('en', 'just text')).status).toBe(400)
		expect((await bad('en', '')).status).toBe(400)
	})

	it('rejects caption files over 10MB', async () => {
		const { doc } = await createVideoDoc(ctx)
		const big = `WEBVTT\n\n${'x'.repeat(10 * 1024 * 1024)}`
		const res = await ctx.api('PUT', `/${SLUG}/${doc.id}/captions/en`, {
			as: 'editor',
			body: big,
			headers: { 'content-type': 'text/vtt' },
		})
		expect(res.status).toBe(413)
	})

	it('requires update access to change captions', async () => {
		const { doc } = await createVideoDoc(ctx)
		const res = await ctx.api('PUT', `/${SLUG}/${doc.id}/captions/en`, {
			as: 'viewer',
			body: VTT,
			headers: { 'content-type': 'text/vtt' },
		})
		expect(res.status).toBe(403)
	})
})

describe.skipIf(!captions || !captions.generate)('generated captions', () => {
	it('generates captions, lists and deletes them', async () => {
		const { doc } = await createVideoDoc(ctx)
		const gen = await ctx.api('POST', `/${SLUG}/${doc.id}/captions/fr/generate`, { as: 'editor' })
		expect(gen.status).toBe(200)
		const { caption } = (await gen.json()) as any
		// The provider names the track: `fr`, or e.g. `fr-auto` on Bunny.
		expect(caption).toMatchObject({ generated: true, language: expect.stringMatching(/^fr\b/) })
		await waitFor(async () => {
			const list = (await (
				await ctx.api('GET', `/${SLUG}/${doc.id}/captions`, { as: 'viewer' })
			).json()) as any
			return list.captions[0]?.status === 'ready' && list.captions[0]?.language === caption.language
		})
		const del = await ctx.api('DELETE', `/${SLUG}/${doc.id}/captions/${caption.language}`, {
			as: 'editor',
		})
		expect(((await del.json()) as any).captions).toEqual([])
		expect((await getDoc(ctx, doc.id)).captions).toEqual([])
		expect((await ctx.api('POST', `/${SLUG}/${doc.id}/captions/en/generate`)).status).toBe(403)
	})
})

describe.skipIf(!captions)('captions without a video', () => {
	it('returns 409 for documents without a video', async () => {
		const empty = await ctx.payload.create({
			collection: SLUG,
			data: { title: 'x' } as never,
			overrideAccess: true,
		})
		expect((await ctx.api('GET', `/${SLUG}/${empty.id}/captions`, { as: 'admin' })).status).toBe(
			409,
		)
	})
})

describe.skipIf(!downloads || downloads.managed !== 'video')('downloads', () => {
	const types = downloads ? downloads.types : []

	it.skipIf(!types.includes('default'))(
		'creates an MP4 download, tracks it to ready and exposes it in playback',
		async () => {
			const { doc } = await createVideoDoc(ctx)
			const res = await ctx.api('POST', `/${SLUG}/${doc.id}/downloads`, {
				as: 'editor',
				body: { type: 'default' },
			})
			expect(res.status).toBe(201)
			expect(((await res.json()) as any).downloads.default.status).toBe('processing')
			expect((await getDoc(ctx, doc.id)).downloads).toMatchObject({ mp4: 'processing' })

			await waitFor(async () => {
				const body = (await (
					await ctx.api('GET', `/${SLUG}/${doc.id}/downloads`, { as: 'viewer' })
				).json()) as any
				return body.downloads.default?.status === 'ready'
			})
			expect((await getDoc(ctx, doc.id)).downloads).toMatchObject({ mp4: 'ready', mp4Percent: 100 })

			const playback = (await (await ctx.api('GET', `/${SLUG}/${doc.id}/playback`)).json()) as any
			expect((await fetch(playback.urls.downloadMp4)).status).toBe(200)
		},
	)

	it.skipIf(!types.includes('audio'))('creates and deletes audio downloads', async () => {
		const { doc } = await createVideoDoc(ctx)
		expect(
			(
				await ctx.api('POST', `/${SLUG}/${doc.id}/downloads`, {
					as: 'editor',
					body: { type: 'audio' },
				})
			).status,
		).toBe(201)
		expect((await getDoc(ctx, doc.id)).downloads).toMatchObject({ audio: 'processing' })
		const del = await ctx.api('DELETE', `/${SLUG}/${doc.id}/downloads/audio`, { as: 'editor' })
		expect(del.status).toBe(200)
		expect(((await del.json()) as any).downloads.audio).toBeUndefined()
		expect((await getDoc(ctx, doc.id)).downloads).toMatchObject({ audio: null })
	})

	it('validates type and access', async () => {
		const { doc } = await createVideoDoc(ctx)
		expect(
			(
				await ctx.api('POST', `/${SLUG}/${doc.id}/downloads`, {
					as: 'editor',
					body: { type: 'gif' },
				})
			).status,
		).toBe(400)
		expect(
			(await ctx.api('DELETE', `/${SLUG}/${doc.id}/downloads/gif`, { as: 'editor' })).status,
		).toBe(400)
		expect(
			(await ctx.api('POST', `/${SLUG}/${doc.id}/downloads`, { as: 'viewer', body: {} })).status,
		).toBe(403)
	})
})
