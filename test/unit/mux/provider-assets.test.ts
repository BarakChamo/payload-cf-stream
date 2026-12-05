import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { MUX_DEFAULT_CHUNK_SIZE } from '../../../src/providers/mux/options.js'
import type { MuxVideoProvider } from '../../../src/providers/mux/provider.js'
import { muxVideo } from '../../../src/providers/mux/provider.js'
import { FakeMux } from '../../../src/testing/mux.js'
/**
 * @description MuxVideoProvider uploads and assets against the fake: uploads, updates, downloads,
 * captions, webhooks.
 */
import { defined } from '../../helpers/defined.js'
import { typed } from '../../helpers/typed.js'
import { caught, instanceOf } from './_helpers.js'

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

	const settings = { signedPlayback: false, title: 'Clip' }
	/** @description Creates a direct upload and returns its id. */
	const newUploadId = async () => {
		const upload = await mux.createDirectUpload({ ...settings, size: 10 })
		return defined(upload.ref.uploadId, 'upload id')
	}
	const fakeUpload = (uploadId: null | string | undefined) =>
		defined(fake.uploads.get(defined(uploadId, 'upload id')), 'fake upload')
	const fakeAsset = (assetId: string) => defined(fake.assets.get(assetId), 'fake asset')
	const generateCaption = async (assetId: string, language: string) => {
		if (!mux.captions.generate) {
			throw new Error('expected Mux to generate captions')
		}
		return mux.captions.generate({ assetId }, language)
	}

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
		const stored = fakeUpload(upload.ref.uploadId)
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
		expect(fakeUpload(fallback.ref.uploadId).cors_origin).toBe('*')
	})

	it('resolves uploads in two steps: waiting, asset created, failed or gone', async () => {
		const uploadId = await newUploadId()
		await expect(mux.resolveUpload(uploadId)).resolves.toStrictEqual({ uploadId })
		const { assetId } = fake.simulateUpload({ uploadId })
		await expect(mux.resolveUpload(uploadId)).resolves.toStrictEqual({ assetId, uploadId })
		expect(fakeAsset(assetId).upload_id).toBe(uploadId)

		const timedOut = await newUploadId()
		fake.failUpload(timedOut, 'timed_out')
		await expect(mux.resolveUpload(timedOut)).resolves.toMatchObject({
			error: { code: 'upload_timed_out' },
			uploadId: timedOut,
		})
		await expect(mux.resolveUpload('missing')).resolves.toBeNull()
	})

	it('cancels pending uploads, or deletes the asset they already became', async () => {
		const pending = await newUploadId()
		await mux.deleteAsset({ uploadId: pending })
		expect(fakeUpload(pending).status).toBe('cancelled')

		const done = await newUploadId()
		const { assetId } = fake.simulateUpload({ uploadId: done })
		await mux.deleteAsset({ uploadId: done })
		expect(fake.assets.has(assetId)).toBe(false)
		await mux.deleteAsset({ uploadId: 'gone' })
		await mux.deleteAsset({ assetId: 'gone' })
	})

	it('switches signed playback by swapping playback ids', async () => {
		const { assetId, playbackId } = fake.addAsset()
		const signed = await mux.updateAsset({ assetId }, { signedPlayback: true })
		expect(signed).toMatchObject({ signedPlayback: true })
		const signedPlaybackId = defined(signed, 'updated asset').playbackId
		expect(signedPlaybackId).not.toBe(playbackId)
		expect(fakeAsset(assetId).playback_ids).toStrictEqual([
			{ id: signedPlaybackId, policy: 'signed' },
		])
		const requests = fake.requests.map((r) => `${r.method} ${r.path}`)
		expect(requests).toContain(`POST /video/v1/assets/${assetId}/playback-ids`)
		expect(requests).toContain(`DELETE /video/v1/assets/${assetId}/playback-ids/${playbackId}`)

		const back = await mux.updateAsset({ assetId }, { signedPlayback: false })
		expect(back).toMatchObject({ signedPlayback: false })
		expect(defined(fakeAsset(assetId).playback_ids).map((p) => p.policy)).toStrictEqual(['public'])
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
		expect(fake.requests.slice(before).map((r) => r.method)).toStrictEqual(['GET'])
	})

	it('clears the poster time with DELETE …/thumbnail-time', async () => {
		const { assetId } = fake.addAsset()
		await mux.updateAsset({ assetId }, { thumbnailTime: 2 })
		const before = fake.requests.length
		const cleared = await mux.updateAsset({ assetId }, { thumbnailTime: null })
		expect(cleared).toMatchObject({ thumbnailTime: null })
		expect(fakeAsset(assetId).thumbnail_time).toBeUndefined()
		expect(fake.requests.slice(before).map((r) => `${r.method} ${r.path}`)).toStrictEqual([
			`GET /video/v1/assets/${assetId}`,
			`DELETE /video/v1/assets/${assetId}/thumbnail-time`,
		])
		// Nothing set: nothing to clear.
		await expect(mux.updateAsset({ assetId }, { thumbnailTime: null })).resolves.toBeNull()
	})

	it('reads downloads of assets on the deprecated mp4_support, and refuses to change them with a 409', async () => {
		const { assetId, playbackId } = fake.addAsset()
		fake.setMp4Support(assetId, 'capped-1080p', 'preparing')
		await expect(mux.downloads.list({ assetId })).resolves.toStrictEqual({
			default: { percent: null, status: 'processing', url: null },
		})
		fake.setMp4Support(assetId, 'audio-only,capped-1080p')
		await expect(mux.downloads.list({ assetId })).resolves.toStrictEqual({
			audio: { percent: 100, status: 'ready', url: `${fake.url}/stream/${playbackId}/audio.m4a` },
			default: {
				percent: 100,
				status: 'ready',
				url: `${fake.url}/stream/${playbackId}/capped-1080p.mp4`,
			},
		})
		const legacyFile = await fetch(`${fake.url}/stream/${playbackId}/capped-1080p.mp4`)
		expect(legacyFile.status).toBe(200)

		const before = fake.requests.length
		for (const attempt of [
			async () => mux.downloads.create({ assetId }, 'default'),
			async () => mux.downloads.remove({ assetId }, 'audio'),
		]) {
			const err = instanceOf(await caught(attempt), Error)
			expect(err).toHaveProperty('status', 409)
			expect(err.message).toMatch(/deprecated `mp4_support` \("audio-only,capped-1080p"\)/u)
			expect(err.message).toContain(`PUT /video/v1/assets/${assetId}/mp4-support`)
		}
		// Nothing was changed at Mux.
		expect(fake.requests.slice(before).every((r) => r.method === 'GET')).toBe(true)

		// The MP4 in playback is the legacy file.
		const stored = {
			assetId,
			downloads: { mp4: 'ready' },
			playbackId,
			providerData: typed<Record<string, unknown>>(fake.assets.get(assetId)),
			signedPlayback: false,
		}
		const { urls } = await mux.playback(stored, { allowNetwork: false, expiresIn: 60, sign: true })
		expect(defined(urls, 'urls').downloadMp4).toBe(
			`${fake.url}/stream/${playbackId}/capped-1080p.mp4`,
		)

		// Once switched to `none`, downloads are managed as static renditions again.
		fake.setMp4Support(assetId, 'none')
		await expect(mux.downloads.create({ assetId }, 'default')).resolves.toStrictEqual({
			default: { percent: null, status: 'processing', url: null },
		})
	})

	it('refuses caption generation in languages Mux does not support, and assets without audio', async () => {
		const { assetId } = fake.addAsset()
		await expect(generateCaption(assetId, 'xx')).rejects.toMatchObject({ status: 400 })
		fakeAsset(assetId).tracks = []
		await expect(generateCaption(assetId, 'en')).rejects.toThrow(/audio/u)
	})

	it('maps webhooks to refs without trusting their state', async () => {
		const hooked = muxVideo({ ...fake.providerOptions, ...fake.webhookOptions('s3cret') })
		const { assetId } = fake.addAsset()
		const { body, headers } = fake.buildWebhook(assetId, 's3cret')
		const webhook = defined(hooked.webhook, 'webhook')
		const result = await webhook.handle({ headers: new Headers(headers), rawBody: body })
		const sent = typed<{ id: string }>(JSON.parse(body))
		expect(result).toStrictEqual({
			events: [{ eventId: sent.id, ref: { assetId } }],
			ok: true,
		})
		await expect(
			webhook.handle({ headers: new Headers(headers), rawBody: `${body} ` }),
		).resolves.toMatchObject({ ok: false, status: 401 })
		const ignored = fake.signedEvent(
			fake.event('video.live_stream.active', 'live', 'l1', {}),
			's3cret',
		)
		await expect(
			webhook.handle({
				headers: new Headers(ignored.headers),
				rawBody: ignored.body,
			}),
		).resolves.toStrictEqual({ events: [], ok: true })
		const bad = fake.signedEvent(typed({ nope: true }), 's3cret')
		await expect(
			webhook.handle({ headers: new Headers(bad.headers), rawBody: bad.body }),
		).resolves.toMatchObject({ ok: false, status: 400 })
	})
})
