/**
 * @description Live posters and storyboards against each real provider configured in `.env` (skipped without
 * credentials): frame URLs, animated clips, poster parameters for the providers' players, Bunny's
 * generated thumbnails and image thumbnails, and storyboards. Imports one short public video per
 * provider and deletes it afterwards.
 */
import { setTimeout as sleep } from 'node:timers/promises'

import { afterAll, assert, describe, expect, it } from 'vitest'

import type { NeutralAsset, StoredAsset, VideoProvider } from '../../src/core/provider.js'
import { buildStoryboardVtt, parseStoryboardVtt } from '../../src/core/storyboard.js'
import { videoOptionsFromEnv } from '../../src/env.js'
import { defined } from '../helpers/defined.js'
import { CREATOR, envOr, PUBLIC_SAMPLE } from './live.shared.js'

/** @description A public image providers can fetch (Bunny downloads image thumbnails itself). */
const PUBLIC_IMAGE = envOr(
	'VIDEO_LIVE_IMAGE_URL',
	'https://avatars.githubusercontent.com/u/9919?s=320&v=4',
)
// Bunny libraries with "Block direct URL file access" need a Referer, as browsers send.
const page = { headers: { referer: 'https://example.com/watch' } }
const play = { allowNetwork: true, expiresIn: 600, sign: true }

const providers = (() => {
	try {
		return videoOptionsFromEnv().providers
	} catch {
		return []
	}
})()
const byId = (id: string) => providers.find((p) => p.id === id)
const cleanups: (() => Promise<void>)[] = []

afterAll(async () => {
	for (const cleanup of cleanups) {
		await cleanup().catch(() => {})
	}
})

const importReady = async (provider: VideoProvider): Promise<NeutralAsset> => {
	const created = defined(
		await provider.importFromUrl?.({
			creator: CREATOR,
			signedPlayback: false,
			title: 'payload-video-streaming live: posters',
			url: PUBLIC_SAMPLE,
		}),
		'imported asset',
	)
	cleanups.push(async () =>
		provider.deleteAsset({ assetId: created.assetId, playbackId: created.playbackId }),
	)
	let asset = created
	for (let i = 0; i < 160 && !asset.readyToStream; i += 1) {
		await sleep(3000)
		asset = defined(await provider.getAsset({ assetId: created.assetId }), 'asset')
	}
	expect(asset.readyToStream).toBe(true)
	return asset
}

const stored = (asset: NeutralAsset) => ({
	assetId: asset.assetId,
	duration: asset.duration,
	playbackId: asset.playbackId,
	providerData: asset.providerData,
	signedPlayback: false,
})

const playbackUrls = async (provider: VideoProvider, input: StoredAsset) => {
	const result = await provider.playback(input, play)
	return defined(result.urls, 'playback URLs')
}

/** @description The thumbnail file Bunny reports for an asset. */
const thumbnailFile = (asset: NeutralAsset): unknown => asset.providerData?.thumbnailFileName

const expectImage = async (url: string, type: RegExp) => {
	const res = await fetch(url, page)
	assert.strictEqual(res.status, 200, url)
	assert.match(String(res.headers.get('content-type')), type, url)
	const body = await res.arrayBuffer()
	assert.isAbove(body.byteLength, 100, url)
}

const statusOf = async (url: string) => {
	const res = await fetch(url)
	return res.status
}

const bytes = async (url: string) => {
	const res = await fetch(url, page)
	return Buffer.from(await res.arrayBuffer())
}

