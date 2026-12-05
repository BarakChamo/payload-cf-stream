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
import { setTimeout as sleep } from 'node:timers/promises'

import { Upload } from 'tus-js-client'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import type { BunnyStreamClient } from '../../src/providers/bunny/client.js'
import { bunnyOptionsFromEnv } from '../../src/providers/bunny/env.js'
import type { BunnyStreamProvider } from '../../src/providers/bunny/provider.js'
import { bunnyStream } from '../../src/providers/bunny/provider.js'
import { defined } from '../helpers/defined.js'
import { CREATOR, isSet, PUBLIC_SAMPLE, readFixture, readFixtureText } from './live.shared.js'
import type { Fixture } from './live.shared.js'

const env = bunnyOptionsFromEnv()
const enabled =
	env !== null && Boolean(env.libraryId) && isSet(env.apiKey) && isSet(env.cdnHostname)
// Fetch like a page would: libraries with "Block direct URL file access" (verified on a real library)
// answer 403 to requests without a Referer, and browsers send one.
const page = { headers: { referer: 'https://example.com/watch' } }

const created = new Set<string>()

/** @description The first URI line of an HLS playlist. */
const firstUri = (playlist: string): string =>
	defined(
		playlist.split('\n').find((l) => l !== '' && !l.startsWith('#')),
		'a URI line in the playlist',
	)

const statusOf = async (url: string, init?: RequestInit): Promise<number> => {
	const res = await fetch(url, init)
	return res.status
}

