/**
 * @description The provider against the in-process fake, without Payload: tus signing, playback
 * signing, captions.
 */
import * as tus from 'tus-js-client'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { parseStoryboardVtt } from '../../../src/core/storyboard.js'
import { bunnyStream } from '../../../src/providers/bunny/provider.js'
import type { BunnyStreamProvider } from '../../../src/providers/bunny/provider.js'
import { FakeBunnyStream } from '../../../src/testing/bunny.js'

let fake: FakeBunnyStream
let provider: BunnyStreamProvider

beforeAll(async () => {
	fake = await new FakeBunnyStream({ processingDelayMs: 20 }).start()
})

afterAll(async () => {
	await fake?.stop()
})
beforeEach(() => {
	fake.reset()
	provider = bunnyStream(fake.providerOptions)
})

const upload = async (
	endpoint: string,
	headers: Record<string, string>,
	metadata: Record<string, string>,
	data = Buffer.from('fake video bytes'),
) =>
	new Promise<void>((resolve, reject) => {
		new tus.Upload(data, {
			endpoint,
			headers,
			metadata: { filetype: 'video/mp4', ...metadata },
			onError: reject,
			onSuccess: () => {
				resolve()
			},
			retryDelays: [],
		}).start()
	})

describe('tus uploads', () => {
	it('creates the video and signs headers the tus endpoint accepts', async () => {
		const direct = await provider.createDirectUpload({
			creator: 'u1',
			meta: { campaign: 'x' },
			signedPlayback: false,
			size: 16,
			thumbnailTime: 1.5,
			title: 'Clip',
		})
		expect(direct).toMatchObject({
			endpoint: `${fake.url}/tusupload`,
			metadata: { thumbnailTime: '1500', title: 'Clip' },
			protocol: 'tus',
		})
		if (direct.protocol !== 'tus') {
			throw new Error('expected tus')
		}
		const guid = direct.ref.assetId!
		expect(direct.headers).toMatchObject({ LibraryId: fake.libraryId, VideoId: guid })
		expect(Number(direct.headers!.AuthorizationExpire)).toBeGreaterThanOrEqual(
			Math.floor(Date.now() / 1000) + 3600,
		)
		expect(JSON.stringify(direct)).not.toContain(fake.apiKey)
		expect(fake.videos.get(guid)!.metaTags).toEqual([
			{ property: 'campaign', value: 'x' },
			{ property: 'creator', value: 'u1' },
		])

		await upload(direct.endpoint!, direct.headers!, direct.metadata!)
		expect((await provider.getAsset({ assetId: guid }))!.status).not.toBe('waiting')
	})

	it('rejects tampered, expired and incomplete signatures', async () => {
		const direct = await provider.createDirectUpload({
			signedPlayback: false,
			size: 16,
			title: 'Clip',
		})
		if (direct.protocol !== 'tus') {
			throw new Error('expected tus')
		}
		const headers = direct.headers!
		await expect(
			upload(
				direct.endpoint!,
				{ ...headers, AuthorizationSignature: '0'.repeat(64) },
				direct.metadata!,
			),
		).rejects.toThrow(/401/)
		await expect(
			upload(direct.endpoint!, { ...headers, AuthorizationExpire: '1000' }, direct.metadata!),
		).rejects.toThrow(/400/)
		await expect(
			upload(direct.endpoint!, { ...headers, VideoId: 'other' }, direct.metadata!),
		).rejects.toThrow(/401/)
		const { AuthorizationSignature: _s, ...unsigned } = headers
		await expect(upload(direct.endpoint!, unsigned, direct.metadata!)).rejects.toThrow(/401/)
		// A signature made with a different API key.
		const other = bunnyStream({ ...fake.providerOptions, apiKey: 'wrong-key' })
		await expect(
			other.createDirectUpload({ signedPlayback: false, size: 1, title: 'x' }),
		).rejects.toThrow(/401/)
	})
})

