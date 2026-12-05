import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { getVideo } from '../../../src/index.js'
/**
 * @description Mux-specific features: captions fetched from the plugin's signed source URL, static
 * renditions and cursor-paged adoption. Signed playback is in signed-playback.test.ts.
 */
import { defined } from '../../helpers/defined.js'
import { createVideoDoc, SLUG, waitFor } from '../../helpers/payload.js'
import { asDoc, cleanup, json } from '../_helpers.js'
import { fetchStatus, playback, setupMuxPlayback, token } from './_mux.js'
import type { MuxContext } from './_mux.js'

const VTT = 'WEBVTT\n\n00:00.000 --> 00:01.000\nHello\n'
let ctx: MuxContext

beforeAll(async () => {
	ctx = await setupMuxPlayback()
})

afterAll(async () => {
	await cleanup(ctx)
})

interface DownloadState {
	percent?: null | number
	status?: string
	url?: null | string
}
type Downloads = Record<string, DownloadState | undefined>

const statusOf = async (
	method: string,
	path: string,
	options?: Parameters<MuxContext['api']>[2],
): Promise<number> => {
	const res = await ctx.api(method, path, options ?? { as: 'editor' })
	return res.status
}

const asset = (assetId: string) => defined(ctx.fake.assets.get(assetId), `asset ${assetId}`)

/** @description The asset's text tracks at the fake. */
const textTracks = (assetId: string) =>
	defined(asset(assetId).tracks, 'the tracks').filter((t) => t.type === 'text')

/** @description The resolutions of the asset's static renditions at the fake. */
const renditions = (assetId: string) =>
	defined(
		defined(asset(assetId).static_renditions, 'the static renditions').files,
		'the files',
	).map((f) => f.resolution)

/** @description Whether the video's first caption track is ready. */
const firstCaptionReady = async (id: number | string): Promise<boolean> => {
	const res = await ctx.api('GET', `/${SLUG}/${id}/captions`, { as: 'viewer' })
	const list = await json<{ captions: { status?: string }[] }>(res)
	return list.captions[0]?.status === 'ready'
}

/** @description The video's downloads, as a viewer sees them. */
const downloadsOf = async (id: number | string): Promise<Downloads> => {
	const res = await ctx.api('GET', `/${SLUG}/${id}/downloads`, { as: 'viewer' })
	const list = await json<{ downloads: Downloads }>(res)
	return list.downloads
}

/** @description Whether the MP4 and audio downloads are both ready. */
const bothDownloadsReady = async (id: number | string): Promise<boolean> => {
	const downloads = await downloadsOf(id)
	return downloads.default?.status === 'ready' && downloads.audio?.status === 'ready'
}

describe('captions', () => {
	it('adds text tracks from a signed URL the plugin serves, and replaces a language', async () => {
		const { assetId, doc } = await createVideoDoc(ctx)
		const res = await ctx.api('PUT', `/${SLUG}/${doc.id}/captions/en`, {
			as: 'editor',
			body: VTT,
			headers: { 'content-type': 'text/vtt' },
		})
		expect(res.status).toBe(200)
		const added = await json<{ caption: unknown }>(res)
		expect(added.caption).toMatchObject({
			generated: false,
			label: 'English',
			language: 'en',
		})

		const source = defined(
			ctx.fake.trackSources.find((s) => s.assetId === assetId),
			'the track source',
		)
		expect(source.url).toMatch(
			/^http:\/\/localhost:3000\/api\/videos\/caption-source\/[a-f0-9]{32}\.vtt\?expires=\d+&sig=/u,
		)
		const served = await ctx.api('GET', source.url.replace('http://localhost:3000/api', ''))
		expect(served.status).toBe(200)
		await expect(served.text()).resolves.toBe(VTT)

		await ctx.api('PUT', `/${SLUG}/${doc.id}/captions/en`, {
			as: 'editor',
			body: VTT,
			headers: { 'content-type': 'text/vtt' },
		})
		const tracks = textTracks(assetId)
		expect(tracks).toHaveLength(1)
		expect(defined(tracks[0], 'the text track').id).not.toBe(source.trackId)

		await waitFor(async () => firstCaptionReady(doc.id))
		await expect(statusOf('DELETE', `/${SLUG}/${doc.id}/captions/en`)).resolves.toBe(200)
		expect(textTracks(assetId)).toStrictEqual([])
	})

	it('generates captions from the audio track, in the languages Mux supports', async () => {
		const { assetId, doc } = await createVideoDoc(ctx)
		const res = await ctx.api('POST', `/${SLUG}/${doc.id}/captions/es/generate`, { as: 'editor' })
		expect(res.status).toBe(200)
		const generated = await json<{ caption: unknown }>(res)
		expect(generated.caption).toMatchObject({
			generated: true,
			language: 'es',
			status: 'processing',
		})
		expect(
			ctx.fake.requests.some(
				(r) => r.path === `/video/v1/assets/${assetId}/tracks/${assetId}-audio/generate-subtitles`,
			),
		).toBe(true)
		await expect(statusOf('POST', `/${SLUG}/${doc.id}/captions/ja/generate`)).resolves.toBe(400)
	})
})