describe.skipIf(!enabled)('live Bunny Stream', () => {
	let provider: BunnyStreamProvider
	let client: BunnyStreamClient
	let readyId: string
	let options: NonNullable<typeof env>
	let small: Fixture
	let vtt: string

	const waitReady = async (guid: string, timeoutMs = 300_000) => {
		const start = Date.now()
		while (Date.now() - start < timeoutMs) {
			const asset = await provider.getAsset({ assetId: guid })
			if (asset?.status === 'error') {
				throw new Error(`Video ${guid} failed: ${asset.error?.code} ${asset.error?.message}`)
			}
			if (asset?.readyToStream === true) {
				return asset
			}
			await sleep(3000)
		}
		throw new Error(`Video ${guid} not ready after ${timeoutMs}ms`)
	}

	beforeAll(async () => {
		options = defined(env, 'Bunny Stream options')
		provider = bunnyStream(options)
		client = provider.client
		small = await readFixture('sample-2s.mp4')
		vtt = await readFixtureText('sample.en.vtt')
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
			size: small.length,
			title: 'payload-video-streaming live: tus',
		})
		if (upload.protocol !== 'tus') {
			throw new Error('expected a tus upload')
		}
		const assetId = defined(upload.ref.assetId, 'assetId')
		created.add(assetId)
		await new Promise<void>((resolve, reject) => {
			new Upload(small, {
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
		const asset = await waitReady(assetId)
		expect(asset.duration).toBeGreaterThan(1)
		expect(asset.creator).toBe(CREATOR)
		readyId = asset.assetId
	})

	it('serves the playback URLs (signed when the library uses token authentication)', async () => {
		const asset = defined(await provider.getAsset({ assetId: readyId }), 'asset')
		const result = await provider.playback(
			{
				assetId: readyId,
				providerData: asset.providerData,
				signedPlayback: Boolean(asset.signedPlayback),
			},
			{ allowNetwork: true, expiresIn: 600, sign: true },
		)
		const urls = defined(result.urls, 'playback URLs')
		const manifest = await fetch(urls.hls, page)
		expect(manifest.status).toBe(200)
		await expect(manifest.text()).resolves.toContain('#EXTM3U')
		await expect(statusOf(urls.thumbnail, page)).resolves.toBe(200)
		await expect(statusOf(urls.iframe, page)).resolves.toBe(200)
		// Without a Referer: 200, or 403 when the library blocks direct access. Anything else is a bug.
		expect([200, 403]).toContain(await statusOf(urls.hls))
	})

	it.skipIf(!isSet(env?.embedTokenKey))(
		'enforces the embed view token: unsigned, expired and tampered player URLs are refused',
		async () => {
			const signed = await provider.playback(
				{ assetId: readyId, signedPlayback: true },
				{ allowNetwork: true, expiresIn: 600, sign: true },
			)
			const { iframe } = defined(signed.urls, 'signed playback URLs')
			await expect(statusOf(iframe)).resolves.toBe(200)
			await expect(
				statusOf(`https://player.mediadelivery.net/embed/${options.libraryId}/${readyId}`),
			).resolves.toBe(403)
			const tampered = iframe.replace(
				/token=(?<first>[0-9a-f])/u,
				(_, c: string) => `token=${c === 'a' ? 'b' : 'a'}`,
			)
			await expect(statusOf(tampered)).resolves.toBe(403)
			const expired = await provider.playback(
				{ assetId: readyId, signedPlayback: true },
				{ allowNetwork: true, expiresIn: -60, sign: true },
			)
			await expect(statusOf(defined(expired.urls, 'expired URLs').iframe)).resolves.toBe(403)
		},
	)

	it.skipIf(!isSet(env?.cdnTokenKey))(
		'enforces the CDN token: segments inherit the directory token, players may add parameters',
		async () => {
			const sign = async (p: BunnyStreamProvider, expiresIn = 600) => {
				const result = await p.playback(
					{ assetId: readyId, signedPlayback: true },
					{ allowNetwork: true, expiresIn, sign: true },
				)
				return defined(result.urls, 'signed playback URLs')
			}
			const urls = await sign(provider)
			const master = await fetch(urls.hls, page)
			expect(master.status).toBe(200)
			// Relative playlist and segment URLs keep the token in the path.
			const variant = new URL(firstUri(await master.text()), urls.hls).toString()
			const playlist = await fetch(variant, page)
			expect(playlist.status).toBe(200)
			const segment = new URL(firstUri(await playlist.text()), variant).toString()
			await expect(statusOf(segment, page)).resolves.toBe(200)
			// Token_ignore_params: parameters added by players (CMCD, cache busting) still pass.
			await expect(statusOf(`${segment}?CMCD=sid%3D%22x%22`, page)).resolves.toBe(200)
			// Unsigned and expired URLs are refused.
			const base = `https://${options.cdnHostname}/${readyId}`
			await expect(statusOf(`${base}/playlist.m3u8`, page)).resolves.toBe(403)
			await expect(statusOf(`${base}/thumbnail.jpg`, page)).resolves.toBe(403)
			const expired = await sign(provider, -60)
			await expect(statusOf(expired.hls, page)).resolves.toBe(403)
			// Strict signing (ignoreTokenParams: false) rejects parameters it didn't sign.
			const strict = bunnyStream({
				...options,
				playback: { ...options.playback, ignoreTokenParams: false },
			})
			const { hls: strictHls } = await sign(strict)
			await expect(statusOf(strictHls, page)).resolves.toBe(200)
			await expect(statusOf(`${strictHls}?cb=1`, page)).resolves.toBe(403)
		},
	)

	it('uploads and deletes a caption track', async () => {
		// Bunny takes the caption file itself, so the public-URL context is never used.
		const context = {
			publicUrl: async (): Promise<string> => {
				throw new Error('not used by Bunny')
			},
		}
		const upload = defined(provider.captions.upload?.bind(provider.captions), 'captions.upload')
		await upload({ assetId: readyId }, 'en', vtt, context)
		const listed = await provider.captions.list({ assetId: readyId })
		expect(listed.map((c) => c.language)).toContain('en')
		await provider.captions.remove({ assetId: readyId }, 'en')
		const after = await provider.captions.list({ assetId: readyId })
		expect(after.map((c) => c.language)).not.toContain('en')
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
		const listed = await provider.listAssets({ creator: CREATOR })
		expect(listed.assets.map((a) => a.assetId)).toContain(readyId)
	})

	it('deletes videos', async () => {
		await provider.deleteAsset({ assetId: readyId })
		created.delete(readyId)
		await expect(provider.getAsset({ assetId: readyId })).resolves.toBeNull()
	})
})