describe('playback', () => {
	it('builds unsigned URLs when the library has no token authentication', async () => {
		const { assetId } = fake.addAsset()
		const asset = (await provider.getAsset({ assetId }))!
		const result = await provider.playback(
			{ assetId, providerData: asset.providerData, signedPlayback: false },
			{ allowNetwork: false, expiresIn: 60, sign: true },
		)
		expect(result).toMatchObject({ signed: false })
		expect(result.urls).toEqual({
			animated: `${fake.cdnBaseUrl}/${assetId}/preview.webp`,
			hls: `${fake.cdnBaseUrl}/${assetId}/playlist.m3u8`,
			iframe: `${fake.url}/embed/${fake.libraryId}/${assetId}?autoplay=false`,
			poster: `${fake.cdnBaseUrl}/${assetId}/thumbnail.jpg`,
			thumbnail: `${fake.cdnBaseUrl}/${assetId}/thumbnail.jpg`,
		})
		for (const url of Object.values(result.urls!)) {
			expect((await fetch(url)).status).toBe(200)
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
		expect(result.token).toMatch(/^HS256-/)
		expect(Date.parse(result.expiresAt!) - Date.now()).toBeLessThanOrEqual(120_000)
		expect(result.urls!.hls).toContain('/bcdn_token=HS256-')
		expect(new URL(result.urls!.iframe).searchParams.get('token')).toMatch(/^[0-9a-f]{64}$/)
		for (const url of Object.values(result.urls!)) {
			expect((await fetch(url)).status).toBe(200)
		}
		// Unsigned URLs no longer work…
		expect((await fetch(`${fake.cdnBaseUrl}/${assetId}/playlist.m3u8`)).status).toBe(403)
		expect((await fetch(`${fake.url}/embed/${fake.libraryId}/${assetId}`)).status).toBe(403)
		// …and readers without playback permission get nothing.
		await expect(
			signing.playback(stored, { allowNetwork: false, expiresIn: 60, sign: false }),
		).resolves.toEqual({ signed: false, urls: null })
		// Docs mirror the library: every video is signed.
		expect((await signing.getAsset({ assetId }))!.signedPlayback).toBe(true)
	})

	it('lets players add query parameters to signed URLs (token_ignore_params), unless turned off', async () => {
		const { assetId } = fake.addAsset()
		const stored = { assetId, signedPlayback: false }
		const opts = { allowNetwork: false, expiresIn: 120, sign: true }
		const withParams = (url: string) =>
			`${url}${url.includes('?') ? '&' : '?'}CMCD=${encodeURIComponent('bl=21300,sid="x"')}&_=1`

		const lenient = await bunnyStream({
			...fake.providerOptions,
			...fake.localSigningOptions(),
		}).playback(stored, opts)
		expect(lenient.urls!.hls).toContain('&token_ignore_params=true&')
		expect(new URL(lenient.urls!.thumbnail).searchParams.get('token_ignore_params')).toBe('true')
		// Hls.js with CMCD on: the playlist and the requests relative to it carry extra parameters.
		expect((await fetch(withParams(lenient.urls!.hls))).status).toBe(200)
		expect(
			(await fetch(withParams(new URL('video.m3u8', lenient.urls!.hls).toString()))).status,
		).toBe(200)
		expect((await fetch(withParams(lenient.urls!.thumbnail))).status).toBe(200)

		const strict = await bunnyStream({
			...fake.providerOptions,
			...fake.localSigningOptions(),
			playback: { ignoreTokenParams: false },
		}).playback(stored, opts)
		expect(strict.urls!.hls).not.toContain('token_ignore_params')
		expect((await fetch(strict.urls!.hls)).status).toBe(200)
		expect((await fetch(withParams(strict.urls!.hls))).status).toBe(403)
		expect((await fetch(withParams(strict.urls!.thumbnail))).status).toBe(403)
	})

	it('writes seek previews over the seek sprites, signed like the thumbnail', async () => {
		const signing = bunnyStream({ ...fake.providerOptions, ...fake.localSigningOptions() })
		const { assetId } = fake.addAsset()
		const asset = (await signing.getAsset({ assetId }))!
		const stored = { assetId, duration: 80, providerData: asset.providerData, signedPlayback: true }
		const { urls } = await signing.playback(stored, {
			allowNetwork: false,
			expiresIn: 120,
			sign: true,
		})
		const cues = parseStoryboardVtt(signing.storyboardVtt(stored, urls!.thumbnail)!)
		expect(cues).toHaveLength(40)
		expect(new URL(cues[0]!.url).pathname).toBe(`/cdn/${assetId}/seek/_0.jpg`)
		expect(new URL(cues[39]!.url).pathname).toBe(`/cdn/${assetId}/seek/_1.jpg`)
		expect(new URL(cues[0]!.url).searchParams.get('token')).toBe(
			new URL(urls!.thumbnail).searchParams.get('token'),
		)
		expect((await fetch(cues[0]!.url)).status).toBe(200)
		expect((await fetch(cues[39]!.url)).status).toBe(200)
		expect((await fetch(`${fake.cdnBaseUrl}/${assetId}/seek/_0.jpg`)).status).toBe(403)
		expect(signing.storyboardVtt({ assetId, signedPlayback: true }, urls!.thumbnail)).toBeNull()
	})

	it('lays the seek-preview cues out like the real sprites (measured on a live library)', () => {
		const vtt = (duration: number, width?: number, height?: number) =>
			parseStoryboardVtt(
				provider.storyboardVtt(
					{ assetId: 'g', duration, height, signedPlayback: false, width },
					'https://cdn.test/g/thumbnail.jpg?v=1',
				)!,
			)
		// 150 s at 1280×720: 75 frames (Bunny's thumbnailCount), 2 s apart, over 3 sheets of 1800×1008.
		const wide = vtt(150, 1280, 720)
		expect(wide).toHaveLength(75)
		expect(wide[0]).toEqual({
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
		const short = vtt(6, 640, 480)
		expect(short.map((c) => [c.start, c.xywh!.x, c.xywh!.h])).toEqual(
			[0, 1, 2, 3, 4, 5].map((s) => [s, s * 300, 225]),
		)
		const portrait = vtt(25, 360, 640)
		expect(portrait).toHaveLength(13)
		expect(portrait[12]).toMatchObject({ end: 25, start: 24, xywh: { h: 533, x: 0, y: 1066 } })
		// Unknown dimensions: 16:9. No duration: no track.
		expect(vtt(4)[0]!.xywh!.h).toBe(168)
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
		const asset = (await provider.getAsset({ assetId }))!
		const result = await provider.playback(
			{ assetId, providerData: asset.providerData, signedPlayback: false },
			{ allowNetwork: false, expiresIn: 60, sign: true },
		)
		expect(result.urls!.downloadMp4).toBe(`${fake.cdnBaseUrl}/${assetId}/play_720p.mp4`)
		expect((await fetch(result.urls!.downloadMp4!)).status).toBe(200)
	})
})

describe('captions', () => {
	it('lists a requested transcription as processing until Bunny reports the track', async () => {
		const { assetId } = fake.addAsset()
		const track = await provider.captions.generate!({ assetId }, 'de')
		expect(track).toEqual({
			generated: true,
			label: 'de (auto-generated)',
			language: 'de-auto',
			status: 'processing',
		})
		await expect(provider.captions.list({ assetId })).resolves.toEqual([track])
		await expect
			.poll(async () => (await provider.captions.list({ assetId }))[0]?.status, { timeout: 2000 })
			.toBe('ready')
		await provider.captions.remove({ assetId }, 'de-auto')
		await expect(provider.captions.list({ assetId })).resolves.toEqual([])
		await expect(provider.captions.generate!({ assetId }, 'english')).rejects.toMatchObject({
			status: 400,
		})
	})
})
