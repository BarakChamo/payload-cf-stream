import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import type { PlaybackUrls } from '../../../src/core/provider.js'
import { parseStoryboardVtt } from '../../../src/core/storyboard.js'
import { bunnyStream } from '../../../src/providers/bunny/provider.js'
import type { BunnyStreamProvider } from '../../../src/providers/bunny/provider.js'
import type { FakeBunnyStream } from '../../../src/testing/bunny.js'
/**
 * @description The provider's playback against the in-process fake, without Payload: unsigned and
 * signed URLs, seek previews and the MP4 fallback.
 */
import { defined } from '../../helpers/defined.js'
import { resetFakeBunny, startFakeBunny } from './_helpers.js'

let fake: FakeBunnyStream
let provider: BunnyStreamProvider

beforeAll(async () => {
	fake = await startFakeBunny()
})

beforeEach(() => {
	provider = resetFakeBunny(fake)
})

afterAll(async () => {
	await fake.stop()
})

/** @description The HTTP status of a GET of `url`. */
const statusOf = async (url: string): Promise<number> => {
	const res = await fetch(url)
	return res.status
}

/** @description Every URL of a playback result. */
const allUrls = (urls: null | PlaybackUrls): string[] => {
	const values: unknown[] = Object.values(defined(urls, 'urls'))
	return values.map((value) => {
		if (typeof value !== 'string') {
			throw new TypeError(`expected a URL, got ${String(value)}`)
		}
		return value
	})
}

/** @description `url` with the extra query parameters a player adds (hls.js with CMCD on). */
const withParams = (url: string) =>
	`${url}${url.includes('?') ? '&' : '?'}CMCD=${encodeURIComponent('bl=21300,sid="x"')}&_=1`

/** @description The seek-preview cues of an unsigned video of `duration` (and size, if known). */
const seekCues = (duration: number, width?: number, height?: number) =>
	parseStoryboardVtt(
		defined(
			provider.storyboardVtt(
				{ assetId: 'g', duration, height, signedPlayback: false, width },
				'https://cdn.test/g/thumbnail.jpg?v=1',
			),
			'storyboardVtt',
		),
	)

