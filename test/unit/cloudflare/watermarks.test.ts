import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import type { WatermarkSpec } from '../../../src/core/provider.js'
import type { StreamClient } from '../../../src/providers/cloudflare/client.js'
import { watermarkSettings } from '../../../src/providers/cloudflare/mapping.js'
import { cloudflareStream } from '../../../src/providers/cloudflare/provider.js'
import type { CloudflareStreamProvider } from '../../../src/providers/cloudflare/provider.js'
import { decodeTusMetadata } from '../../../src/providers/cloudflare/tus.js'
import { FakeCloudflareStream } from '../../../src/testing/cloudflare.js'
import { defined } from '../../helpers/defined.js'
import { typed } from '../../helpers/typed.js'

const SPEC: WatermarkSpec = {
	imageUrl: 'https://example.com/logo.png',
	margin: 4,
	name: 'Brand',
	opacity: 75,
	position: 'bottom-left',
	scale: 20,
}

/** @description A fetch that records each request's `Upload-Metadata` header into `seen`. */
const recordingUploadMetadata =
	(seen: string[]): typeof fetch =>
	async (input, init) => {
		const value = typed<Record<string, string>>(init?.headers ?? {})['Upload-Metadata']
		if (value !== undefined) {
			seen.push(value)
		}
		return fetch(input, init)
	}

describe('watermarkSettings', () => {
	it('maps a neutral watermark to profile settings (fractions, Cloudflare positions)', () => {
		expect(watermarkSettings(SPEC)).toStrictEqual({
			name: 'Brand',
			opacity: 0.75,
			padding: 0.04,
			position: 'lowerLeft',
			scale: 0.2,
		})
		expect(
			watermarkSettings({ ...SPEC, opacity: 150, position: 'center', scale: -1 }),
		).toMatchObject({ opacity: 1, position: 'center', scale: 0 })
		expect(watermarkSettings({ ...SPEC, position: 'top-right' }).position).toBe('upperRight')
		expect(watermarkSettings({ ...SPEC, position: 'top-left' }).position).toBe('upperLeft')
		expect(watermarkSettings({ ...SPEC, position: 'bottom-right' }).position).toBe('lowerRight')
	})
})

describe('Cloudflare watermark profiles against the fake', () => {
	let fake: FakeCloudflareStream
	let provider: CloudflareStreamProvider
	let client: StreamClient

	beforeAll(async () => {
		fake = await new FakeCloudflareStream({ autoProcess: false }).start()
	})

	beforeEach(() => {
		fake.reset()
		provider = cloudflareStream({
			...fake.providerOptions,
			upload: { directUploadMaxBytes: 100, watermarkUID: 'legacy' },
		})
		client = provider.client
	})

	afterAll(async () => {
		await fake.stop()
	})

	/** @description The fake's record of a video the provider created. */
	const video = (assetId: null | string | undefined) =>
		defined(fake.videos.get(defined(assetId, 'assetId')), `video ${String(assetId)}`)

	it('creates profiles from a URL, with Cloudflare’s defaults, reads and deletes them', async () => {
		const created = await client.createWatermark(SPEC.imageUrl, watermarkSettings(SPEC))
		expect(created).toMatchObject({
			downloadedFrom: SPEC.imageUrl,
			name: 'Brand',
			opacity: 0.75,
			padding: 0.04,
			position: 'lowerLeft',
			scale: 0.2,
		})
		await expect(client.createWatermark(SPEC.imageUrl)).resolves.toMatchObject({
			opacity: 1,
			padding: 0.05,
			position: 'upperRight',
			scale: 0.15,
		})
		await expect(client.getWatermark(created.uid)).resolves.toMatchObject({ uid: created.uid })
		await expect(client.deleteWatermark(created.uid)).resolves.toBe(true)
		await expect(client.deleteWatermark(created.uid)).resolves.toBe(false)
	})

	it('refuses what Cloudflare refuses: non-PNG images and out-of-range settings', async () => {
		await expect(client.createWatermark('https://example.com/a.jpg')).rejects.toThrow(/Only PNG/u)
		await expect(client.createWatermark('ftp://example.com/a.png')).rejects.toThrow(/http/u)
		await expect(client.createWatermark(SPEC.imageUrl, { opacity: 2 })).rejects.toThrow(/opacity/u)
		await expect(client.createWatermark(SPEC.imageUrl, typed({ position: 'top' }))).rejects.toThrow(
			/position/u,
		)
	})

	it('implements the profiles capability', async () => {
		expect(provider.capabilities.watermarks).toBe('profiles')
		const uid = await provider.watermarks.createProfile(SPEC)
		expect(fake.watermarks.get(uid)).toMatchObject({ name: 'Brand', position: 'lowerLeft' })
		await provider.watermarks.deleteProfile(uid)
		await provider.watermarks.deleteProfile(uid)
		expect(fake.watermarks.size).toBe(0)
	})

	it('applies the chosen profile to every kind of upload, and reports it on the video', async () => {
		const uid = await provider.watermarks.createProfile(SPEC)
		const watermark = { ...SPEC, profileId: uid }
		const settings = { signedPlayback: false, title: 'Clip', watermark }

		const direct = await provider.createDirectUpload({ ...settings, size: 10 })
		expect(video(direct.ref.assetId).watermark).toMatchObject({
			position: 'lowerLeft',
			uid,
		})

		const tus = await provider.createDirectUpload({ ...settings, size: 1000 })
		expect(tus.protocol).toBe('tus')
		expect(video(tus.ref.assetId).watermark).toMatchObject({ uid })

		const imported = await provider.importFromUrl({ ...settings, url: 'https://example.com/v.mp4' })
		expect(video(imported.assetId).watermark).toMatchObject({ uid })

		const uploaded = await provider.uploadFile({ ...settings, file: new Uint8Array([1, 2, 3]) })
		expect(video(uploaded.assetId).watermark).toMatchObject({ uid })
	})

	it('falls back to `upload.watermarkUID`, unless the upload asks for none', async () => {
		const legacy = await provider.createDirectUpload({
			signedPlayback: false,
			size: 10,
			title: 'Legacy',
		})
		expect(video(legacy.ref.assetId).watermark).toMatchObject({ uid: 'legacy' })
		const none = await provider.createDirectUpload({
			signedPlayback: false,
			size: 10,
			title: 'None',
			watermark: null,
		})
		expect([null, undefined]).toContain(video(none.ref.assetId).watermark)
		await expect(
			provider.createDirectUpload({ signedPlayback: false, size: 10, title: 'x', watermark: SPEC }),
		).rejects.toThrow(/no Cloudflare profile/u)
	})

	it('sends the profile in tus metadata', async () => {
		const metadata: string[] = []
		const recording = cloudflareStream({
			...fake.providerOptions,
			fetch: recordingUploadMetadata(metadata),
			upload: { directUploadMaxBytes: 1 },
		})
		await recording.createDirectUpload({
			signedPlayback: false,
			size: 10,
			title: 'Clip',
			watermark: { ...SPEC, profileId: 'wm-1' },
		})
		expect(decodeTusMetadata(defined(metadata[0], 'Upload-Metadata')).watermark).toBe('wm-1')
	})
})
