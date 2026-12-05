import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import type { MuxVideoProvider } from '../../../src/providers/mux/provider.js'
import { muxVideo } from '../../../src/providers/mux/provider.js'
import { decodeMuxToken } from '../../../src/providers/mux/signing.js'
import { FakeMux } from '../../../src/testing/mux.js'
/**
 * @description MuxVideoProvider playback against the fake: public and signed URLs, posters, Mux
 * Data.
 */
import { defined } from '../../helpers/defined.js'
import { typed } from '../../helpers/typed.js'
import { urlsOf } from './_helpers.js'

/** @description The claims of the Mux token in `url`'s `param`. */
const tokenPayload = (url: string, param = 'token') =>
	decodeMuxToken(defined(new URL(url).searchParams.get(param), param)).payload

/** @description The audience of the Mux token in `url`'s `param`. */
const aud = (url: string, param = 'token') => tokenPayload(url, param).aud

describe('MuxVideoProvider against the fake', () => {
	let fake: FakeMux
	let mux: MuxVideoProvider

	beforeAll(async () => {
		fake = await new FakeMux({ autoProcess: false }).start()
	})

	beforeEach(() => {
		fake.reset()
		mux = muxVideo({ ...fake.providerOptions, ...fake.localSigningOptions() })
	})

	afterAll(async () => {
		await fake.stop()
	})

	const fakeAsset = (assetId: string) => defined(fake.assets.get(assetId), 'fake asset')

	it('builds public URLs without tokens', async () => {
		const { assetId, playbackId } = fake.addAsset()
		const result = await mux.playback(
			{ assetId, downloads: { mp4: 'ready' }, playbackId, signedPlayback: false },
			{ allowNetwork: false, expiresIn: 60, sign: true },
		)
		const base = fake.url
		expect(result).toStrictEqual({
			signed: false,
			urls: {
				animated: `${base}/image/${playbackId}/animated.gif`,
				downloadMp4: `${base}/stream/${playbackId}/highest.mp4`,
				hls: `${base}/stream/${playbackId}.m3u8`,
				iframe: `${base}/player/${playbackId}`,
				poster: `${base}/image/${playbackId}/thumbnail.jpg`,
				storyboard: `${base}/image/${playbackId}/storyboard.vtt`,
				thumbnail: `${base}/image/${playbackId}/thumbnail.jpg`,
				watch: `${base}/player/watch/${playbackId}`,
			},
		})
	})

	it('signs every URL with the token of its own audience', async () => {
		const { assetId, playbackId } = fake.addAsset({ signedPlayback: true })
		const result = await mux.playback(
			{ assetId, playbackId, signedPlayback: true },
			{ allowNetwork: false, expiresIn: 120, sign: true },
		)
		expect(result.signed).toBe(true)
		expect(Date.parse(defined(result.expiresAt, 'expiresAt'))).toBeGreaterThan(Date.now() + 110_000)
		const urls = defined(result.urls, 'urls')
		const animated = defined(urls.animated, 'animated')
		expect(aud(urls.hls)).toBe('v')
		expect(aud(urls.thumbnail)).toBe('t')
		expect(aud(animated)).toBe('g')
		expect(aud(urls.iframe, 'playback-token')).toBe('v')
		expect(aud(urls.iframe, 'thumbnail-token')).toBe('t')
		expect(aud(urls.iframe, 'storyboard-token')).toBe('s')
		expect(result.token).toBe(new URL(urls.hls).searchParams.get('token'))
		const anyNumber: unknown = expect.any(Number)
		expect(decodeMuxToken(defined(result.token, 'token')).payload).toMatchObject({
			exp: anyNumber,
			sub: playbackId,
		})
		// The fake (like Mux) only accepts each token for its audience.
		for (const url of [urls.hls, urls.thumbnail, animated, urls.iframe]) {
			const res = await fetch(url)
			// The URL rides along so a failure names it.
			expect({ status: res.status, url }).toStrictEqual({ status: 200, url })
		}
		const swapped = `${fake.url}/image/${playbackId}/thumbnail.jpg?token=${new URL(urls.hls).searchParams.get('token')}`
		const swappedRes = await fetch(swapped)
		expect(swappedRes.status).toBe(403)
		const tokenless = await fetch(`${fake.url}/stream/${playbackId}.m3u8`)
		expect(tokenless.status).toBe(403)
	})

	it('puts poster options in the URL for public ids and in the token for signed ones', async () => {
		mux = muxVideo({
			...fake.providerOptions,
			...fake.localSigningOptions(),
			playback: { playbackRestrictionId: 'r1', thumbnail: { time: 3, width: 640 } },
		})
		const pub = fake.addAsset()
		const pubUrls = await urlsOf(
			mux.playback(
				{ ...pub, signedPlayback: false },
				{ allowNetwork: false, expiresIn: 60, sign: true },
			),
		)
		expect(pubUrls.thumbnail).toBe(
			`${fake.url}/image/${pub.playbackId}/thumbnail.jpg?time=3&width=640`,
		)
		const signed = fake.addAsset({ signedPlayback: true })
		const urls = await urlsOf(
			mux.playback(
				{ ...signed, signedPlayback: true },
				{ allowNetwork: false, expiresIn: 60, sign: true },
			),
		)
		expect([...new URL(urls.thumbnail).searchParams.keys()]).toStrictEqual(['token'])
		expect(tokenPayload(urls.thumbnail)).toMatchObject({
			aud: 't',
			playback_restriction_id: 'r1',
			time: 3,
			width: 640,
		})
		expect(tokenPayload(urls.hls)).toMatchObject({
			aud: 'v',
			playback_restriction_id: 'r1',
		})
	})

	it('withholds signed URLs without a signing key or permission to sign', async () => {
		const { assetId, playbackId } = fake.addAsset({ signedPlayback: true })
		const stored = { assetId, playbackId, signedPlayback: true }
		await expect(
			mux.playback(stored, { allowNetwork: true, expiresIn: 60, sign: false }),
		).resolves.toStrictEqual({
			signed: false,
			urls: null,
		})
		const keyless = muxVideo(fake.providerOptions)
		await expect(
			keyless.playback(stored, { allowNetwork: true, expiresIn: 60, sign: true }),
		).resolves.toStrictEqual({ signed: false, urls: null })
	})

	it('adds the Mux Data environment key to playback when configured', async () => {
		const { assetId, playbackId } = fake.addAsset()
		const stored = { assetId, playbackId, signedPlayback: false }
		const opts = { allowNetwork: true, expiresIn: 60, sign: true }
		await expect(mux.playback(stored, opts)).resolves.not.toHaveProperty('muxDataEnvKey')
		const withData = muxVideo({
			...fake.providerOptions,
			...fake.localSigningOptions(),
			data: { envKey: ' env1 ' },
		})
		await expect(withData.playback(stored, opts)).resolves.toMatchObject({
			muxDataEnvKey: 'env1',
			signed: false,
		})
		const signed = fake.addAsset({ signedPlayback: true })
		await expect(
			withData.playback({ ...signed, signedPlayback: true }, opts),
		).resolves.toMatchObject({
			muxDataEnvKey: 'env1',
			signed: true,
		})
	})

	it('finds the playback id from stored provider data, or the API when allowed', async () => {
		const { assetId, playbackId } = fake.addAsset()
		const providerData = typed<Record<string, unknown>>({ ...fakeAsset(assetId) })
		const fromData = await mux.playback(
			{ assetId, providerData, signedPlayback: false },
			{ allowNetwork: false, expiresIn: 60, sign: true },
		)
		expect(fromData.urls?.hls).toContain(playbackId)
		await expect(
			mux.playback(
				{ assetId, signedPlayback: false },
				{ allowNetwork: false, expiresIn: 60, sign: true },
			),
		).resolves.toStrictEqual({ signed: false, urls: null })
		const fromApi = await mux.playback(
			{ assetId, signedPlayback: false },
			{ allowNetwork: true, expiresIn: 60, sign: true },
		)
		expect(fromApi.urls?.hls).toContain(playbackId)
	})
})
