/**
 * @description Live Mux watermarks through the plugin (credentials as in mux.test.ts), in a file of
 * its own: each live test file sets up one Payload instance (Payload caches it per file). Skipped
 * automatically without credentials; the Mux _test_ asset it creates is deleted in teardown.
 */
import { beforeAll, describe, expect, it } from 'vitest'

import { getVideo } from '../../src/index.js'
import { defined } from '../helpers/defined.js'
import { setupMuxPayload, SLUG } from '../helpers/payload.js'
import { typed } from '../helpers/typed.js'
import { CREATOR, readFixture, WATERMARK_URL } from './live.shared.js'
import type { Fixture } from './live.shared.js'
import { enabled, useLiveMux } from './mux.shared.js'

/** @description A percentage as Mux normalizes it ("3%", "3.0%", …). */
const percent = (value: number): unknown =>
	expect.stringMatching(new RegExp(`^${value}(?:\\.0+)?%$`, 'u'))

describe.skipIf(!enabled)('live Mux watermarks', () => {
	const live = useLiveMux()
	let large: Fixture

	beforeAll(async () => {
		large = await readFixture('sample-4s-large.mp4')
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
