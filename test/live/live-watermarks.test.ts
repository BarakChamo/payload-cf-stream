/**
 * @description Watermarks against a real Cloudflare Stream account (CLOUDFLARE_ACCOUNT_ID +
 * CLOUDFLARE_STREAM_API_TOKEN), through Payload. Skipped automatically without credentials. Every
 * video and watermark profile the run creates is deleted in teardown.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { getVideo } from '../../src/index.js'
import { StreamClient } from '../../src/providers/cloudflare/client.js'
import { defined } from '../helpers/defined.js'
import { setupCloudflarePayload, SLUG } from '../helpers/payload.js'
import { credentials, enabled, realProviderOptions, waitReady } from './cloudflare.shared.js'
import { CREATOR, json, readFixture, WATERMARK_URL } from './live.shared.js'
import type { Fixture } from './live.shared.js'

interface WatermarkDoc {
	id: number | string
	profiles: { cloudflare: { id: string } }
}

describe.skipIf(!enabled)('live watermarks (Payload + real Cloudflare)', () => {
	const created = new Set<string>()
	const profiles = new Set<string>()
	let ctx: Awaited<ReturnType<typeof setupCloudflarePayload>> | undefined
	let client: StreamClient
	let small: Fixture

	beforeAll(async () => {
		client = new StreamClient(credentials())
		small = await readFixture('sample-2s.mp4')
		ctx = await setupCloudflarePayload({
			pluginOptions: { upload: { creator: () => CREATOR }, watermarks: true },
			providerOptions: realProviderOptions(),
		})
	})

	afterAll(async () => {
		await ctx?.cleanup()
		for (const uid of created) {
			await client.deleteVideo(uid).catch(() => {})
		}
		for (const uid of profiles) {
			await client.deleteWatermark(uid).catch(() => {})
		}
	})

	it('a watermark becomes a Cloudflare profile, is burned into an upload, and is deleted with its document', async () => {
		const { api, payload } = defined(ctx, 'Payload test context')
		const res = await api('POST', '/video-watermarks', {
			as: 'editor',
			body: {
				margin: 3,
				name: 'payload-video-streaming-test watermark',
				opacity: 70,
				position: 'bottom-right',
				scale: 20,
				url: WATERMARK_URL,
			},
		})
		expect(res.status).toBe(201)
		const { doc: watermark } = await json<{ doc: WatermarkDoc }>(res)
		const uid = watermark.profiles.cloudflare.id
		profiles.add(uid)
		await expect(client.getWatermark(uid)).resolves.toMatchObject({
			downloadedFrom: WATERMARK_URL,
			opacity: 0.7,
			padding: 0.03,
			position: 'lowerRight',
			scale: 0.2,
		})

		const doc = await getVideo(payload).uploadFile({
			data: { title: 'payload-video-streaming live: watermark' },
			file: small,
			filename: 'wm.mp4',
			watermark: watermark.id,
		})
		const assetId = defined(doc.assetId, 'assetId')
		created.add(assetId)
		expect(doc.watermark).toBe(watermark.id)
		const video = await waitReady(client, assetId)
		expect(video.watermark).toMatchObject({ position: 'lowerRight', uid })

		// Deleting the profile leaves the encoded video as it is.
		const removed = await api('DELETE', `/video-watermarks/${watermark.id}`, { as: 'editor' })
		expect(removed.status).toBe(200)
		await expect(client.getWatermark(uid)).rejects.toMatchObject({ isNotFound: true })
		profiles.delete(uid)
		const encoded = await client.getVideo(assetId)
		expect(encoded.readyToStream).toBe(true)

		const deleted = await api('DELETE', `/${SLUG}/${doc.id}`, { as: 'admin' })
		expect(deleted.status).toBe(200)
		await expect(client.getVideo(assetId)).rejects.toMatchObject({ isNotFound: true })
		created.delete(assetId)
	})
})
