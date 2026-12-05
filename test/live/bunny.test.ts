/**
 * @description Live tests against a real Bunny Stream library (BUNNY_STREAM_LIBRARY_ID +
 * BUNNY_STREAM_API_KEY + BUNNY_STREAM_CDN_HOSTNAME). Skipped automatically without them. Every
 * video is titled "payload-video-streaming live: …" and tagged with the meta tag
 * creator=payload-video-streaming-test, and deleted in teardown (`npm run cleanup:live:bunny` is a
 * safety net).
 *
 * Optional: BUNNY_STREAM_TOKEN_KEY / BUNNY_CDN_TOKEN_KEY (when the library has token authentication
 * on), BUNNY_STREAM_WEBHOOK_SECRET (the Read-Only API key). These runs also answer the open
 * questions in docs/providers/bunny.md (fetch response id, `-auto` caption tags, webhook key).
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'

import * as tus from 'tus-js-client'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import type { BunnyStreamClient } from '../../src/providers/bunny/client.js'
import { bunnyOptionsFromEnv } from '../../src/providers/bunny/env.js'
import type { BunnyStreamProvider } from '../../src/providers/bunny/provider.js'
import { bunnyStream } from '../../src/providers/bunny/provider.js'

const env = bunnyOptionsFromEnv()
const enabled = Boolean(env?.libraryId && env.apiKey && env.cdnHostname)
const CREATOR = 'payload-video-streaming-test'
const fixtures = path.resolve(import.meta.dirname, '../fixtures')
const SMALL = readFileSync(path.join(fixtures, 'sample-2s.mp4'))
const VTT = readFileSync(path.join(fixtures, 'sample.en.vtt'), 'utf8')
const PUBLIC_SAMPLE =
	process.env.VIDEO_LIVE_IMPORT_URL ||
	'https://test-videos.co.uk/vids/bigbuckbunny/mp4/h264/360/Big_Buck_Bunny_360_10s_1MB.mp4'

const created = new Set<string>()

describe.skipIf(!enabled)('live Bunny Stream', () => {
	let provider: BunnyStreamProvider
	let client: BunnyStreamClient
	let readyId: string

	const waitReady = async (guid: string, timeoutMs = 300_000) => {
		const start = Date.now()
		while (Date.now() - start < timeoutMs) {
			const asset = await provider.getAsset({ assetId: guid })
			if (asset?.status === 'error') {
				throw new Error(`Video ${guid} failed: ${asset.error?.code} ${asset.error?.message}`)
			}
			if (asset?.readyToStream) {
				return asset
			}
			await new Promise((r) => setTimeout(r, 3000))
		}
		throw new Error(`Video ${guid} not ready after ${timeoutMs}ms`)
	}

	beforeAll(() => {
		provider = bunnyStream(env!)
		client = provider.client
	})

	afterAll(async () => {
		for (const guid of created) {
			await client.deleteVideo(guid).catch(() => {})
		}
	})

	it('creates a video and uploads it with tus and the server-signed headers', async () => {
		const upload = await provider.createDirectUpload({
			creator: CREATOR,
			signedPlayback: false,
			size: SMALL.length,
			title: 'payload-video-streaming live: tus',
		})
		if (upload.protocol !== 'tus') {
			throw new Error('expected a tus upload')
		}
		created.add(upload.ref.assetId!)
		await new Promise<void>((resolve, reject) => {
			new tus.Upload(SMALL, {
				endpoint: upload.endpoint,
				headers: upload.headers,
				metadata: { filetype: 'video/mp4', ...upload.metadata },
				onError: reject,
				onSuccess: () => {
					resolve()
				},
				retryDelays: [0, 1000, 3000],
			}).start()
		})
		const asset = await waitReady(upload.ref.assetId!)
		expect(asset.duration).toBeGreaterThan(1)
		expect(asset.creator).toBe(CREATOR)
		readyId = asset.assetId
	})

	it('serves the playback URLs (signed when the library uses token authentication)', async () => {
		const asset = (await provider.getAsset({ assetId: readyId }))!
		const result = await provider.playback(
			{
				assetId: readyId,
				providerData: asset.providerData,
				signedPlayback: Boolean(asset.signedPlayback),
			},
			{ allowNetwork: true, expiresIn: 600, sign: true },
		)
		// Fetch like a page would: libraries with "Block direct URL file access" (verified on a real library)
		// Answer 403 to requests without a Referer, and browsers send one.
		const page = { headers: { referer: 'https://example.com/watch' } }
		const manifest = await fetch(result.urls!.hls, page)
		expect(manifest.status).toBe(200)
		await expect(manifest.text()).resolves.toContain('#EXTM3U')
		expect((await fetch(result.urls!.thumbnail, page)).status).toBe(200)
		expect((await fetch(result.urls!.iframe, page)).status).toBe(200)
		// Without a Referer: 200, or 403 when the library blocks direct access. Anything else is a bug.
		expect([200, 403]).toContain((await fetch(result.urls!.hls)).status)
	})

	it.skipIf(!env?.embedTokenKey)(
		'enforces the embed view token: unsigned, expired and tampered player URLs are refused',
		async () => {
			const signed = await provider.playback(
				{ assetId: readyId, signedPlayback: true },
				{ allowNetwork: true, expiresIn: 600, sign: true },
			)
			const iframe = signed.urls!.iframe
			expect((await fetch(iframe)).status).toBe(200)
			expect(
				(await fetch(`https://player.mediadelivery.net/embed/${env!.libraryId}/${readyId}`)).status,
			).toBe(403)
			const tampered = iframe.replace(
				/token=([0-9a-f])/,
				(_, c: string) => `token=${c === 'a' ? 'b' : 'a'}`,
			)
			expect((await fetch(tampered)).status).toBe(403)
			const expired = await provider.playback(
				{ assetId: readyId, signedPlayback: true },
				{ allowNetwork: true, expiresIn: -60, sign: true },
			)
			expect((await fetch(expired.urls!.iframe)).status).toBe(403)
		},
	)

	it.skipIf(!env?.cdnTokenKey)(
		'enforces the CDN token: segments inherit the directory token, players may add parameters',
		async () => {
			const page = { headers: { referer: 'https://example.com/watch' } }
			const sign = async (p: BunnyStreamProvider, expiresIn = 600) =>
				p.playback(
					{ assetId: readyId, signedPlayback: true },
					{ allowNetwork: true, expiresIn, sign: true },
				)
			const { urls } = await sign(provider)
			const master = await fetch(urls!.hls, page)
			expect(master.status).toBe(200)
			// Relative playlist and segment URLs keep the token in the path.
			const variant = new URL(
				(await master.text()).split('\n').find((l) => l && !l.startsWith('#'))!,
				urls!.hls,
			).toString()
			const playlist = await fetch(variant, page)
			expect(playlist.status).toBe(200)
			const segment = new URL(
				(await playlist.text()).split('\n').find((l) => l && !l.startsWith('#'))!,
				variant,
			).toString()
			expect((await fetch(segment, page)).status).toBe(200)
			// Token_ignore_params: parameters added by players (CMCD, cache busting) still pass.
			expect((await fetch(`${segment}?CMCD=sid%3D%22x%22`, page)).status).toBe(200)
			// Unsigned and expired URLs are refused.
			const base = `https://${env!.cdnHostname}/${readyId}`
			expect((await fetch(`${base}/playlist.m3u8`, page)).status).toBe(403)
			expect((await fetch(`${base}/thumbnail.jpg`, page)).status).toBe(403)
			expect((await fetch((await sign(provider, -60)).urls!.hls, page)).status).toBe(403)
			// Strict signing (ignoreTokenParams: false) rejects parameters it didn't sign.
			const strict = bunnyStream({
				...env!,
				playback: { ...env!.playback, ignoreTokenParams: false },
			})
			const strictHls = (await sign(strict)).urls!.hls
			expect((await fetch(strictHls, page)).status).toBe(200)
			expect((await fetch(`${strictHls}?cb=1`, page)).status).toBe(403)
		},
	)

	it('uploads and deletes a caption track', async () => {
		// Bunny takes the caption file itself, so the public-URL context is never used.
		const context = { publicUrl: async () => Promise.reject(new Error('not used by Bunny')) }
		await provider.captions.upload!({ assetId: readyId }, 'en', VTT, context)
		expect((await provider.captions.list({ assetId: readyId })).map((c) => c.language)).toContain(
			'en',
		)
		await provider.captions.remove({ assetId: readyId }, 'en')
		expect(
			(await provider.captions.list({ assetId: readyId })).map((c) => c.language),
		).not.toContain('en')
	})

	it('updates the title and meta tags', async () => {
		const asset = await provider.updateAsset(
			{ assetId: readyId },
			{ meta: { campaign: 'live' }, title: 'payload-video-streaming live: renamed' },
		)
		expect(asset?.title).toBe('payload-video-streaming live: renamed')
		expect(asset?.creator).toBe(CREATOR)
	})

	it('imports from a URL', async () => {
		const asset = await provider.importFromUrl({
			creator: CREATOR,
			signedPlayback: false,
			title: 'payload-video-streaming live: import',
			url: PUBLIC_SAMPLE,
		})
		created.add(asset.assetId)
		expect(asset.title).toBe('payload-video-streaming live: import')
		await waitReady(asset.assetId)
	})

	it('lists the library (adoptExisting)', async () => {
		const page = await provider.listAssets({ creator: CREATOR })
		expect(page.assets.map((a) => a.assetId)).toContain(readyId)
	})

	it('deletes videos', async () => {
		await provider.deleteAsset({ assetId: readyId })
		created.delete(readyId)
		await expect(provider.getAsset({ assetId: readyId })).resolves.toBeNull()
	})
})
