import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { videoOptionsFromEnv } from '../../../src/env.js'
import { getVideoSource, IFRAME_PARAMS, videoIframeSrc } from '../../../src/frontend/source.js'
import { muxOptionsFromEnv } from '../../../src/providers/mux/env.js'
import {
	MUX_DEFAULT_CHUNK_SIZE,
	normalizeMuxChunkSize,
	resolveMuxOptions,
} from '../../../src/providers/mux/options.js'
import {
	metaToPassthrough,
	muxVideo,
	MuxVideoProvider,
} from '../../../src/providers/mux/provider.js'
import { decodeMuxToken } from '../../../src/providers/mux/signing.js'
import { FakeMux } from '../../../src/testing/mux.js'

const creds = { tokenId: 'id', tokenSecret: 'secret' }

describe('muxVideo options', () => {
	it('fills defaults', () => {
		const o = resolveMuxOptions(creds)
		expect(o).toMatchObject({
			delivery: {
				image: 'https://image.mux.com',
				player: 'https://player.mux.com',
				stream: 'https://stream.mux.com',
			},
			id: 'mux',
			label: 'Mux',
			upload: { chunkSize: MUX_DEFAULT_CHUNK_SIZE, test: false, timeoutSeconds: 3600 },
			webhook: { toleranceSeconds: 300 },
		})
		expect(new MuxVideoProvider(creds).webhook).toBeUndefined()
		expect(muxVideo({ ...creds, webhook: { secret: 's' } }).webhook).toBeDefined()
	})

	it('reports misconfiguration clearly', () => {
		expect(() => resolveMuxOptions({ tokenId: '', tokenSecret: 's' })).toThrow(
			/`tokenId` is required/,
		)
		expect(() => resolveMuxOptions({ tokenId: 'i', tokenSecret: '' })).toThrow(
			/`tokenSecret` is required/,
		)
		expect(() =>
			resolveMuxOptions({ ...creds, signingKey: { keyId: '', privateKey: 'x' } }),
		).toThrow(/MUX_SIGNING_KEY_ID/)
		expect(() =>
			resolveMuxOptions({ ...creds, signingKey: { keyId: 'k', privateKey: '' } }),
		).toThrow(/MUX_SIGNING_KEY_PRIVATE/)
		expect(() => resolveMuxOptions({ ...creds, apiBaseUrl: 'nope' })).toThrow(/apiBaseUrl/)
		expect(() => resolveMuxOptions({ ...creds, delivery: { stream: 'nope' } })).toThrow(
			/delivery.stream/,
		)
		expect(() => resolveMuxOptions({ ...creds, upload: { timeoutSeconds: 10 } })).toThrow(
			/timeoutSeconds/,
		)
		expect(() => resolveMuxOptions({ ...creds, upload: { chunkSize: -1 } })).toThrow(/chunkSize/)
	})

	it('rounds chunk sizes to 256 KiB multiples', () => {
		expect(normalizeMuxChunkSize(1)).toBe(256 * 1024)
		expect(normalizeMuxChunkSize(5 * 1024 * 1024 + 7)).toBe(5 * 1024 * 1024)
	})

	it('stores meta as JSON passthrough, within 255 characters', () => {
		expect(metaToPassthrough(undefined)).toBeUndefined()
		expect(metaToPassthrough({})).toBeUndefined()
		expect(metaToPassthrough({ campaign: 'launch' })).toBe('{"campaign":"launch"}')
		expect(() => metaToPassthrough({ big: 'x'.repeat(300) })).toThrow(/255/)
	})
})