describe('playback', () => {
	it('builds unsigned URLs when the library has no token authentication', async () => {
		const { assetId } = fake.addAsset()
		const asset = defined(await provider.getAsset({ assetId }))
		const result = await provider.playback(
			{ assetId, providerData: asset.providerData, signedPlayback: false },
			{ allowNetwork: false, expiresIn: 60, sign: true },
		)
		expect(result).toMatchObject({ signed: false })
		expect(result.urls).toStrictEqual({
			animated: `${fake.cdnBaseUrl}/${assetId}/preview.webp`,
			hls: `${fake.cdnBaseUrl}/${assetId}/playlist.m3u8`,
			iframe: `${fake.url}/embed/${fake.libraryId}/${assetId}?autoplay=false`,
			poster: `${fake.cdnBaseUrl}/${assetId}/thumbnail.jpg`,
			thumbnail: `${fake.cdnBaseUrl}/${assetId}/thumbnail.jpg`,
		})
		for (const url of allUrls(result.urls)) {
			await expect(statusOf(url)).resolves.toBe(200)
		}
	})

	it('signs every URL with the library keys, and withholds them from readers who may not sign', async () => {
		const signing = bunnyStream({ ...fake.providerOptions, ...fake.localSigningOptions() })
		const { assetId } = fake.addAsset()
		const stored = { assetId, signedPlayback: false }
		const result = await signing.playback(stored, {
			allowNetwork: false,
			expiresIn: 120,
			sign: true,
		})
		expect(result.signed).toBe(true)
		expect(result.token).toMatch(/^HS256-/u)
		expect(Date.parse(defined(result.expiresAt)) - Date.now()).toBeLessThanOrEqual(120_000)
		const urls = defined(result.urls)
		expect(urls.hls).toContain('/bcdn_token=HS256-')
		expect(new URL(urls.iframe).searchParams.get('token')).toMatch(/^[0-9a-f]{64}$/u)
		for (const url of allUrls(urls)) {
			await expect(statusOf(url)).resolves.toBe(200)
		}
		// Unsigned URLs no longer work…
		await expect(statusOf(`${fake.cdnBaseUrl}/${assetId}/playlist.m3u8`)).resolves.toBe(403)
		await expect(statusOf(`${fake.url}/embed/${fake.libraryId}/${assetId}`)).resolves.toBe(403)
		// …and readers without playback permission get nothing.
		await expect(
			signing.playback(stored, { allowNetwork: false, expiresIn: 60, sign: false }),
		).resolves.toStrictEqual({ signed: false, urls: null })
		// Docs mirror the library: every video is signed.
		const asset = defined(await signing.getAsset({ assetId }))
		expect(asset.signedPlayback).toBe(true)
	})

	it('lets players add query parameters to signed URLs (token_ignore_params), unless turned off', async () => {
		const { assetId } = fake.addAsset()
		const stored = { assetId, signedPlayback: false }
		const opts = { allowNetwork: false, expiresIn: 120, sign: true }

		const lenientResult = await bunnyStream({
			...fake.providerOptions,
			...fake.localSigningOptions(),
		}).playback(stored, opts)
		const lenient = defined(lenientResult.urls)
		expect(lenient.hls).toContain('&token_ignore_params=true&')
		expect(new URL(lenient.thumbnail).searchParams.get('token_ignore_params')).toBe('true')
		// Hls.js with CMCD on: the playlist and the requests relative to it carry extra parameters.
		await expect(statusOf(withParams(lenient.hls))).resolves.toBe(200)
		const rendition = new URL('video.m3u8', lenient.hls).toString()
		await expect(statusOf(withParams(rendition))).resolves.toBe(200)
		await expect(statusOf(withParams(lenient.thumbnail))).resolves.toBe(200)

		const strictResult = await bunnyStream({
			...fake.providerOptions,
			...fake.localSigningOptions(),
			playback: { ignoreTokenParams: false },
		}).playback(stored, opts)
		const strict = defined(strictResult.urls)
		expect(strict.hls).not.toContain('token_ignore_params')
		await expect(statusOf(strict.hls)).resolves.toBe(200)
		await expect(statusOf(withParams(strict.hls))).resolves.toBe(403)
		await expect(statusOf(withParams(strict.thumbnail))).resolves.toBe(403)
	})

	it('writes seek previews over the seek sprites, signed like the thumbnail', async () => {
		const signing = bunnyStream({ ...fake.providerOptions, ...fake.localSigningOptions() })
		const { assetId } = fake.addAsset()
		const asset = defined(await signing.getAsset({ assetId }))
		const stored = { assetId, duration: 80, providerData: asset.providerData, signedPlayback: true }
		const result = await signing.playback(stored, {
			allowNetwork: false,
			expiresIn: 120,
			sign: true,
		})
		const urls = defined(result.urls)
		const cues = parseStoryboardVtt(defined(signing.storyboardVtt(stored, urls.thumbnail)))
		expect(cues).toHaveLength(40)
		const first = defined(cues[0])
		const last = defined(cues[39])
		expect(new URL(first.url).pathname).toBe(`/cdn/${assetId}/seek/_0.jpg`)
		expect(new URL(last.url).pathname).toBe(`/cdn/${assetId}/seek/_1.jpg`)
		expect(new URL(first.url).searchParams.get('token')).toBe(
			new URL(urls.thumbnail).searchParams.get('token'),
		)
		await expect(statusOf(first.url)).resolves.toBe(200)
		await expect(statusOf(last.url)).resolves.toBe(200)
		await expect(statusOf(`${fake.cdnBaseUrl}/${assetId}/seek/_0.jpg`)).resolves.toBe(403)
		expect(signing.storyboardVtt({ assetId, signedPlayback: true }, urls.thumbnail)).toBeNull()
	})

	it('lays the seek-preview cues out like the real sprites (measured on a live library)', () => {
		// 150 s at 1280×720: 75 frames (Bunny's thumbnailCount), 2 s apart, over 3 sheets of 1800×1008.
		const wide = seekCues(150, 1280, 720)
		expect(wide).toHaveLength(75)
		expect(wide[0]).toStrictEqual({
			end: 2,
			start: 0,
			url: 'https://cdn.test/g/seek/_0.jpg?v=1',
			xywh: { h: 168, w: 300, x: 0, y: 0 },
		})
		expect(wide[7]).toMatchObject({ end: 16, start: 14, xywh: { h: 168, w: 300, x: 300, y: 168 } })
		expect(wide[35]).toMatchObject({
			start: 70,
			url: 'https://cdn.test/g/seek/_0.jpg?v=1',
			xywh: { x: 1500, y: 840 },
		})
		expect(wide[36]).toMatchObject({
			start: 72,
			url: 'https://cdn.test/g/seek/_1.jpg?v=1',
			xywh: { x: 0, y: 0 },
		})
		expect(wide[74]).toMatchObject({
			end: 150,
			start: 148,
			url: 'https://cdn.test/g/seek/_2.jpg?v=1',
			xywh: { x: 600, y: 0 },
		})
		// Under 10 s: a frame every second. 4:3 tiles are 225 px high; portrait ones 533 (rounded down).
		const short = seekCues(6, 640, 480)
		expect(short.map((c) => [c.start, c.xywh?.x, c.xywh?.h])).toStrictEqual(
			[0, 1, 2, 3, 4, 5].map((s) => [s, s * 300, 225]),
		)
		const portrait = seekCues(25, 360, 640)
		expect(portrait).toHaveLength(13)
		expect(portrait[12]).toMatchObject({ end: 25, start: 24, xywh: { h: 533, x: 0, y: 1066 } })
		// Unknown dimensions: 16:9. No duration: no track.
		expect(seekCues(4)[0]).toMatchObject({ xywh: { h: 168 } })
		expect(
			provider.storyboardVtt(
				{ assetId: 'g', signedPlayback: false },
				'https://cdn.test/g/thumbnail.jpg',
			),
		).toBeNull()
	})

	it('adds the MP4 fallback when the video has one', async () => {
		fake.library.mp4Fallback = true
		const { assetId } = fake.addAsset()
		const asset = defined(await provider.getAsset({ assetId }))
		const result = await provider.playback(
			{ assetId, providerData: asset.providerData, signedPlayback: false },
			{ allowNetwork: false, expiresIn: 60, sign: true },
		)
		const urls = defined(result.urls)
		expect(urls.downloadMp4).toBe(`${fake.cdnBaseUrl}/${assetId}/play_720p.mp4`)
		await expect(statusOf(defined(urls.downloadMp4))).resolves.toBe(200)
	})
})
