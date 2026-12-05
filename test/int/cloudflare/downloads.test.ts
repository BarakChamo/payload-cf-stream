import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import type { CaptionTrack, Downloads } from '../../../src/core/provider.js'
import type { VideoPlayback } from '../../../src/types.js'
/**
 * @description Cloudflare caption and download specifics: what reaches the Stream API and the
 * delivery URLs.
 */
import { defined } from '../../helpers/defined.js'
import { createVideoDoc, setupCloudflarePayload, SLUG, waitFor } from '../../helpers/payload.js'
import { cleanup, json } from '../_helpers.js'

let ctx: Awaited<ReturnType<typeof setupCloudflarePayload>>

/** @description The fake's record of a video. */
const video = (assetId: string) => defined(ctx.fake.videos.get(assetId), `video ${assetId}`)

const listDownloads = async (id: number | string) => {
	const res = await ctx.api('GET', `/${SLUG}/${id}/downloads`, { as: 'viewer' })
	return json<{ downloads: Downloads }>(res)
}

const VTT = 'WEBVTT\n\n00:00.000 --> 00:01.000\nHello\n'

beforeAll(async () => {
	ctx = await setupCloudflarePayload()
})

afterAll(async () => {
	await cleanup(ctx)
})

describe('Cloudflare captions', () => {
	it('uploads the VTT to the video and maps Cloudflare caption states', async () => {
		const { assetId, doc } = await createVideoDoc(ctx)
		const res = await ctx.api('PUT', `/${SLUG}/${doc.id}/captions/en`, {
			as: 'editor',
			body: VTT,
			headers: { 'content-type': 'text/vtt' },
		})
		const { captions } = await json<{ captions: CaptionTrack[] }>(res)
		expect(captions).toStrictEqual([
			{ generated: false, label: 'en', language: 'en', status: 'ready' },
		])
		expect(video(assetId).captions).toHaveLength(1)

		const gen = await ctx.api('POST', `/${SLUG}/${doc.id}/captions/fr/generate`, { as: 'editor' })
		// Cloudflare's `inprogress` is `processing` in the neutral shape.
		const { caption } = await json<{ caption: CaptionTrack }>(gen)
		expect(caption).toMatchObject({
			generated: true,
			status: 'processing',
		})
		// The fake finishes generating after a short delay, so on a slow machine it may already be ready.
		const generated = () => video(assetId).captions.find((c) => c.language === 'fr')?.status
		expect(['inprogress', 'ready']).toContain(generated())
		await waitFor(() => generated() === 'ready')
	})
})

describe('Cloudflare downloads', () => {
	it('exposes the MP4 download URL on the delivery host once ready', async () => {
		const { assetId, doc } = await createVideoDoc(ctx)
		await ctx.api('POST', `/${SLUG}/${doc.id}/downloads`, { as: 'editor', body: { type: 'mp4' } })
		expect(video(assetId).downloads.default).toBeDefined()
		await waitFor(async () => {
			const body = await listDownloads(doc.id)
			return body.downloads.default?.status === 'ready'
		})
		const playbackRes = await ctx.api('GET', `/${SLUG}/${doc.id}/playback`)
		const playback = await json<VideoPlayback>(playbackRes)
		expect(playback.urls?.downloadMp4).toBe(
			`${ctx.fake.deliveryBaseUrl}/${assetId}/downloads/default.mp4`,
		)
		const downloads = await listDownloads(doc.id)
		expect(downloads.downloads.default).toStrictEqual({
			percent: 100,
			status: 'ready',
			url: `${ctx.fake.deliveryBaseUrl}/${assetId}/downloads/default.mp4`,
		})
	})

	it('deletes audio downloads at Cloudflare', async () => {
		const { assetId, doc } = await createVideoDoc(ctx)
		await ctx.api('POST', `/${SLUG}/${doc.id}/downloads`, { as: 'editor', body: { type: 'audio' } })
		expect(video(assetId).downloads.audio).toBeDefined()
		await ctx.api('DELETE', `/${SLUG}/${doc.id}/downloads/audio`, { as: 'editor' })
		expect(video(assetId).downloads.audio).toBeUndefined()
	})
})
