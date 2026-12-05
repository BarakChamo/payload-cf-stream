/**
 * @description Mux-specific playback and features: signed playback by playback id swap, one token
 * per audience, captions fetched from the plugin's signed source URL, static renditions and
 * cursor-paged adoption.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { getVideo } from '../../../src/index.js'
import { decodeMuxToken } from '../../../src/providers/mux/signing.js'
import { createVideoDoc, getDoc, setupMuxPayload, SLUG, waitFor } from '../../helpers/payload.js'

const VTT = 'WEBVTT\n\n00:00.000 --> 00:01.000\nHello\n'
let ctx: Awaited<ReturnType<typeof setupMuxPayload>>

beforeAll(async () => {
	ctx = await setupMuxPayload({
		fakeOptions: { hlsFixtureDir: new URL('../../fixtures/hls', import.meta.url).pathname },
		providerOptions: (fake) => fake.localSigningOptions(),
	})
})
afterAll(async () => {
	await ctx?.cleanup()
})

const playback = async (id: number | string) =>
	(await (await ctx.api('GET', `/${SLUG}/${id}/playback`, { as: 'viewer' })).json()) as Record<
		string,
		any
	>

const token = (url: string, param = 'token') =>
	decodeMuxToken(new URL(url).searchParams.get(param)!).payload

describe('signed playback', () => {
	it('turns signing on and off for every video by swapping the playback id (provider setting)', async () => {
		const { assetId, doc } = await createVideoDoc(ctx)
		const publicId = doc.playbackId!
		const open = await playback(doc.id)
		expect(open).toMatchObject({ playbackId: publicId, signed: false })
		expect((await fetch(open.urls.hls)).status).toBe(200)

		// Editors can't sign a single video.
		expect(
			(
				await ctx.api('PATCH', `/${SLUG}/${doc.id}`, {
					as: 'editor',
					body: { signedPlayback: true },
				})
			).status,
		).toBe(200)
		expect((await getDoc(ctx, doc.id)).signedPlayback).toBe(false)

		const options = ctx.provider.options as { signedPlayback?: boolean }
		options.signedPlayback = true
		try {
			expect((await getVideo(ctx.payload).applySigning()).updated).toBeGreaterThanOrEqual(1)
			const signedDoc = await getDoc(ctx, doc.id)
			expect(signedDoc.signedPlayback).toBe(true)
			expect(signedDoc.playbackId).not.toBe(publicId)
			expect(ctx.fake.assets.get(assetId)!.playback_ids).toEqual([
				{ id: signedDoc.playbackId, policy: 'signed' },
			])

			const signed = await playback(doc.id)
			expect(signed).toMatchObject({ playbackId: signedDoc.playbackId, signed: true })
			expect((await fetch(signed.urls.hls)).status).toBe(200)
			expect((await fetch(open.urls.hls)).status).toBe(404) // the old public id is gone
			expect((await fetch(signed.urls.hls.split('?')[0])).status).toBe(403) // no token

			options.signedPlayback = false
			await getVideo(ctx.payload).applySigning()
			const reopened = await getDoc(ctx, doc.id)
			expect(reopened.playbackId).not.toBe(signedDoc.playbackId)
			expect((await playback(doc.id)).signed).toBe(false)
		} finally {
			options.signedPlayback = undefined
		}
	})

	it('signs one token per audience, for as long as the video plus a margin', async () => {
		const { doc } = await createVideoDoc(ctx, { duration: 1800, signedPlayback: true })
		const body = await playback(doc.id)
		const lifetime = (token(body.urls.hls).exp as number) - Math.floor(Date.now() / 1000)
		// coverDuration: 1800 s × 2 + 600 s, above the 3600 s default.
		expect(lifetime).toBeGreaterThan(4100)
		expect(lifetime).toBeLessThanOrEqual(4200)
		expect(token(body.urls.hls)).toMatchObject({ aud: 'v', sub: doc.playbackId })
		expect(token(body.urls.thumbnail)).toMatchObject({ aud: 't', sub: doc.playbackId })
		expect(token(body.urls.animated)).toMatchObject({ aud: 'g', sub: doc.playbackId })
		expect(token(body.urls.iframe, 'playback-token').aud).toBe('v')
		expect(token(body.urls.iframe, 'thumbnail-token').aud).toBe('t')
		expect(token(body.urls.iframe, 'storyboard-token').aud).toBe('s')
		for (const url of [body.urls.hls, body.urls.thumbnail, body.urls.animated, body.urls.iframe]) {
			expect((await fetch(url)).status, url).toBe(200)
		}
		expect(body.urls.dash).toBeUndefined()
	})

	it('signs URLs on reads too (virtual playback field)', async () => {
		const { doc } = await createVideoDoc(ctx, { signedPlayback: true })
		const read = (await (await ctx.api('GET', `/${SLUG}/${doc.id}`)).json()) as Record<string, any>
		expect(read.playback).toMatchObject({ provider: 'mux', signed: true })
		expect((await fetch(read.playback.urls.hls)).status).toBe(200)
	})

	it('serves the HLS fixture through playlists that carry the token', async () => {
		const { doc } = await createVideoDoc(ctx, { signedPlayback: true })
		const body = await playback(doc.id)
		const master = await (await fetch(body.urls.hls)).text()
		const variant = master.split('\n').find((l) => l && !l.startsWith('#'))!
		const variantUrl = new URL(variant, body.urls.hls)
		expect(variantUrl.searchParams.get('token')).toBe(
			new URL(body.urls.hls).searchParams.get('token'),
		)
		const media = await (await fetch(variantUrl)).text()
		expect(media).toMatch(/URI="init\.mp4\?token=/)
		const segment = new URL(
			media.split('\n').find((l) => l.includes('.m4s?'))!,
			variantUrl,
		)
		expect((await fetch(segment)).status).toBe(200)
		expect((await fetch(new URL(segment.pathname, segment))).status).toBe(403)
	})
})

describe('captions', () => {
	it('adds text tracks from a signed URL the plugin serves, and replaces a language', async () => {
		const { assetId, doc } = await createVideoDoc(ctx)
		const res = await ctx.api('PUT', `/${SLUG}/${doc.id}/captions/en`, {
			as: 'editor',
			body: VTT,
			headers: { 'content-type': 'text/vtt' },
		})
		expect(res.status).toBe(200)
		expect(((await res.json()) as any).caption).toMatchObject({
			generated: false,
			label: 'English',
			language: 'en',
		})

		const [source] = ctx.fake.trackSources.filter((s) => s.assetId === assetId)
		expect(source!.url).toMatch(
			/^http:\/\/localhost:3000\/api\/videos\/caption-source\/[a-f0-9]{32}\.vtt\?expires=\d+&sig=/,
		)
		const served = await ctx.api('GET', source!.url.replace('http://localhost:3000/api', ''))
		expect(served.status).toBe(200)
		expect(await served.text()).toBe(VTT)

		await ctx.api('PUT', `/${SLUG}/${doc.id}/captions/en`, {
			as: 'editor',
			body: VTT,
			headers: { 'content-type': 'text/vtt' },
		})
		const tracks = ctx.fake.assets.get(assetId)!.tracks!.filter((t) => t.type === 'text')
		expect(tracks).toHaveLength(1)
		expect(tracks[0]!.id).not.toBe(source!.trackId)

		await waitFor(async () => {
			const list = (await (
				await ctx.api('GET', `/${SLUG}/${doc.id}/captions`, { as: 'viewer' })
			).json()) as any
			return list.captions[0]?.status === 'ready'
		})
		expect(
			(await ctx.api('DELETE', `/${SLUG}/${doc.id}/captions/en`, { as: 'editor' })).status,
		).toBe(200)
		expect(ctx.fake.assets.get(assetId)!.tracks!.filter((t) => t.type === 'text')).toEqual([])
	})

	it('generates captions from the audio track, in the languages Mux supports', async () => {
		const { assetId, doc } = await createVideoDoc(ctx)
		const res = await ctx.api('POST', `/${SLUG}/${doc.id}/captions/es/generate`, { as: 'editor' })
		expect(res.status).toBe(200)
		expect(((await res.json()) as any).caption).toMatchObject({
			generated: true,
			language: 'es',
			status: 'processing',
		})
		expect(
			ctx.fake.requests.some(
				(r) => r.path === `/video/v1/assets/${assetId}/tracks/${assetId}-audio/generate-subtitles`,
			),
		).toBe(true)
		expect(
			(await ctx.api('POST', `/${SLUG}/${doc.id}/captions/ja/generate`, { as: 'editor' })).status,
		).toBe(400)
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
		expect(((await created.json()) as any).downloads).toMatchObject({
			default: { status: 'processing' },
		})
		// Creating it again is a no-op.
		expect(
			(
				await ctx.api('POST', `/${SLUG}/${doc.id}/downloads`, {
					as: 'editor',
					body: { type: 'default' },
				})
			).status,
		).toBe(201)
		await ctx.api('POST', `/${SLUG}/${doc.id}/downloads`, { as: 'editor', body: { type: 'audio' } })
		expect(
			ctx.fake.assets.get(assetId)!.static_renditions!.files!.map((f) => f.resolution),
		).toEqual(['highest', 'audio-only'])

		await waitFor(async () => {
			const list = (await (
				await ctx.api('GET', `/${SLUG}/${doc.id}/downloads`, { as: 'viewer' })
			).json()) as any
			return list.downloads.default?.status === 'ready' && list.downloads.audio?.status === 'ready'
		})
		const body = await playback(doc.id)
		expect(body.urls.downloadMp4).toMatch(
			new RegExp(`/stream/${doc.playbackId}/highest\\.mp4\\?token=`),
		)
		expect(token(body.urls.downloadMp4).aud).toBe('v')
		expect((await fetch(body.urls.downloadMp4)).status).toBe(200)

		expect(
			(await ctx.api('DELETE', `/${SLUG}/${doc.id}/downloads/audio`, { as: 'editor' })).status,
		).toBe(200)
		expect(
			ctx.fake.assets.get(assetId)!.static_renditions!.files!.map((f) => f.resolution),
		).toEqual(['highest'])
	})

	it('shows the MP4s of an adopted asset on the deprecated mp4_support, and explains why they cannot be changed here', async () => {
		const { assetId, doc } = await createVideoDoc(ctx)
		ctx.fake.setMp4Support(assetId, 'capped-1080p', 'preparing')
		const list = async () =>
			(
				(await (
					await ctx.api('GET', `/${SLUG}/${doc.id}/downloads`, { as: 'viewer' })
				).json()) as any
			).downloads
		expect(await list()).toEqual({ default: { percent: null, status: 'processing', url: null } })
		ctx.fake.setMp4Support(assetId, 'capped-1080p', 'ready')
		expect(await list()).toMatchObject({
			default: { status: 'ready', url: expect.stringMatching(/\/capped-1080p\.mp4$/) },
		})
		// Synced from the provider data: playback offers the legacy file.
		await ctx.api('POST', `/${SLUG}/${doc.id}/sync`, { as: 'admin' })
		const { urls } = await playback(doc.id)
		expect(urls.downloadMp4).toMatch(/\/capped-1080p\.mp4$/)

		for (const res of [
			await ctx.api('POST', `/${SLUG}/${doc.id}/downloads`, {
				as: 'editor',
				body: { type: 'audio' },
			}),
			await ctx.api('DELETE', `/${SLUG}/${doc.id}/downloads/default`, { as: 'editor' }),
		]) {
			expect(res.status).toBe(409)
			expect(JSON.stringify(await res.json())).toMatch(
				/deprecated `mp4_support`.*mp4_support.*none/,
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
		for (let i = 0; i < 205; i++) {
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
		expect((adopted.docs[0] as any).playbackId).toBeTruthy()
	})
})