describe.skipIf(!byId('cloudflare'))('live Cloudflare Stream posters and storyboards', () => {
	it('serves frames by time, GIF clips, and the poster for its player; generated storyboards load', async () => {
		const cf = defined(byId('cloudflare'), 'Cloudflare provider')
		const asset = await importReady(cf)
		const clip = await playbackUrls(cf, {
			...stored(asset),
			poster: { clip: { duration: 2, start: 3 }, mode: 'animated' },
		})
		await expectImage(defined(clip.poster, 'poster'), /image\/gif/u)
		expect(new URL(clip.iframe).searchParams.get('poster')).toBe(clip.poster)
		await expect(statusOf(clip.iframe)).resolves.toBe(200)

		const urls = await playbackUrls(cf, stored(asset))
		const frameUrl = defined(cf.frameUrl?.bind(cf), 'frameUrl')
		const vtt = buildStoryboardVtt(defined(asset.duration, 'duration'), (s) =>
			frameUrl(urls.thumbnail, s, { height: 90 }),
		)
		const cues = parseStoryboardVtt(vtt)
		expect(cues.length).toBeGreaterThan(2)
		for (const cue of [defined(cues[0], 'first cue'), defined(cues.at(-1), 'last cue')]) {
			await expectImage(cue.url, /image\/jpeg/u)
		}
	})
})

describe.skipIf(!byId('mux'))('live Mux posters and storyboards', () => {
	it('serves animated WebP clips, the poster for Mux Player, and its own storyboard', async () => {
		const mux = defined(byId('mux'), 'Mux provider')
		const asset = await importReady(mux)
		const clip = await playbackUrls(mux, {
			...stored(asset),
			poster: { clip: { duration: 3, start: 2 }, mode: 'animated' },
		})
		await expectImage(defined(clip.poster, 'poster'), /image\/webp/u)
		expect(new URL(clip.iframe).searchParams.get('poster')).toBe(clip.poster)
		await expect(statusOf(clip.iframe)).resolves.toBe(200)

		const frameUrl = defined(mux.frameUrl?.bind(mux), 'frameUrl')
		await expectImage(frameUrl(clip.thumbnail, 4, { height: 90 }), /image\/jpeg/u)
		const res = await fetch(defined(clip.storyboard, 'storyboard'))
		expect(res.status).toBe(200)
		const cues = parseStoryboardVtt(await res.text(), clip.storyboard)
		expect(cues.length).toBeGreaterThan(2)
		const first = defined(cues[0], 'first cue')
		expect(Boolean(first.xywh)).toBe(true)
		await expectImage(first.url, /image\/(?:jpeg|webp)/u)
	})
})

describe.skipIf(!byId('bunny'))('live Bunny Stream posters', () => {
	it('applies one of its generated thumbnails, sets an image thumbnail, and has an animated preview', async () => {
		const bunny = defined(byId('bunny'), 'Bunny provider')
		const asset = await importReady(bunny)
		const choices = defined(bunny.posterChoices?.(stored(asset)), 'poster choices')
		expect(choices).toHaveLength(5)
		for (const url of choices) {
			await expectImage(url, /image\/jpeg/u)
		}

		// Bunny copies the chosen thumbnail to a new, uniquely named file (verified 2026-12-04), so CDN
		// caches never serve a stale poster.
		const chosen = defined(
			await bunny.updateAsset({ assetId: asset.assetId }, { poster: { choice: 2 } }, {}),
			'updated asset',
		)
		const file = thumbnailFile(chosen)
		expect(file).toMatch(/^thumbnail_[0-9a-f]+\.jpg$/u)
		const urls = await playbackUrls(bunny, stored(chosen))
		// Compare the path: with token authentication on, the URL also carries `?token=…`.
		expect(new URL(urls.thumbnail).pathname.endsWith(`/${String(file)}`)).toBe(true)
		const served = await bytes(urls.thumbnail)
		const second = await bytes(defined(choices[1], 'second choice'))
		expect(served.equals(second)).toBe(true)

		const withImage = defined(
			await bunny.updateAsset(
				{ assetId: asset.assetId },
				{ poster: { imageUrl: PUBLIC_IMAGE } },
				{},
			),
			'updated asset',
		)
		expect(thumbnailFile(withImage)).not.toBe(file)
		const imageUrls = await playbackUrls(bunny, stored(withImage))
		await expectImage(imageUrls.thumbnail, /image\//u)

		const preview = await playbackUrls(bunny, {
			...stored(asset),
			poster: { clip: { duration: 3, start: 0 }, mode: 'animated' },
		})
		await expectImage(defined(preview.poster, 'poster'), /image\/webp/u)
	})
})
