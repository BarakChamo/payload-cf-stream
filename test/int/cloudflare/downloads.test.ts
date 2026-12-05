/**
 * @description Cloudflare caption and download specifics: what reaches the Stream API and the
 * delivery URLs.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createVideoDoc, setupCloudflarePayload, SLUG, waitFor } from '../../helpers/payload.js'

const VTT = 'WEBVTT\n\n00:00.000 --> 00:01.000\nHello\n'
let ctx: Awaited<ReturnType<typeof setupCloudflarePayload>>

beforeAll(async () => {
	ctx = await setupCloudflarePayload()
})
afterAll(async () => {
	await ctx?.cleanup()
})

describe('Cloudflare captions', () => {
	it('uploads the VTT to the video and maps Cloudflare caption states', async () => {
		const { assetId, doc } = await createVideoDoc(ctx)
		const res = await ctx.api('PUT', `/${SLUG}/${doc.id}/captions/en`, {
			as: 'editor',
			body: VTT,
			headers: { 'content-type': 'text/vtt' },
		})
		expect(((await res.json()) as any).captions).toEqual([
			{ generated: false, label: 'en', language: 'en', status: 'ready' },
		])
		expect(ctx.fake.videos.get(assetId)!.captions).toHaveLength(1)

		const gen = await ctx.api('POST', `/${SLUG}/${doc.id}/captions/fr/generate`, { as: 'editor' })
		// Cloudflare's `inprogress` is `processing` in the neutral shape.
		expect(((await gen.json()) as any).caption).toMatchObject({
			generated: true,
			status: 'processing',
		})
		// The fake finishes generating after a short delay, so on a slow machine it may already be ready.
		const generated = () =>
			ctx.fake.videos.get(assetId)!.captions.find((c) => c.language === 'fr')?.status
		expect(['inprogress', 'ready']).toContain(generated())
		await waitFor(() => generated() === 'ready')
	})
})

describe('Cloudflare downloads', () => {
	it('exposes the MP4 download URL on the delivery host once ready', async () => {
		const { assetId, doc } = await createVideoDoc(ctx)
		await ctx.api('POST', `/${SLUG}/${doc.id}/downloads`, { as: 'editor', body: { type: 'mp4' } })
		expect(ctx.fake.videos.get(assetId)!.downloads.default).toBeDefined()
		await waitFor(async () => {
			const body = (await (
				await ctx.api('GET', `/${SLUG}/${doc.id}/downloads`, { as: 'viewer' })
			).json()) as any
			return body.downloads.default?.status === 'ready'
		})
		const playback = (await (await ctx.api('GET', `/${SLUG}/${doc.id}/playback`)).json()) as any
		expect(playback.urls.downloadMp4).toBe(
			`${ctx.fake.deliveryBaseUrl}/${assetId}/downloads/default.mp4`,
		)
		const downloads = (await (
			await ctx.api('GET', `/${SLUG}/${doc.id}/downloads`, { as: 'viewer' })
		).json()) as any
		expect(downloads.downloads.default).toEqual({
			percent: 100,
			status: 'ready',
			url: `${ctx.fake.deliveryBaseUrl}/${assetId}/downloads/default.mp4`,
		})
	})

	it('deletes audio downloads at Cloudflare', async () => {
		const { assetId, doc } = await createVideoDoc(ctx)
		await ctx.api('POST', `/${SLUG}/${doc.id}/downloads`, { as: 'editor', body: { type: 'audio' } })
		expect(ctx.fake.videos.get(assetId)!.downloads.audio).toBeDefined()
		await ctx.api('DELETE', `/${SLUG}/${doc.id}/downloads/audio`, { as: 'editor' })
		expect(ctx.fake.videos.get(assetId)!.downloads.audio).toBeUndefined()
	})
})
