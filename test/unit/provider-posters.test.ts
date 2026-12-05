/**
 * @description Posters and storyboards per provider, against each provider's fake: frame URLs, animated clips,
 * image posters (also handed to the provider's player), Bunny's generated thumbnails and Mux's
 * signed animated clips.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { bunnyStream } from '../../src/providers/bunny/provider.js'
import { cloudflareStream } from '../../src/providers/cloudflare/provider.js'
import { frameUrl as cfFrameUrl } from '../../src/providers/cloudflare/urls.js'
import { muxVideo } from '../../src/providers/mux/provider.js'
import { decodeMuxToken } from '../../src/providers/mux/signing.js'
import { muxFrameUrl } from '../../src/providers/mux/urls.js'
import { FakeBunnyStream } from '../../src/testing/bunny.js'
import { FakeCloudflareStream } from '../../src/testing/cloudflare.js'
import { FakeMux } from '../../src/testing/mux.js'

const play = { allowNetwork: false, expiresIn: 600, sign: true }

describe('Cloudflare Stream posters', () => {
	let fake: FakeCloudflareStream
	beforeAll(async () => {
		fake = await new FakeCloudflareStream().start()
	})

	afterAll(async () => {
		await fake?.stop()
	})

	it('addresses any frame by time, for uids and signed tokens', () => {
		expect(
			cfFrameUrl('https://c.example/uid1/thumbnails/thumbnail.jpg', 12.345, { height: 90 }),
		).toBe('https://c.example/uid1/thumbnails/thumbnail.jpg?time=12.35s&height=90')
		expect(cfFrameUrl('https://c.example/eyJtoken/thumbnails/thumbnail.gif?time=1s', 3)).toBe(
			'https://c.example/eyJtoken/thumbnails/thumbnail.jpg?time=3s',
		)
	})

	it('shows the still frame by default, an animated clip as a GIF, and images (also in the player)', async () => {
		const provider = cloudflareStream(fake.providerOptions)
		const { assetId } = fake.addAsset()
		const base = { assetId, signedPlayback: false }

		const still = (await provider.playback({ ...base, poster: { mode: 'frame', time: 2 } }, play))
			.urls!
		expect(still.poster).toBe(still.thumbnail)
		expect(still.iframe).not.toContain('poster=')

		const clip = (
			await provider.playback(
				{ ...base, poster: { clip: { duration: 4, start: 2 }, mode: 'animated' } },
				play,
			)
		).urls!
		const gif = new URL(clip.poster!)
		expect(gif.pathname.endsWith('/thumbnails/thumbnail.gif')).toBe(true)
		expect(Object.fromEntries(gif.searchParams)).toEqual({
			duration: '4s',
			fps: '8',
			height: '270',
			time: '2s',
		})
		expect(clip.animated).toBe(clip.poster)
		expect(new URL(clip.iframe).searchParams.get('poster')).toBe(clip.poster)
		const res = await fetch(clip.poster!)
		expect(res.headers.get('content-type')).toBe('image/gif')

		const image = (
			await provider.playback(
				{ ...base, poster: { imageUrl: 'https://cms.example/media/p.jpg', mode: 'image' } },
				play,
			)
		).urls!
		expect(image.poster).toBe('https://cms.example/media/p.jpg')
		expect(new URL(image.iframe).searchParams.get('poster')).toBe('https://cms.example/media/p.jpg')
		expect(image.thumbnail).toBe(still.thumbnail)
	})
})

describe('Mux posters', () => {
	let fake: FakeMux
	beforeAll(async () => {
		fake = await new FakeMux().start()
	})

	afterAll(async () => {
		await fake?.stop()
	})

	it('addresses frames by time on public playback ids only', () => {
		expect(muxFrameUrl('https://image.mux.com/p/thumbnail.jpg', 3.21, { height: 90 })).toBe(
			'https://image.mux.com/p/thumbnail.jpg?time=3.21&height=90',
		)
		expect(muxFrameUrl('https://image.mux.com/p/thumbnail.jpg?token=abc', 3)).toBe(
			'https://image.mux.com/p/thumbnail.jpg?token=abc',
		)
	})

	it('serves clips as animated WebP, passes custom posters to Mux Player, and exposes the storyboard', async () => {
		const mux = muxVideo(fake.providerOptions)
		const { assetId, playbackId } = fake.addAsset()
		const base = { assetId, playbackId, signedPlayback: false }

		const clip = (
			await mux.playback(
				{ ...base, poster: { clip: { duration: 3, start: 1.5 }, mode: 'animated' } },
				play,
			)
		).urls!
		const webp = new URL(clip.poster!)
		expect(webp.pathname.endsWith('/animated.webp')).toBe(true)
		expect(webp.searchParams.get('start')).toBe('1.5')
		expect(webp.searchParams.get('end')).toBe('4.5')
		expect(new URL(clip.iframe).searchParams.get('poster')).toBe(clip.poster)
		expect(clip.storyboard).toMatch(/\/storyboard\.vtt$/)
		const vtt = await (await fetch(clip.storyboard!)).text()
		expect(vtt).toContain('storyboard.jpg#xywh=0,0,160,90')

		const image = (
			await mux.playback(
				{ ...base, poster: { imageUrl: 'https://cms.example/p.png', mode: 'image' } },
				play,
			)
		).urls!
		expect(image.poster).toBe('https://cms.example/p.png')
		expect(new URL(image.watch!).searchParams.get('poster')).toBe('https://cms.example/p.png')
	})

	it('signs the clip range into the animated token of signed videos', async () => {
		const mux = muxVideo({ ...fake.providerOptions, ...fake.localSigningOptions() })
		const { assetId, playbackId } = fake.addAsset({ signedPlayback: true })
		const urls = (
			await mux.playback(
				{
					assetId,
					playbackId,
					poster: { clip: { duration: 2, start: 5 }, mode: 'animated' },
					signedPlayback: true,
				},
				play,
			)
		).urls!
		const token = new URL(urls.poster!).searchParams.get('token')!
		expect(decodeMuxToken(token).payload).toMatchObject({ aud: 'g', end: 7, start: 5 })
		expect(new URL(urls.iframe).searchParams.get('poster')).toBe(urls.poster)
		expect(new URL(urls.storyboard!).searchParams.get('token')).toBeTruthy()
		expect((await fetch(urls.poster!)).status).toBe(200)
	})
})

describe('Bunny Stream posters', () => {
	let fake: FakeBunnyStream
	beforeAll(async () => {
		fake = await new FakeBunnyStream().start()
	})

	afterAll(async () => {
		await fake?.stop()
	})

	it('offers its five generated thumbnails and applies the chosen one', async () => {
		const bunny = bunnyStream(fake.providerOptions)
		const { assetId } = fake.addAsset()
		const asset = (await bunny.getAsset({ assetId }))!
		const choices = bunny.posterChoices({
			assetId,
			providerData: asset.providerData,
			signedPlayback: false,
		})
		expect(choices.map((u) => u.split('/').pop())).toEqual([
			'thumbnail_1.jpg',
			'thumbnail_2.jpg',
			'thumbnail_3.jpg',
			'thumbnail_4.jpg',
			'thumbnail_5.jpg',
		])

		// Bunny copies the chosen thumbnail to a new file name, which playback then follows.
		const updated = (await bunny.updateAsset({ assetId }, { poster: { choice: 3 } }))!
		const fakeVideo = fake.videos.get(assetId)!
		expect(fakeVideo.thumbnailSource).toBe('thumbnail_3.jpg')
		expect(fakeVideo.thumbnailFileName).toMatch(/^thumbnail_[0-9a-f]{8}\.jpg$/)
		const urls = (
			await bunny.playback(
				{ assetId, providerData: updated.providerData, signedPlayback: false },
				play,
			)
		).urls!
		expect(urls.thumbnail.endsWith(`/${fakeVideo.thumbnailFileName}`)).toBe(true)
		expect(urls.poster).toBe(urls.thumbnail)
		await expect(bunny.updateAsset({ assetId }, { poster: { choice: 6 } })).rejects.toThrow(
			/1 to 5/,
		)
	})

	it('sets image posters at Bunny (public URLs only) and uses its own animated preview', async () => {
		const bunny = bunnyStream(fake.providerOptions)
		const { assetId } = fake.addAsset()
		await bunny.updateAsset({ assetId }, { poster: { imageUrl: 'https://cms.example/p.jpg' } })
		expect(fake.videos.get(assetId)!.customThumbnailUrl).toBe('https://cms.example/p.jpg')
		await expect(
			bunny.updateAsset({ assetId }, { poster: { imageUrl: 'http://localhost:3000/p.jpg' } }),
		).rejects.toThrow()

		const animated = (
			await bunny.playback(
				{
					assetId,
					poster: { clip: { duration: 3, start: 0 }, mode: 'animated' },
					signedPlayback: false,
				},
				play,
			)
		).urls!
		expect(animated.poster!.endsWith('/preview.webp')).toBe(true)
		expect(animated.storyboard).toBeUndefined()
	})
})
