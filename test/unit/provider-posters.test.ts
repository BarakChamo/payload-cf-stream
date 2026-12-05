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
/**
 * @description Posters and storyboards per provider, against each provider's fake: frame URLs, animated clips,
 * image posters (also handed to the provider's player), Bunny's generated thumbnails and Mux's
 * signed animated clips.
 */
import { defined } from '../helpers/defined.js'
import { urlsOf } from './mux/_helpers.js'

const play = { allowNetwork: false, expiresIn: 600, sign: true }

describe('Cloudflare Stream posters', () => {
	let fake: FakeCloudflareStream
	beforeAll(async () => {
		fake = await new FakeCloudflareStream().start()
	})

	afterAll(async () => {
		await fake.stop()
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

		const still = await urlsOf(
			provider.playback({ ...base, poster: { mode: 'frame', time: 2 } }, play),
		)
		expect(still.poster).toBe(still.thumbnail)
		expect(still.iframe).not.toContain('poster=')

		const clip = await urlsOf(
			provider.playback(
				{ ...base, poster: { clip: { duration: 4, start: 2 }, mode: 'animated' } },
				play,
			),
		)
		const gif = new URL(defined(clip.poster, 'poster'))
		expect(gif.pathname.endsWith('/thumbnails/thumbnail.gif')).toBe(true)
		expect(Object.fromEntries(gif.searchParams)).toStrictEqual({
			duration: '4s',
			fps: '8',
			height: '270',
			time: '2s',
		})
		expect(clip.animated).toBe(clip.poster)
		expect(new URL(clip.iframe).searchParams.get('poster')).toBe(clip.poster)
		const res = await fetch(defined(clip.poster, 'poster'))
		expect(res.headers.get('content-type')).toBe('image/gif')

		const image = await urlsOf(
			provider.playback(
				{ ...base, poster: { imageUrl: 'https://cms.example/media/p.jpg', mode: 'image' } },
				play,
			),
		)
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
		await fake.stop()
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

		const clip = await urlsOf(
			mux.playback(
				{ ...base, poster: { clip: { duration: 3, start: 1.5 }, mode: 'animated' } },
				play,
			),
		)
		const webp = new URL(defined(clip.poster, 'poster'))
		expect(webp.pathname.endsWith('/animated.webp')).toBe(true)
		expect(webp.searchParams.get('start')).toBe('1.5')
		expect(webp.searchParams.get('end')).toBe('4.5')
		expect(new URL(clip.iframe).searchParams.get('poster')).toBe(clip.poster)
		expect(clip.storyboard).toMatch(/\/storyboard\.vtt$/u)
		const storyboard = await fetch(defined(clip.storyboard, 'storyboard'))
		const vtt = await storyboard.text()
		expect(vtt).toContain('storyboard.jpg#xywh=0,0,160,90')

		const image = await urlsOf(
			mux.playback(
				{ ...base, poster: { imageUrl: 'https://cms.example/p.png', mode: 'image' } },
				play,
			),
		)
		expect(image.poster).toBe('https://cms.example/p.png')
		expect(new URL(defined(image.watch, 'watch URL')).searchParams.get('poster')).toBe(
			'https://cms.example/p.png',
		)
	})

	it('signs the clip range into the animated token of signed videos', async () => {
		const mux = muxVideo({ ...fake.providerOptions, ...fake.localSigningOptions() })
		const { assetId, playbackId } = fake.addAsset({ signedPlayback: true })
		const urls = await urlsOf(
			mux.playback(
				{
					assetId,
					playbackId,
					poster: { clip: { duration: 2, start: 5 }, mode: 'animated' },
					signedPlayback: true,
				},
				play,
			),
		)
		const token = defined(
			new URL(defined(urls.poster, 'poster')).searchParams.get('token'),
			'token',
		)
		expect(decodeMuxToken(token).payload).toMatchObject({ aud: 'g', end: 7, start: 5 })
		expect(new URL(urls.iframe).searchParams.get('poster')).toBe(urls.poster)
		expect(new URL(defined(urls.storyboard, 'storyboard')).searchParams.get('token')).toMatch(/\S/u)
		const poster = await fetch(defined(urls.poster, 'poster'))
		expect(poster.status).toBe(200)
	})
})

describe('Bunny Stream posters', () => {
	let fake: FakeBunnyStream
	beforeAll(async () => {
		fake = await new FakeBunnyStream().start()
	})

	afterAll(async () => {
		await fake.stop()
	})

	it('offers its five generated thumbnails and applies the chosen one', async () => {
		const bunny = bunnyStream(fake.providerOptions)
		const { assetId } = fake.addAsset()
		const asset = defined(await bunny.getAsset({ assetId }), 'asset')
		const choices = bunny.posterChoices({
			assetId,
			providerData: asset.providerData,
			signedPlayback: false,
		})
		expect(choices.map((u) => u.split('/').pop())).toStrictEqual([
			'thumbnail_1.jpg',
			'thumbnail_2.jpg',
			'thumbnail_3.jpg',
			'thumbnail_4.jpg',
			'thumbnail_5.jpg',
		])

		// Bunny copies the chosen thumbnail to a new file name, which playback then follows.
		const updated = defined(
			await bunny.updateAsset({ assetId }, { poster: { choice: 3 } }),
			'updated asset',
		)
		const fakeVideo = defined(fake.videos.get(assetId), 'fake video')
		expect(fakeVideo.thumbnailSource).toBe('thumbnail_3.jpg')
		expect(fakeVideo.thumbnailFileName).toMatch(/^thumbnail_[0-9a-f]{8}\.jpg$/u)
		const urls = await urlsOf(
			bunny.playback({ assetId, providerData: updated.providerData, signedPlayback: false }, play),
		)
		expect(urls.thumbnail.endsWith(`/${fakeVideo.thumbnailFileName}`)).toBe(true)
		expect(urls.poster).toBe(urls.thumbnail)
		await expect(bunny.updateAsset({ assetId }, { poster: { choice: 6 } })).rejects.toThrow(
			/1 to 5/u,
		)
	})

	it('sets image posters at Bunny (public URLs only) and uses its own animated preview', async () => {
		const bunny = bunnyStream(fake.providerOptions)
		const { assetId } = fake.addAsset()
		await bunny.updateAsset({ assetId }, { poster: { imageUrl: 'https://cms.example/p.jpg' } })
		expect(defined(fake.videos.get(assetId), 'fake video').customThumbnailUrl).toBe(
			'https://cms.example/p.jpg',
		)
		await expect(
			bunny.updateAsset({ assetId }, { poster: { imageUrl: 'http://localhost:3000/p.jpg' } }),
		).rejects.toThrow(/Failed to download the thumbnail image/u)

		const animated = await urlsOf(
			bunny.playback(
				{
					assetId,
					poster: { clip: { duration: 3, start: 0 }, mode: 'animated' },
					signedPlayback: false,
				},
				play,
			),
		)
		expect(defined(animated.poster, 'poster').endsWith('/preview.webp')).toBe(true)
		expect(animated.storyboard).toBeUndefined()
	})
})
