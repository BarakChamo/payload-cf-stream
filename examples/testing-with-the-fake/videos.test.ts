import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

/**
 * @description Testing your own app code against the built-in Cloudflare Stream emulator: no account, network
 * or containers. Copy this into your project and point it at your collections/hooks.
 *
 * (This file also runs as part of the plugin's own integration suite, so it stays correct.)
 */
import { sqliteAdapter } from '@payloadcms/db-sqlite'
import { buildConfig, getPayload } from 'payload'
import type { Payload } from 'payload'
import { getVideo, videoField, videoPlugin } from 'payload-video-streaming'
import { cloudflareStream } from 'payload-video-streaming/cloudflare'
import { startFakeCloudflareStream } from 'payload-video-streaming/testing'
import type { FakeCloudflareStream } from 'payload-video-streaming/testing'
import { afterAll, beforeAll, expect, it, test } from 'vitest'

let fake: FakeCloudflareStream
let payload: Payload
const dir = mkdtempSync(path.join(tmpdir(), 'video-example-'))

beforeAll(async () => {
	fake = await startFakeCloudflareStream({ processingDelayMs: 50 })
	const config = await buildConfig({
		collections: [
			{ slug: 'users', auth: true, fields: [] },
			{ slug: 'lessons', fields: [{ name: 'title', type: 'text' }, videoField({ name: 'video' })] },
		],
		db: sqliteAdapter({ client: { url: `file:${path.join(dir, 'test.db')}` } }),
		plugins: [
			// `fake.providerOptions` points the provider at the fake (accountId, apiToken, apiBaseUrl…).
			videoPlugin({ providers: [cloudflareStream(fake.providerOptions)] }),
		],
		secret: 'test-secret',
		telemetry: false,
		typescript: { autoGenerate: false },
	})
	payload = await getPayload({ config })
})

afterAll(async () => {
	await payload?.destroy()
	await fake?.stop()
	rmSync(dir, { force: true, recursive: true })
})

test('a lesson exposes playback URLs once its video is ready', async () => {
	const videos = getVideo(payload)
	const video = await videos.uploadFile({
		data: { title: 'Lesson 1' },
		file: new Uint8Array([0, 1, 2]),
		filename: 'lesson-1.mp4',
	})

	// The fake "encodes" uploads after `processingDelayMs`. (Use `fake.setState(uid, 'ready' | 'error')`
	// To force a state for videos that were never uploaded, e.g. from `createUpload`.)
	while (!fake.videos.get(video.assetId!)?.readyToStream) {
		await new Promise((r) => setTimeout(r, 10))
	}
	// Refresh documents (a webhook or the scheduled sync job would do this in your app).
	await videos.syncPending()

	// Payload 4 applies access control to Local API calls unless overrideAccess is passed (or a user).
	const lesson = (await payload.create({
		collection: 'lessons' as never,
		data: { title: 'Intro', video: video.id } as never,
		overrideAccess: true,
	})) as unknown as { id: number | string }
	const read = (await payload.findByID({
		id: lesson.id,
		collection: 'lessons' as never,
		depth: 1,
		overrideAccess: true,
	})) as unknown as {
		video: { playback: { readyToStream: boolean; urls: { hls: string } }; status: string }
	}
	expect(read.video.status).toBe('ready')
	expect(read.video.playback.readyToStream).toBe(true)
	expect(read.video.playback.urls.hls).toContain(video.assetId)

	// The fake records every API call, handy for asserting side effects.
	expect(fake.requests.some((r) => r.method === 'GET' && r.path.endsWith(video.assetId!))).toBe(
		true,
	)
})
