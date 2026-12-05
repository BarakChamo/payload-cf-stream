import { setTimeout as sleep } from 'node:timers/promises'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { getVideo } from '../../src/index.js'
import { StreamClient } from '../../src/providers/cloudflare/client.js'
import { cloudflareStream } from '../../src/providers/cloudflare/provider.js'
import { defined } from '../helpers/defined.js'
import { setupCloudflarePayload, SLUG } from '../helpers/payload.js'
/**
 * @description The plugin end to end against a real Cloudflare Stream account
 * (CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_STREAM_API_TOKEN): Payload with the real provider instead of
 * the fake. Skipped automatically without credentials. Every video is tagged with
 * creator=payload-video-streaming-test and deleted in teardown (`npm run cleanup:live` is a safety
 * net).
 */
import { typed } from '../helpers/typed.js'
import {
	credentials,
	enabled,
	pollCloudflare,
	realProviderOptions,
	waitReady,
} from './cloudflare.shared.js'
import { CREATOR, json, readFixture } from './live.shared.js'
import type { Fixture } from './live.shared.js'

interface Playback {
	signed?: boolean
	urls: { hls: string }
}

interface TrackedDoc {
	id: number | string
	readyToStream?: boolean | null
}

describe.skipIf(!enabled)('live plugin end-to-end (Payload + real Cloudflare)', () => {
	const created = new Set<string>()
	let ctx: Awaited<ReturnType<typeof setupCloudflarePayload>> | undefined
	let client: StreamClient
	let small: Fixture

	beforeAll(async () => {
		client = new StreamClient(credentials())
		small = await readFixture('sample-2s.mp4')
		ctx = await setupCloudflarePayload({
			pluginOptions: { upload: { creator: () => CREATOR } },
			// The real account instead of the fake.
			providerOptions: realProviderOptions(),
		})
	})

	afterAll(async () => {
		await ctx?.cleanup()
		for (const uid of created) {
			await client.deleteVideo(uid).catch(() => {})
		}
	})

	it('upload via endpoint → browser upload → sync → signed playback → delete removes it from Cloudflare', async () => {
		const { api, payload, provider } = defined(ctx, 'Payload test context')
		const res = await api('POST', `/${SLUG}/upload`, {
			as: 'editor',
			body: {
				filename: 'live.mp4',
				size: small.length,
				title: 'payload-video-streaming live: plugin',
			},
		})
		expect(res.status).toBe(201)
		const result = await json<{
			assetId: string
			id: number | string
			upload: { protocol: string; url: string }
		}>(res)
		const upload = { id: result.id, uid: result.assetId }
		created.add(upload.uid)
		expect(result.upload.protocol).toBe('post')

		const form = new FormData()
		form.append('file', new Blob([small], { type: 'video/mp4' }), 'live.mp4')
		const sent = await fetch(result.upload.url, { body: form, method: 'POST' })
		expect(sent.status).toBe(200)

		await waitReady(client, upload.uid)
		const synced = await json<{ doc: { duration: number } }>(
			await api('POST', `/${SLUG}/${upload.id}/sync`, { as: 'editor' }),
		)
		expect(synced.doc).toMatchObject({
			assetId: upload.uid,
			provider: 'cloudflare',
			readyToStream: true,
			status: 'ready',
		})
		expect(synced.doc.duration).toBeGreaterThan(1)

		// Public playback (customer code auto-discovered)
		const pub = await json<Playback>(await api('GET', `/${SLUG}/${upload.id}/playback`))
		const publicHls = await fetch(pub.urls.hls)
		expect(publicHls.status).toBe(200)

		// Turn on the provider's signedPlayback (one setting for all its videos) and apply it to existing videos
		;(provider.options as { signedPlayback?: boolean }).signedPlayback = true
		const applied = await getVideo(payload).applySigning()
		expect(applied.updated).toBeGreaterThanOrEqual(1)
		const video = await client.getVideo(upload.uid)
		expect(video.requireSignedURLs).toBe(true)
		expect([401, 403]).toContain(await pollCloudflare(pub.urls.hls, [401, 403]))

		// Signed playback via the plugin (Cloudflare /token fallback, no signing key configured)
		const signed = await json<Playback>(await api('GET', `/${SLUG}/${upload.id}/playback`))
		expect(signed.signed).toBe(true)
		await expect(pollCloudflare(signed.urls.hls, [200])).resolves.toBe(200)

		// A provider with a self-signing key
		const key = await client.createSigningKey()
		try {
			const signing = cloudflareStream({
				...credentials(),
				signingKey: { keyId: key.id, pem: key.pem },
			})
			const service = getVideo(payload)
			const { createLocalRequest } = await import('../../src/utils/localReq.js')
			const doc = await service.findDoc(upload.id, await createLocalRequest(payload))
			const selfSigned = await signing.playback(
				{ assetId: defined(doc.assetId, 'assetId'), signedPlayback: true },
				{ allowNetwork: false, expiresIn: 300, sign: true },
			)
			await expect(
				pollCloudflare(defined(selfSigned.urls, 'playback URLs').hls, [200]),
			).resolves.toBe(200)
		} finally {
			await client.deleteSigningKey(key.id)
		}

		// Delete the document → video deleted from Cloudflare
		const deleted = await api('DELETE', `/${SLUG}/${upload.id}`, { as: 'admin' })
		expect(deleted.status).toBe(200)
		await expect(client.getVideo(upload.uid)).rejects.toMatchObject({ isNotFound: true })
		created.delete(upload.uid)
	})

	it('adoptExisting + syncPending: an untracked Cloudflare video is adopted and settled without webhooks', async () => {
		const { api, payload } = defined(ctx, 'Payload test context')
		const creator = `${CREATOR}-adopt-${Date.now()}`
		const direct = await client.createDirectUpload({
			creator,
			maxDurationSeconds: 60,
			meta: { name: 'payload-video-streaming live: adopt' },
		})
		created.add(direct.uid)
		const form = new FormData()
		form.append('file', new Blob([small], { type: 'video/mp4' }), 'adopt.mp4')
		const sent = await fetch(direct.uploadURL, { body: form, method: 'POST' })
		expect(sent.status).toBe(200)

		const service = getVideo(payload)
		await expect(service.adoptExisting({ creator })).resolves.toStrictEqual({
			created: 1,
			skipped: 0,
		})
		await expect(service.adoptExisting({ creator })).resolves.toStrictEqual({
			created: 0,
			skipped: 1,
		})
		const { docs } = await payload.find({
			collection: SLUG,
			overrideAccess: true,
			where: { assetId: { equals: direct.uid } },
		})
		// Title comes from Cloudflare's meta.name (a basic upload sets it to the file name).
		const video = await client.getVideo(direct.uid)
		expect(docs[0]).toMatchObject({ title: video.meta?.name })

		const deadline = Date.now() + 300_000
		let doc = typed<TrackedDoc>(docs[0])
		while (doc.readyToStream !== true && Date.now() < deadline) {
			await sleep(3000)
			await service.syncPending()
			doc = typed<TrackedDoc>(
				await payload.findByID({ id: doc.id, collection: SLUG, overrideAccess: true }),
			)
		}
		expect(doc).toMatchObject({ readyToStream: true, status: 'ready' })

		const deleted = await api('DELETE', `/${SLUG}/${doc.id}`, { as: 'admin' })
		expect(deleted.status).toBe(200)
		await expect(client.getVideo(direct.uid)).rejects.toMatchObject({ isNotFound: true })
		created.delete(direct.uid)
	})
})
