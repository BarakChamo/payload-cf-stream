import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout } from 'node:timers/promises'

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
import { afterAll, assert, beforeAll, expect, test } from 'vitest'

/**
 * @description The Local API calls this test makes, for any collection slug: the test builds its own
 * config, whose `lessons` collection your app's generated types don't know about.
 */
interface LocalApi {
	create: (args: {
		collection: string
		data: Record<string, unknown>
		overrideAccess: boolean
	}) => Promise<{ id: number | string }>
	findByID: (args: {
		collection: string
		depth: number
		id: number | string
		overrideAccess: boolean
	}) => Promise<Record<string, unknown>>
}

let fake: FakeCloudflareStream
let payload: Payload
let dir: string

beforeAll(async () => {
	dir = await mkdtemp(path.join(tmpdir(), 'video-example-'))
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
	await payload.destroy()
	await fake.stop()
	await rm(dir, { force: true, recursive: true })
})

test('a lesson exposes playback URLs once its video is ready', async () => {
	const videos = getVideo(payload)
	const video = await videos.uploadFile({
		data: { title: 'Lesson 1' },
		file: new Uint8Array([0, 1, 2]),
		filename: 'lesson-1.mp4',
	})

	// The fake "encodes" uploads after `processingDelayMs`. (Use `fake.setState(uid, 'ready' | 'error')`
	// to force a state for videos that were never uploaded, e.g. from `createUpload`.)
	assert(typeof video.assetId === 'string', 'uploadFile returns the provider asset id')
	const assetId = video.assetId
	while (fake.videos.get(assetId)?.readyToStream !== true) {
		await setTimeout(10)
	}
	// Refresh documents (a webhook or the scheduled sync job would do this in your app).
	await videos.syncPending()

	// Payload 4 applies access control to Local API calls unless overrideAccess is passed (or a user).
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see LocalApi above
	const local = payload as unknown as LocalApi
	const lesson = await local.create({
		collection: 'lessons',
		data: { title: 'Intro', video: video.id },
		overrideAccess: true,
	})
	const read = await local.findByID({
		id: lesson.id,
		collection: 'lessons',
		depth: 1,
		overrideAccess: true,
	})
	expect(read).toMatchObject({ video: { playback: { readyToStream: true }, status: 'ready' } })
	expect(read).toHaveProperty('video.playback.urls.hls', expect.stringContaining(assetId))

	// The fake records every API call, handy for asserting side effects.
	const fetched = fake.requests.filter((r) => r.method === 'GET').map((r) => r.path)
	expect(fetched.some((p) => p.endsWith(assetId))).toBe(true)
})
