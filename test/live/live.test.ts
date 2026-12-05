import { setTimeout as sleep } from 'node:timers/promises'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { StreamClient } from '../../src/providers/cloudflare/client.js'
import { cloudflareStream } from '../../src/providers/cloudflare/provider.js'
import { signStreamToken } from '../../src/providers/cloudflare/signing.js'
import { buildPlaybackUrls, extractCustomerCode } from '../../src/providers/cloudflare/urls.js'
import { defined } from '../helpers/defined.js'
/**
 * @description Live tests against a real Cloudflare Stream account (CLOUDFLARE_ACCOUNT_ID +
 * CLOUDFLARE_STREAM_API_TOKEN). Skipped automatically without credentials. Every video is tagged
 * with creator=payload-video-streaming-test and deleted in teardown (`npm run cleanup:live` is a
 * safety net). The upload paths, the plugin end to end and watermarks have their own files
 * (live-*.test.ts).
 */
import { typed } from '../helpers/typed.js'
import { credentials, enabled, pollCloudflare, waitReady } from './cloudflare.shared.js'
import { audioLines, CREATOR, PUBLIC_AUDIO, readFixture, readFixtureText } from './live.shared.js'
import type { Fixture } from './live.shared.js'

type AudioTrackUpdate = Parameters<
	NonNullable<ReturnType<typeof cloudflareStream>['audioTracks']['update']>
>[2]

const hasEs = (lines: string[]) => lines.some((l) => l.includes('NAME="Live ES"'))