describe('downloads (static renditions)', () => {
	it('creates highest.mp4 and audio.m4a, exposes the MP4 in playback and removes them', async () => {
		const { assetId, doc } = await createVideoDoc(ctx, { signedPlayback: true })
		const created = await ctx.api('POST', `/${SLUG}/${doc.id}/downloads`, {
			as: 'editor',
			body: { type: 'default' },
		})
		expect(created.status).toBe(201)
		const createdBody = await json<{ downloads: Downloads }>(created)
		expect(createdBody.downloads).toMatchObject({
			default: { status: 'processing' },
		})
		// Creating it again is a no-op.
		await expect(
			statusOf('POST', `/${SLUG}/${doc.id}/downloads`, {
				as: 'editor',
				body: { type: 'default' },
			}),
		).resolves.toBe(201)
		await ctx.api('POST', `/${SLUG}/${doc.id}/downloads`, { as: 'editor', body: { type: 'audio' } })
		expect(renditions(assetId)).toStrictEqual(['highest', 'audio-only'])

		await waitFor(async () => bothDownloadsReady(doc.id))
		const body = await playback(ctx, doc.id)
		const playbackId = defined(doc.playbackId, 'the playback id')
		expect(body.urls.downloadMp4).toMatch(
			new RegExp(`/stream/${playbackId}/highest\\.mp4\\?token=`, 'u'),
		)
		expect(token(body.urls.downloadMp4).aud).toBe('v')
		await expect(fetchStatus(body.urls.downloadMp4)).resolves.toBe(200)

		await expect(statusOf('DELETE', `/${SLUG}/${doc.id}/downloads/audio`)).resolves.toBe(200)
		expect(renditions(assetId)).toStrictEqual(['highest'])
	})

	it('shows the MP4s of an adopted asset on the deprecated mp4_support, and explains why they cannot be changed here', async () => {
		const { assetId, doc } = await createVideoDoc(ctx)
		ctx.fake.setMp4Support(assetId, 'capped-1080p', 'preparing')
		await expect(downloadsOf(doc.id)).resolves.toStrictEqual({
			default: { percent: null, status: 'processing', url: null },
		})
		ctx.fake.setMp4Support(assetId, 'capped-1080p', 'ready')
		const ready = await downloadsOf(doc.id)
		expect(ready).toMatchObject({ default: { status: 'ready' } })
		expect(ready.default?.url).toMatch(/\/capped-1080p\.mp4$/u)
		// Synced from the provider data: playback offers the legacy file.
		await ctx.api('POST', `/${SLUG}/${doc.id}/sync`, { as: 'admin' })
		const { urls } = await playback(ctx, doc.id)
		expect(urls.downloadMp4).toMatch(/\/capped-1080p\.mp4$/u)

		for (const res of [
			await ctx.api('POST', `/${SLUG}/${doc.id}/downloads`, {
				as: 'editor',
				body: { type: 'audio' },
			}),
			await ctx.api('DELETE', `/${SLUG}/${doc.id}/downloads/default`, { as: 'editor' }),
		]) {
			expect(res.status).toBe(409)
			expect(JSON.stringify(await json<unknown>(res))).toMatch(
				/deprecated `mp4_support`.*mp4_support.*none/u,
			)
		}
		expect(ctx.fake.assets.get(assetId)).toMatchObject({
			mp4_support: 'capped-1080p',
			static_renditions: { status: 'ready' },
		})
	})
})

describe('adopting an existing environment', () => {
	it('pages through every asset with Mux cursors', async () => {
		const before = ctx.fake.assets.size
		for (let i = 0; i < 205; i += 1) {
			ctx.fake.addAsset({
				createdAt: new Date(Date.UTC(2024, 0, 1, 0, 0, i)).toISOString(),
				title: `Old ${i}`,
			})
		}
		const result = await getVideo(ctx.payload).adoptExisting()
		expect(result.created).toBe(205 + before - result.skipped)
		const cursors = ctx.fake.requests.filter((r) => r.path.startsWith('/video/v1/assets?'))
		expect(cursors.length).toBeGreaterThanOrEqual(3)
		expect(cursors.slice(1).every((r) => r.path.includes('cursor='))).toBe(true)
		const adopted = await ctx.payload.find({
			collection: SLUG,
			overrideAccess: true,
			where: { title: { equals: 'Old 7' } },
		})
		expect(adopted.docs[0]).toMatchObject({ provider: 'mux', status: 'ready' })
		expect(asDoc(adopted.docs[0]).playbackId).toMatch(/./u)
	})
})
