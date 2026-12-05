import { setTimeout as sleep } from 'node:timers/promises'

import { beforeAll, describe, expect, it } from 'vitest'

import { getVideo } from '../../src/index.js'
import { defined } from '../helpers/defined.js'
import { setupMuxPayload, SLUG } from '../helpers/payload.js'
/**
 * @description Live Mux audio tracks, the plugin end to end and watermarks (credentials as in
 * mux.test.ts). Skipped automatically without credentials. Every asset is a Mux _test_ asset tagged
 * with meta.creator_id=payload-video-streaming-test, and everything the suite creates is deleted in
 * teardown (`npm run cleanup:live:mux` is a safety net).
 */
import { typed } from '../helpers/typed.js'
import {
	audioLines,
	CREATOR,
	PUBLIC_AUDIO,
	PUBLIC_SAMPLE,
	readFixture,
	WATERMARK_URL,
} from './live.shared.js'
import type { Fixture } from './live.shared.js'
import { enabled, pollMux, useLiveMux } from './mux.shared.js'

/** @description A percentage as Mux normalizes it ("3%", "3.0%", …). */
const percent = (value: number): unknown =>
	expect.stringMatching(new RegExp(`^${value}(?:\\.0+)?%$`, 'u'))

describe.skipIf(!enabled)('live Mux media and plugin', () => {
	const live = useLiveMux()
	let large: Fixture
	let small: Fixture

	beforeAll(async () => {
		large = await readFixture('sample-4s-large.mp4')
		small = await readFixture('sample-2s.mp4')
	})

	it('adds an alternate audio track from a URL: it reaches the HLS manifest, can be renamed and deleted', async () => {
		const { mux } = live
		// A video with its own audio (the chunked-upload fixture has none).
		const uploaded = await mux.uploadFile({
			creator: CREATOR,
			file: small,
			signedPlayback: false,
			title: 'live audio tracks',
		})
		live.assets.add(uploaded.assetId)
		const ref = { assetId: uploaded.assetId }
		await live.waitReady(uploaded.assetId)
		const added = await mux.audioTracks.add(ref, {
			label: 'Live Español',
			language: 'es',
			url: PUBLIC_AUDIO,
		})
		expect(added).toMatchObject({
			default: false,
			label: 'Live Español',
			language: 'es',
			status: 'processing',
		})
		let tracks = await mux.audioTracks.list(ref)
		for (let i = 0; i < 60 && tracks[0]?.status !== 'ready'; i += 1) {
			await sleep(5000)
			tracks = await mux.audioTracks.list(ref)
		}
		// The primary (uploaded) audio isn't listed.
		expect(tracks).toStrictEqual([
			{ default: false, id: added.id, label: 'Live Español', language: 'es', status: 'ready' },
		])
		await expect(
			mux.audioTracks.add(ref, { label: 'Live Español', language: 'es', url: PUBLIC_AUDIO }),
		).rejects.toThrow(/not unique/u)

		const neutral = defined(await mux.getAsset(ref), 'asset')
		const { urls } = await mux.playback(
			{ assetId: ref.assetId, playbackId: neutral.playbackId, signedPlayback: false },
			{ allowNetwork: false, expiresIn: 600, sign: true },
		)
		const { hls } = defined(urls, 'playback URLs')
		await expect(pollMux(hls, [200])).resolves.toBe(200)
		const before = await audioLines(hls)
		expect(
			before.some(
				(l) =>
					l.includes('NAME="Live Español"') &&
					l.includes('LANGUAGE="es"') &&
					!l.includes('DEFAULT=YES'),
			),
		).toBe(true)
		expect(before.some((l) => l.includes('DEFAULT=YES'))).toBe(true)

		await expect(
			mux.audioTracks.update?.(ref, added.id, { label: 'Live ES' }),
		).resolves.toMatchObject({ label: 'Live ES' })
		let renamed = false
		for (let i = 0; i < 20 && !renamed; i += 1) {
			const lines = await audioLines(hls)
			renamed = lines.some((l) => l.includes('NAME="Live ES"'))
			if (!renamed) {
				await sleep(6000)
			}
		}
		// oxlint-disable-next-line eslint/no-console -- the live run's report: how quickly Mux's manifest follows, for whoever runs the suite
		console.log(`[live] Mux manifest shows the renamed audio track within 2 minutes: ${renamed}`)

		await mux.audioTracks.remove(ref, added.id)
		await expect(mux.audioTracks.list(ref)).resolves.toStrictEqual([])
	})

	it('runs through Payload: import by URL, sync to ready, delete with the document', async () => {
		const ctx = await setupMuxPayload({
			pluginOptions: { upload: { creator: () => CREATOR } },
			providerOptions: { ...live.options, apiBaseUrl: undefined, delivery: undefined },
		})
		try {
			const doc = await getVideo(ctx.payload).importFromUrl({
				data: { title: 'live import' },
				url: PUBLIC_SAMPLE,
			})
			const assetId = defined(doc.assetId, 'assetId')
			live.assets.add(assetId)
			await live.waitReady(assetId)
			const synced = await getVideo(ctx.payload).sync(doc.id)
			expect(synced).toMatchObject({ provider: 'mux', readyToStream: true, status: 'ready' })
			expect(synced.duration).toBeGreaterThan(5)
			await ctx.payload.delete({ id: doc.id, collection: SLUG, overrideAccess: true })
			await expect(live.client.getAsset(assetId)).rejects.toMatchObject({ status: 404 })
		} finally {
			await ctx.cleanup()
		}
	})

	it('burns a watermark into an upload as an overlay input', async () => {
		const ctx = await setupMuxPayload({
			pluginOptions: { upload: { creator: () => CREATOR }, watermarks: true },
			providerOptions: { ...live.options, apiBaseUrl: undefined, delivery: undefined },
		})
		try {
			const watermark = typed<{ id: number | string }>(
				await ctx.payload.create({
					collection: typed<never>('video-watermarks'),
					data: typed<never>({
						margin: 3,
						name: 'payload-video-streaming-test watermark',
						opacity: 70,
						position: 'bottom-right',
						scale: 20,
						url: WATERMARK_URL,
					}),
					overrideAccess: true,
				}),
			)
			const doc = await getVideo(ctx.payload).uploadFile({
				data: { title: 'live watermark' },
				file: large,
				filename: 'wm.mp4',
				watermark: watermark.id,
			})
			const assetId = defined(doc.assetId, 'assetId')
			live.assets.add(assetId)
			expect(doc.watermark).toBe(watermark.id)
			const asset = await live.waitReady(assetId)
			// Mux doesn't return inputs on the asset; the upload it came from keeps them (normalized).
			const upload = await live.client.getUpload(defined(asset.upload_id, 'upload_id'))
			expect(upload.new_asset_settings?.inputs).toStrictEqual([
				{
					overlay_settings: {
						horizontal_align: 'right',
						horizontal_margin: percent(3),
						opacity: percent(70),
						vertical_align: 'bottom',
						vertical_margin: percent(3),
						width: percent(20),
					},
					url: WATERMARK_URL,
				},
			])
			await ctx.payload.delete({ id: doc.id, collection: SLUG, overrideAccess: true })
			await expect(live.client.getAsset(assetId)).rejects.toMatchObject({ status: 404 })
			live.assets.delete(assetId)
		} finally {
			await ctx.cleanup()
		}
	})
})
