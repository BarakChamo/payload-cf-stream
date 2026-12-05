/**
 * @description Live upload paths against a real Cloudflare Stream account (CLOUDFLARE_ACCOUNT_ID +
 * CLOUDFLARE_STREAM_API_TOKEN): tus, a server upload and a copy from a URL. Skipped automatically
 * without credentials. Every video is tagged with creator=payload-video-streaming-test and deleted
 * in teardown (`npm run cleanup:live` is a safety net).
 */
import { Upload } from 'tus-js-client'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { StreamClient } from '../../src/providers/cloudflare/client.js'
import { credentials, enabled, waitReady } from './cloudflare.shared.js'
import { CREATOR, PUBLIC_SAMPLE, readFixture } from './live.shared.js'
import type { Fixture } from './live.shared.js'

/** @description The path of a Stream API request URL, from `/stream` on. */
const streamPath = (input: Request | string | URL): string => {
	let href = input instanceof Request ? input.url : input
	if (href instanceof URL) {
		href = href.href
	}
	return new URL(href).pathname.replace(/^.*\/stream/u, '/stream')
}

describe.skipIf(!enabled)('live Cloudflare Stream uploads', () => {
	const created = new Set<string>()
	let client: StreamClient
	let small: Fixture
	let large: Fixture

	beforeAll(async () => {
		client = new StreamClient(credentials())
		small = await readFixture('sample-2s.mp4')
		large = await readFixture('sample-4s-large.mp4')
	})

	afterAll(async () => {
		for (const uid of created) {
			await client.deleteVideo(uid).catch(() => {})
		}
	})

	it('resumable tus upload with tus-js-client (Location + stream-media-id)', async () => {
		const { location, uid } = await client.createTusUpload({
			creator: CREATOR,
			maxDurationSeconds: 60,
			name: 'payload-video-streaming live: tus',
			uploadLength: large.length,
		})
		created.add(uid)
		expect(location).toMatch(/^https:\/\//u)
		await new Promise<void>((resolve, reject) => {
			new Upload(large, {
				chunkSize: 5 * 1024 * 1024,
				onError: reject,
				onSuccess: () => {
					resolve()
				},
				retryDelays: [0, 1000, 3000],
				uploadSize: large.length,
				uploadUrl: location,
			}).start()
		})
		const video = await waitReady(client, uid)
		expect(video.meta?.name).toBe('payload-video-streaming live: tus')
	})

	it('custom meta can be set on a tus upload before any bytes arrive', async () => {
		const { uid } = await client.createTusUpload({
			creator: CREATOR,
			maxDurationSeconds: 60,
			name: 'payload-video-streaming live: tus meta',
			uploadLength: 1024,
		})
		created.add(uid)
		const meta = { campaign: 'spring', name: 'payload-video-streaming live: tus meta' }
		const updated = await client.updateVideo(uid, { meta })
		expect(updated.meta).toMatchObject(meta)
		const video = await client.getVideo(uid)
		expect(video.status?.state).toBe('pendingupload')
		expect(video.meta).toMatchObject(meta)
		await client.deleteVideo(uid)
		created.delete(uid)
	})

	it('server upload (≤200MB) is created with its settings: one direct upload, no update afterwards', async () => {
		const requests: string[] = []
		const recording = new StreamClient({
			...credentials(),
			fetch: async (input, init) => {
				requests.push(`${init?.method ?? 'GET'} ${streamPath(input)}`)
				return fetch(input, init)
			},
		})
		const video = await recording.uploadFile(small, {
			creator: CREATOR,
			filename: 'sample-2s.mp4',
			maxDurationSeconds: 60,
			meta: { campaign: 'spring', name: 'payload-video-streaming live: server upload' },
			requireSignedURLs: true,
			thumbnailTimestampPct: 0.25,
		})
		created.add(video.uid)
		expect(video).toMatchObject({
			creator: CREATOR,
			maxDurationSeconds: 60,
			meta: { campaign: 'spring', name: 'payload-video-streaming live: server upload' },
			requireSignedURLs: true,
			thumbnailTimestampPct: 0.25,
		})
		expect(requests.filter((r) => r.startsWith('POST /stream'))).toStrictEqual([
			'POST /stream/direct_upload',
		])
		// The file part is named after the video (no extension): Cloudflare still processes it.
		const ready = await waitReady(client, video.uid)
		expect(ready.meta?.name).toBe('payload-video-streaming live: server upload')
		await client.deleteVideo(video.uid)
		created.delete(video.uid)
	})

	it('server-side upload from URL (copy)', async () => {
		const video = await client.uploadFromUrl({
			creator: CREATOR,
			input: PUBLIC_SAMPLE,
			meta: { name: 'payload-video-streaming live: copy' },
		})
		created.add(video.uid)
		expect(['downloading', 'queued', 'inprogress', 'ready']).toContain(video.status?.state)
		const ready = await waitReady(client, video.uid)
		expect(ready.duration).toBeGreaterThan(5)
		await client.deleteVideo(video.uid)
		created.delete(video.uid)
	})
})