describe('environment variables', () => {
	it('reads Mux’s documented names', () => {
		expect(muxOptionsFromEnv({})).toBeNull()
		expect(
			muxOptionsFromEnv({
				MUX_SIGNING_KEY_ID: 'kid',
				MUX_SIGNING_KEY_PRIVATE: 'pem',
				MUX_TEST_ASSETS: 'true',
				MUX_TOKEN_ID: 'id',
				MUX_TOKEN_SECRET: 'secret',
				MUX_VIDEO_QUALITY: 'plus',
				MUX_WEBHOOK_SECRET: 'wh',
			}),
		).toEqual({
			signingKey: { keyId: 'kid', privateKey: 'pem' },
			tokenId: 'id',
			tokenSecret: 'secret',
			upload: { test: true, videoQuality: 'plus' },
			webhook: { secret: 'wh' },
		})
		expect(
			muxOptionsFromEnv({ MUX_TOKEN_ID: 'id', MUX_TOKEN_SECRET: 's', MUX_VIDEO_QUALITY: 'ultra' }),
		).not.toHaveProperty('upload')
		expect(
			muxOptionsFromEnv({ MUX_DATA_ENV_KEY: 'env1', MUX_TOKEN_ID: 'id', MUX_TOKEN_SECRET: 's' }),
		).toMatchObject({ data: { envKey: 'env1' } })
	})

	it('configures Mux in videoOptionsFromEnv, next to Cloudflare', () => {
		const o = videoOptionsFromEnv(
			{ mux: { upload: { corsOrigin: 'https://cms.example.com' } } },
			{
				CLOUDFLARE_ACCOUNT_ID: 'a',
				CLOUDFLARE_STREAM_API_TOKEN: 't',
				MUX_TOKEN_ID: 'id',
				MUX_TOKEN_SECRET: 's',
				MUX_UPLOAD_TIMEOUT_SECONDS: '600',
			},
		)
		expect(o.providers.map((p) => p.id)).toEqual(['cloudflare', 'mux'])
		expect((o.providers[1] as MuxVideoProvider).options.upload).toMatchObject({
			corsOrigin: 'https://cms.example.com',
			timeoutSeconds: 600,
		})
		expect(() => videoOptionsFromEnv({}, { MUX_TOKEN_ID: 'id' })).toThrow(
			/`tokenSecret` is required/,
		)
	})
})