describe.skipIf(!enabled)('live Cloudflare Stream', () => {
	const created = new Set<string>()
	let client: StreamClient
	let customerCode: string
	let readyUID: string
	let small: Fixture
	let vtt: string

	beforeAll(async () => {
		client = new StreamClient(credentials())
		small = await readFixture('sample-2s.mp4')
		vtt = await readFixtureText('sample.en.vtt')
	})

	afterAll(async () => {
		for (const uid of created) {
			await client.deleteVideo(uid).catch(() => {})
		}
	})

	it('reads storage usage (token has Stream access)', async () => {
		const usage = await client.storageUsage()
		expect(usage.totalStorageMinutesLimit).toBeGreaterThan(0)
	})

	it('direct creator upload (basic POST, as a browser would) → ready → HLS manifest is served', async () => {
		const { uid, uploadURL } = await client.createDirectUpload({
			creator: CREATOR,
			maxDurationSeconds: 60,
			meta: { name: 'payload-video-streaming live: direct' },
		})
		created.add(uid)
		const form = new FormData()
		form.append('file', new Blob([small], { type: 'video/mp4' }), 'sample-2s.mp4')
		const res = await fetch(uploadURL, { body: form, method: 'POST' })
		expect(res.status).toBe(200)

		const video = await waitReady(client, uid)
		expect(video.duration).toBeGreaterThan(1)
		expect(video.creator).toBe(CREATOR)
		const code = extractCustomerCode(video.playback?.hls) ?? extractCustomerCode(video.preview)
		expect(Boolean(code)).toBe(true)
		customerCode = defined(code, 'customer code')
		readyUID = uid

		const urls = buildPlaybackUrls(customerCode, uid)
		expect(urls.hls).toBe(video.playback?.hls)
		const manifest = await fetch(urls.hls)
		expect(manifest.status).toBe(200)
		await expect(manifest.text()).resolves.toContain('#EXTM3U')
		const thumbnail = await fetch(urls.thumbnail)
		expect(thumbnail.status).toBe(200)
	})

	it('signed URLs: unsigned access blocked; self-signed and API tokens work', async () => {
		expect(Boolean(readyUID)).toBe(true)
		await client.updateVideo(readyUID, { requireSignedURLs: true })
		expect([401, 403]).toContain(
			await pollCloudflare(buildPlaybackUrls(customerCode, readyUID).hls, [401, 403]),
		)

		const key = await client.createSigningKey()
		try {
			expect(Boolean(key.pem)).toBe(true)
			const pem = defined(key.pem, 'signing key PEM')
			const token = signStreamToken({ expiresIn: 300, keyId: key.id, pem, videoUID: readyUID })
			// Newly created keys can take a moment to propagate
			await expect(pollCloudflare(buildPlaybackUrls(customerCode, token).hls, [200])).resolves.toBe(
				200,
			)

			const blocked = signStreamToken({
				accessRules: [{ action: 'block', type: 'any' }],
				expiresIn: 300,
				keyId: key.id,
				pem,
				videoUID: readyUID,
			})
			expect([401, 403]).toContain(
				await pollCloudflare(buildPlaybackUrls(customerCode, blocked).hls, [401, 403]),
			)

			const apiToken = await client.createToken(readyUID, {
				exp: Math.floor(Date.now() / 1000) + 300,
			})
			await expect(
				pollCloudflare(buildPlaybackUrls(customerCode, apiToken).hls, [200]),
			).resolves.toBe(200)
		} finally {
			await client.deleteSigningKey(key.id)
			await client.updateVideo(readyUID, { requireSignedURLs: false })
		}
	})

	it('captions: upload VTT, list, read, delete', async () => {
		const caption = await client.uploadCaption(readyUID, 'en', vtt)
		expect(caption.language).toBe('en')
		const list = await client.listCaptions(readyUID)
		expect(list.map((c) => c.language)).toContain('en')
		await expect(client.getCaptionVtt(readyUID, 'en')).resolves.toContain('WEBVTT')
		await client.deleteCaption(readyUID, 'en')
		const after = await client.listCaptions(readyUID)
		expect(after.map((c) => c.language)).not.toContain('en')
	})

	it('captions: AI generation is accepted and finishes processing', async () => {
		const generated = await client.generateCaption(readyUID, 'en')
		expect(generated.language).toBe('en')
		expect(generated.generated).toBe(true)
		const start = Date.now()
		let status = generated.status
		while (status === 'inprogress' && Date.now() - start < 300_000) {
			await sleep(5000)
			const captions = await client.listCaptions(readyUID)
			status = captions.find((c) => c.language === 'en')?.status
		}
		// The fixture is a sine tone (no speech), so Cloudflare may legitimately finish with an error;
		// what matters is that the request is accepted and processing completes.
		// oxlint-disable-next-line eslint/no-console -- the live run's report: Cloudflare's verdict on a speechless fixture, for whoever runs the suite
		console.log(`[live] AI caption generation finished with status: ${status}`)
		expect(['ready', 'error']).toContain(status)
		await client.deleteCaption(readyUID, 'en').catch(() => {})
	})

	it('audio tracks: add from a URL, HLS manifest, rename, default, delete', async () => {
		const stream = cloudflareStream(credentials())
		const ref = { assetId: readyUID }
		const first = await stream.audioTracks.add(ref, { label: 'Live ES', url: PUBLIC_AUDIO })
		expect(first).toMatchObject({ default: false, label: 'Live ES', status: 'processing' })
		const second = await stream.audioTracks.add(ref, { label: 'Live FR', url: PUBLIC_AUDIO })
		let tracks = await stream.audioTracks.list(ref)
		for (let i = 0; i < 60 && tracks.some((t) => t.status !== 'ready'); i += 1) {
			await sleep(5000)
			tracks = await stream.audioTracks.list(ref)
		}
		expect(
			tracks.map((t) => [t.label, t.status]).toSorted((a, b) => String(a).localeCompare(String(b))),
		).toStrictEqual([
			['Live ES', 'ready'],
			['Live FR', 'ready'],
		])

		const hls = buildPlaybackUrls(customerCode, readyUID).hls
		let lines: string[] = []
		for (let i = 0; i < 20 && !hasEs(lines); i += 1) {
			lines = await audioLines(hls)
			if (!hasEs(lines)) {
				await sleep(5000)
			}
		}
		// The video's own audio is the default rendition, named "original".
		expect(lines.some((l) => l.includes('NAME="original"') && l.includes('DEFAULT=YES'))).toBe(true)
		expect(lines.some((l) => l.includes('NAME="Live ES"') && l.includes('DEFAULT=NO'))).toBe(true)

		await expect(
			stream.audioTracks.update?.(ref, first.id, { label: 'Live Español' }),
		).resolves.toMatchObject({
			label: 'Live Español',
		})
		await expect(
			stream.audioTracks.update?.(ref, first.id, { default: true }),
		).resolves.toMatchObject({
			default: true,
		})
		// `default: false` is ignored: a default can only move to another track.
		await expect(
			stream.audioTracks.update?.(ref, first.id, typed<AudioTrackUpdate>({ default: false })),
		).resolves.toMatchObject({ default: true })
		let defaultInManifest = false
		for (let i = 0; i < 20 && !defaultInManifest; i += 1) {
			const current = await audioLines(hls)
			defaultInManifest = current.some(
				(l) => l.includes('NAME="Live Español"') && l.includes('DEFAULT=YES'),
			)
			if (!defaultInManifest) {
				await sleep(6000)
			}
		}
		// oxlint-disable-next-line eslint/no-console -- the live run's report: how quickly Cloudflare's manifest follows, for whoever runs the suite
		console.log(
			`[live] Cloudflare manifest marks the new default audio track within 2 minutes: ${defaultInManifest}`,
		)
		await expect(stream.audioTracks.remove(ref, first.id)).rejects.toThrow(/default/u)
		await stream.audioTracks.remove(ref, second.id)
		const remaining = await stream.audioTracks.list(ref)
		expect(remaining.map((t) => t.label)).toStrictEqual(['Live Español'])
		// The default track goes with the video (deleted in teardown).
	})

	it('downloads: create MP4, read status, delete', async () => {
		const createdDl = await client.createDownload(readyUID)
		expect(['inprogress', 'ready']).toContain(createdDl.default?.status)
		const state = await client.getDownloads(readyUID)
		expect(state.default).toBeDefined()
		await client.deleteDownload(readyUID)
	})

	it('webhook configuration is readable (registration only with VIDEO_LIVE_ALLOW_WEBHOOK=true)', async () => {
		const existing = await client.getWebhook()
		expect(existing === null || typeof existing.notificationUrl === 'string').toBe(true)
		if (process.env.VIDEO_LIVE_ALLOW_WEBHOOK !== 'true') {
			return
		}
		// Only one webhook per account: restore whatever was there before.
		const set = await client.setWebhook('https://example.com/api/videos/webhook/cloudflare')
		expect(Boolean(set.secret)).toBe(true)
		await (existing === null ? client.deleteWebhook() : client.setWebhook(existing.notificationUrl))
	})

	it('surfaces API errors clearly (unknown video → 404)', async () => {
		await expect(client.getVideo('00000000000000000000000000000000')).rejects.toMatchObject({
			isNotFound: true,
		})
	})
})