describe('MuxVideoProvider against the fake', () => {
	let fake: FakeMux
	let mux: MuxVideoProvider

	beforeAll(async () => {
		fake = await new FakeMux({ autoProcess: false }).start()
	})

	afterAll(async () => {
		await fake.stop()
	})
	beforeEach(() => {
		fake.reset()
		mux = muxVideo({ ...fake.providerOptions, ...fake.localSigningOptions() })
	})

	const settings = { signedPlayback: false, title: 'Clip' }

	it('creates put-chunked uploads locked to the browser origin, with the doc linked in meta', async () => {
		const upload = await mux.createDirectUpload({
			...settings,
			creator: 'user-1',
			docId: 42,
			meta: { a: 1 },
			origin: 'https://cms.example.com',
			size: 10,
		})
		expect(upload).toMatchObject({
			chunkMultiple: 256 * 1024,
			chunkSize: MUX_DEFAULT_CHUNK_SIZE,
			protocol: 'put-chunked',
		})
		expect(upload.ref.assetId).toBeUndefined()
		const stored = fake.uploads.get(upload.ref.uploadId!)!
		expect(stored).toMatchObject({
			cors_origin: 'https://cms.example.com',
			new_asset_settings: {
				meta: { creator_id: 'user-1', external_id: '42', title: 'Clip' },
				passthrough: '{"a":1}',
				playback_policies: ['public'],
			},
			timeout: 3600,
		})
		const fallback = await mux.createDirectUpload({ ...settings, size: 10 })
		expect(fake.uploads.get(fallback.ref.uploadId!)!.cors_origin).toBe('*')
	})

	it('resolves uploads in two steps: waiting, asset created, failed or gone', async () => {
		const waiting = await mux.createDirectUpload({ ...settings, size: 10 })
		const uploadId = waiting.ref.uploadId!
		await expect(mux.resolveUpload(uploadId)).resolves.toEqual({ uploadId })
		const { assetId } = fake.simulateUpload({ uploadId })
		await expect(mux.resolveUpload(uploadId)).resolves.toEqual({ assetId, uploadId })
		expect(fake.assets.get(assetId)!.upload_id).toBe(uploadId)

		const timedOut = (await mux.createDirectUpload({ ...settings, size: 10 })).ref.uploadId!
		fake.failUpload(timedOut, 'timed_out')
		await expect(mux.resolveUpload(timedOut)).resolves.toMatchObject({
			error: { code: 'upload_timed_out' },
			uploadId: timedOut,
		})
		await expect(mux.resolveUpload('missing')).resolves.toBeNull()
	})

	it('cancels pending uploads, or deletes the asset they already became', async () => {
		const pending = (await mux.createDirectUpload({ ...settings, size: 10 })).ref.uploadId!
		await mux.deleteAsset({ uploadId: pending })
		expect(fake.uploads.get(pending)!.status).toBe('cancelled')

		const done = (await mux.createDirectUpload({ ...settings, size: 10 })).ref.uploadId!
		const { assetId } = fake.simulateUpload({ uploadId: done })
		await mux.deleteAsset({ uploadId: done })
		expect(fake.assets.has(assetId)).toBe(false)
		await mux.deleteAsset({ uploadId: 'gone' })
		await mux.deleteAsset({ assetId: 'gone' })
	})

	it('builds public URLs without tokens', async () => {
		const { assetId, playbackId } = fake.addAsset()
		const result = await mux.playback(
			{ assetId, downloads: { mp4: 'ready' }, playbackId, signedPlayback: false },
			{ allowNetwork: false, expiresIn: 60, sign: true },
		)
		const base = fake.url
		expect(result).toEqual({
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
		expect(Date.parse(result.expiresAt!)).toBeGreaterThan(Date.now() + 110_000)
		const urls = result.urls!
		const aud = (url: string, param = 'token') =>
			decodeMuxToken(new URL(url).searchParams.get(param)!).payload.aud
		expect(aud(urls.hls)).toBe('v')
		expect(aud(urls.thumbnail)).toBe('t')
		expect(aud(urls.animated!)).toBe('g')
		expect(aud(urls.iframe, 'playback-token')).toBe('v')
		expect(aud(urls.iframe, 'thumbnail-token')).toBe('t')
		expect(aud(urls.iframe, 'storyboard-token')).toBe('s')
		expect(result.token).toBe(new URL(urls.hls).searchParams.get('token'))
		expect(decodeMuxToken(result.token!).payload).toMatchObject({
			exp: expect.any(Number),
			sub: playbackId,
		})
		// The fake (like Mux) only accepts each token for its audience.
		for (const url of [urls.hls, urls.thumbnail, urls.animated!, urls.iframe]) {
			expect((await fetch(url)).status, url).toBe(200)
		}
		const swapped = `${fake.url}/image/${playbackId}/thumbnail.jpg?token=${new URL(urls.hls).searchParams.get('token')}`
		expect((await fetch(swapped)).status).toBe(403)
		expect((await fetch(`${fake.url}/stream/${playbackId}.m3u8`)).status).toBe(403)
	})

	it('puts poster options in the URL for public ids and in the token for signed ones', async () => {
		mux = muxVideo({
			...fake.providerOptions,
			...fake.localSigningOptions(),
			playback: { playbackRestrictionId: 'r1', thumbnail: { time: 3, width: 640 } },
		})
		const pub = fake.addAsset()
		const pubUrls = (
			await mux.playback(
				{ ...pub, signedPlayback: false },
				{ allowNetwork: false, expiresIn: 60, sign: true },
			)
		).urls!
		expect(pubUrls.thumbnail).toBe(
			`${fake.url}/image/${pub.playbackId}/thumbnail.jpg?time=3&width=640`,
		)
		const signed = fake.addAsset({ signedPlayback: true })
		const urls = (
			await mux.playback(
				{ ...signed, signedPlayback: true },
				{ allowNetwork: false, expiresIn: 60, sign: true },
			)
		).urls!
		expect([...new URL(urls.thumbnail).searchParams.keys()]).toEqual(['token'])
		expect(
			decodeMuxToken(new URL(urls.thumbnail).searchParams.get('token')!).payload,
		).toMatchObject({ aud: 't', playback_restriction_id: 'r1', time: 3, width: 640 })
		expect(decodeMuxToken(new URL(urls.hls).searchParams.get('token')!).payload).toMatchObject({
			aud: 'v',
			playback_restriction_id: 'r1',
		})
	})

	it('withholds signed URLs without a signing key or permission to sign', async () => {
		const { assetId, playbackId } = fake.addAsset({ signedPlayback: true })
		const stored = { assetId, playbackId, signedPlayback: true }
		await expect(
			mux.playback(stored, { allowNetwork: true, expiresIn: 60, sign: false }),
		).resolves.toEqual({
			signed: false,
			urls: null,
		})
		const keyless = muxVideo(fake.providerOptions)
		await expect(
			keyless.playback(stored, { allowNetwork: true, expiresIn: 60, sign: true }),
		).resolves.toEqual({ signed: false, urls: null })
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
		const providerData = { ...fake.assets.get(assetId)! } as unknown as Record<string, unknown>
		expect(
			(
				await mux.playback(
					{ assetId, providerData, signedPlayback: false },
					{ allowNetwork: false, expiresIn: 60, sign: true },
				)
			).urls?.hls,
		).toContain(playbackId)
		await expect(
			mux.playback(
				{ assetId, signedPlayback: false },
				{ allowNetwork: false, expiresIn: 60, sign: true },
			),
		).resolves.toEqual({ signed: false, urls: null })
		expect(
			(
				await mux.playback(
					{ assetId, signedPlayback: false },
					{ allowNetwork: true, expiresIn: 60, sign: true },
				)
			).urls?.hls,
		).toContain(playbackId)
	})

	it('switches signed playback by swapping playback ids', async () => {
		const { assetId, playbackId } = fake.addAsset()
		const signed = await mux.updateAsset({ assetId }, { signedPlayback: true })
		expect(signed).toMatchObject({ signedPlayback: true })
		expect(signed!.playbackId).not.toBe(playbackId)
		expect(fake.assets.get(assetId)!.playback_ids).toEqual([
			{ id: signed!.playbackId, policy: 'signed' },
		])
		const requests = fake.requests.map((r) => `${r.method} ${r.path}`)
		expect(requests).toContain(`POST /video/v1/assets/${assetId}/playback-ids`)
		expect(requests).toContain(`DELETE /video/v1/assets/${assetId}/playback-ids/${playbackId}`)

		const back = await mux.updateAsset({ assetId }, { signedPlayback: false })
		expect(back).toMatchObject({ signedPlayback: false })
		expect(fake.assets.get(assetId)!.playback_ids!.map((p) => p.policy)).toEqual(['public'])
		// Nothing to change: no request beyond the read.
		await expect(mux.updateAsset({ assetId }, { signedPlayback: false })).resolves.toBeNull()
	})

	it('updates the title (keeping other meta), passthrough and poster time', async () => {
		const { assetId } = fake.addAsset({ creator: 'user-1', title: 'Old' })
		const updated = await mux.updateAsset(
			{ assetId },
			{ meta: { campaign: 'x' }, thumbnailTime: 1.5, title: 'New' },
		)
		expect(updated).toMatchObject({ creator: 'user-1', thumbnailTime: 1.5, title: 'New' })
		expect(fake.assets.get(assetId)).toMatchObject({
			meta: { creator_id: 'user-1', title: 'New' },
			passthrough: '{"campaign":"x"}',
			thumbnail_time: 1.5,
		})
	})

	it('sets the poster time only on ready assets, below the duration', async () => {
		const { assetId } = fake.addAsset()
		await expect(mux.updateAsset({ assetId }, { thumbnailTime: 99 })).resolves.toMatchObject({
			thumbnailTime: 4.9,
		})
		const pending = fake.addAsset({ status: 'processing' })
		const before = fake.requests.length
		// Not ready: nothing to send yet (the core pushes it once the asset is ready).
		await expect(
			mux.updateAsset({ assetId: pending.assetId }, { thumbnailTime: 1 }),
		).resolves.toBeNull()
		expect(fake.requests.slice(before).map((r) => r.method)).toEqual(['GET'])
	})

	it('clears the poster time with DELETE …/thumbnail-time', async () => {
		const { assetId } = fake.addAsset()
		await mux.updateAsset({ assetId }, { thumbnailTime: 2 })
		const before = fake.requests.length
		const cleared = await mux.updateAsset({ assetId }, { thumbnailTime: null })
		expect(cleared).toMatchObject({ thumbnailTime: null })
		expect(fake.assets.get(assetId)!.thumbnail_time).toBeUndefined()
		expect(fake.requests.slice(before).map((r) => `${r.method} ${r.path}`)).toEqual([
			`GET /video/v1/assets/${assetId}`,
			`DELETE /video/v1/assets/${assetId}/thumbnail-time`,
		])
		// Nothing set: nothing to clear.
		await expect(mux.updateAsset({ assetId }, { thumbnailTime: null })).resolves.toBeNull()
	})

	it('reads downloads of assets on the deprecated mp4_support, and refuses to change them with a 409', async () => {
		const { assetId, playbackId } = fake.addAsset()
		fake.setMp4Support(assetId, 'capped-1080p', 'preparing')
		await expect(mux.downloads.list({ assetId })).resolves.toEqual({
			default: { percent: null, status: 'processing', url: null },
		})
		fake.setMp4Support(assetId, 'audio-only,capped-1080p')
		await expect(mux.downloads.list({ assetId })).resolves.toEqual({
			audio: { percent: 100, status: 'ready', url: `${fake.url}/stream/${playbackId}/audio.m4a` },
			default: {
				percent: 100,
				status: 'ready',
				url: `${fake.url}/stream/${playbackId}/capped-1080p.mp4`,
			},
		})
		expect((await fetch(`${fake.url}/stream/${playbackId}/capped-1080p.mp4`)).status).toBe(200)

		const before = fake.requests.length
		for (const attempt of [
			async () => mux.downloads.create({ assetId }, 'default'),
			async () => mux.downloads.remove({ assetId }, 'audio'),
		]) {
			const err = (await attempt().catch((error: unknown) => error)) as Error & { status: number }
			expect(err.status).toBe(409)
			expect(err.message).toMatch(/deprecated `mp4_support` \("audio-only,capped-1080p"\)/)
			expect(err.message).toContain(`PUT /video/v1/assets/${assetId}/mp4-support`)
		}
		// Nothing was changed at Mux.
		expect(fake.requests.slice(before).every((r) => r.method === 'GET')).toBe(true)

		// The MP4 in playback is the legacy file.
		const stored = {
			assetId,
			downloads: { mp4: 'ready' },
			playbackId,
			providerData: fake.assets.get(assetId) as never,
			signedPlayback: false,
		}
		const { urls } = await mux.playback(stored, { allowNetwork: false, expiresIn: 60, sign: true })
		expect(urls!.downloadMp4).toBe(`${fake.url}/stream/${playbackId}/capped-1080p.mp4`)

		// Once switched to `none`, downloads are managed as static renditions again.
		fake.setMp4Support(assetId, 'none')
		await expect(mux.downloads.create({ assetId }, 'default')).resolves.toEqual({
			default: { percent: null, status: 'processing', url: null },
		})
	})

	it('refuses caption generation in languages Mux does not support, and assets without audio', async () => {
		const { assetId } = fake.addAsset()
		await expect(mux.captions.generate!({ assetId }, 'xx')).rejects.toMatchObject({ status: 400 })
		fake.assets.get(assetId)!.tracks = []
		await expect(mux.captions.generate!({ assetId }, 'en')).rejects.toThrow(/audio/)
	})

	it('maps webhooks to refs without trusting their state', async () => {
		const hooked = muxVideo({ ...fake.providerOptions, ...fake.webhookOptions('s3cret') })
		const { assetId } = fake.addAsset()
		const { body, headers } = fake.buildWebhook(assetId, 's3cret')
		const result = await hooked.webhook!.handle({ headers: new Headers(headers), rawBody: body })
		expect(result).toEqual({
			events: [{ eventId: JSON.parse(body).id, ref: { assetId } }],
			ok: true,
		})
		await expect(
			hooked.webhook!.handle({ headers: new Headers(headers), rawBody: `${body} ` }),
		).resolves.toMatchObject({ ok: false, status: 401 })
		const ignored = fake.signedEvent(
			fake.event('video.live_stream.active', 'live', 'l1', {}),
			's3cret',
		)
		await expect(
			hooked.webhook!.handle({
				headers: new Headers(ignored.headers),
				rawBody: ignored.body,
			}),
		).resolves.toEqual({ events: [], ok: true })
		const bad = fake.signedEvent({ nope: true } as never, 's3cret')
		await expect(
			hooked.webhook!.handle({ headers: new Headers(bad.headers), rawBody: bad.body }),
		).resolves.toMatchObject({ ok: false, status: 400 })
	})
})

describe('player.mux.com options', () => {
	const source = getVideoSource({
		assetId: 'a1',
		provider: 'mux',
		readyToStream: true,
		signed: true,
		urls: {
			hls: 'https://stream.mux.com/pb.m3u8?token=v',
			iframe: 'https://player.mux.com/pb?playback-token=v&thumbnail-token=t',
			thumbnail: 'https://image.mux.com/pb/thumbnail.jpg?token=t',
		},
	})!

	it('maps the player options to player.mux.com parameters, keeping the tokens', () => {
		const url = new URL(
			videoIframeSrc(source, {
				autoplay: true,
				controls: false,
				loop: true,
				poster: 'https://x/p.jpg',
				preload: 'none',
				startTime: 12,
			}),
		)
		expect(Object.fromEntries(url.searchParams)).toEqual({
			autoplay: 'true',
			controls: 'false',
			loop: 'true',
			muted: 'true',
			'playback-token': 'v',
			poster: 'https://x/p.jpg',
			preload: 'none',
			'start-time': '12',
			'thumbnail-token': 't',
		})
	})

	it('adds nothing by default', () => {
		expect(videoIframeSrc(source)).toBe(source.iframe)
		expect(IFRAME_PARAMS.mux!({ muted: true })).toMatchObject({
			autoplay: undefined,
			muted: 'true',
		})
	})
})
