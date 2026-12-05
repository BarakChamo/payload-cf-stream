/**
 * @description Live posters and storyboards against each real provider configured in `.env` (skipped without
 * credentials): frame URLs, animated clips, poster parameters for the providers' players, Bunny's
 * generated thumbnails and image thumbnails, and storyboards. Imports one short public video per
 * provider and deletes it afterwards.
 */
import { afterAll, describe, expect, it } from 'vitest'

import type { NeutralAsset, VideoProvider } from '../../src/core/provider.js'
import { buildStoryboardVtt, parseStoryboardVtt } from '../../src/core/storyboard.js'
import { videoOptionsFromEnv } from '../../src/env.js'

const SAMPLE =
	process.env.VIDEO_LIVE_IMPORT_URL ||
	'https://test-videos.co.uk/vids/bigbuckbunny/mp4/h264/360/Big_Buck_Bunny_360_10s_1MB.mp4'
/** @description A public image providers can fetch (Bunny downloads image thumbnails itself). */
const PUBLIC_IMAGE =
	process.env.VIDEO_LIVE_IMAGE_URL || 'https://avatars.githubusercontent.com/u/9919?s=320&v=4'
const CREATOR = 'payload-video-streaming-test'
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
		await cleanup().catch(() => undefined)
	}
})

const importReady = async (provider: VideoProvider): Promise<NeutralAsset> => {
	const created = await provider.importFromUrl!({
		creator: CREATOR,
		signedPlayback: false,
		title: 'payload-video-streaming live: posters',
		url: SAMPLE,
	})
	cleanups.push(() =>
		provider.deleteAsset({ assetId: created.assetId, playbackId: created.playbackId }),
	)
	let asset = created
	for (let i = 0; i < 160 && !asset.readyToStream; i++) {
		await new Promise((r) => setTimeout(r, 3000))
		asset = (await provider.getAsset({ assetId: created.assetId }))!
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

const expectImage = async (url: string, type: RegExp) => {
	const res = await fetch(url, page)
	expect(res.status, url).toBe(200)
	expect(res.headers.get('content-type'), url).toMatch(type)
	expect((await res.arrayBuffer()).byteLength, url).toBeGreaterThan(100)
}

describe.skipIf(!byId('cloudflare'))('live Cloudflare Stream posters and storyboards', () => {
	it('serves frames by time, GIF clips, and the poster for its player; generated storyboards load', async () => {
		const cf = byId('cloudflare')!
		const asset = await importReady(cf)
		const clip = (
			await cf.playback(
				{ ...stored(asset), poster: { clip: { duration: 2, start: 3 }, mode: 'animated' } },
				play,
			)
		).urls!
		await expectImage(clip.poster!, /image\/gif/)
		expect(new URL(clip.iframe).searchParams.get('poster')).toBe(clip.poster)
		expect((await fetch(clip.iframe)).status).toBe(200)

		const urls = (await cf.playback(stored(asset), play)).urls!
		const vtt = buildStoryboardVtt(asset.duration!, (s) =>
			cf.frameUrl!(urls.thumbnail, s, { height: 90 }),
		)
		const cues = parseStoryboardVtt(vtt)
		expect(cues.length).toBeGreaterThan(2)
		for (const cue of [cues[0]!, cues.at(-1)!]) {
			await expectImage(cue.url, /image\/jpeg/)
		}
	})
})

describe.skipIf(!byId('mux'))('live Mux posters and storyboards', () => {
	it('serves animated WebP clips, the poster for Mux Player, and its own storyboard', async () => {
		const mux = byId('mux')!
		const asset = await importReady(mux)
		const clip = (
			await mux.playback(
				{ ...stored(asset), poster: { clip: { duration: 3, start: 2 }, mode: 'animated' } },
				play,
			)
		).urls!
		await expectImage(clip.poster!, /image\/webp/)
		expect(new URL(clip.iframe).searchParams.get('poster')).toBe(clip.poster)
		expect((await fetch(clip.iframe)).status).toBe(200)

		await expectImage(mux.frameUrl!(clip.thumbnail, 4, { height: 90 }), /image\/jpeg/)
		const res = await fetch(clip.storyboard!)
		expect(res.status).toBe(200)
		const cues = parseStoryboardVtt(await res.text(), clip.storyboard)
		expect(cues.length).toBeGreaterThan(2)
		expect(cues[0]!.xywh).toBeTruthy()
		await expectImage(cues[0]!.url, /image\/(jpeg|webp)/)
	})
})

describe.skipIf(!byId('bunny'))('live Bunny Stream posters', () => {
	it('applies one of its generated thumbnails, sets an image thumbnail, and has an animated preview', async () => {
		const bunny = byId('bunny')!
		const asset = await importReady(bunny)
		const choices = bunny.posterChoices!(stored(asset))
		expect(choices).toHaveLength(5)
		for (const url of choices) {
			await expectImage(url, /image\/jpeg/)
		}

		// Bunny copies the chosen thumbnail to a new, uniquely named file (verified 2026-12-04), so CDN
		// caches never serve a stale poster.
		const chosen = (await bunny.updateAsset(
			{ assetId: asset.assetId },
			{ poster: { choice: 2 } },
			{},
		))!
		const file = (chosen.providerData as { thumbnailFileName?: string }).thumbnailFileName
		expect(file).toMatch(/^thumbnail_[0-9a-f]+\.jpg$/)
		const urls = (await bunny.playback(stored(chosen), play)).urls!
		expect(urls.thumbnail.endsWith(`/${file}`)).toBe(true)
		const bytes = async (url: string) => Buffer.from(await (await fetch(url, page)).arrayBuffer())
		expect((await bytes(urls.thumbnail)).equals(await bytes(choices[1]!))).toBe(true)

		const withImage = (await bunny.updateAsset(
			{ assetId: asset.assetId },
			{ poster: { imageUrl: PUBLIC_IMAGE } },
			{},
		))!
		const imageFile = (withImage.providerData as { thumbnailFileName?: string }).thumbnailFileName
		expect(imageFile).not.toBe(file)
		const imageUrls = (await bunny.playback(stored(withImage), play)).urls!
		await expectImage(imageUrls.thumbnail, /image\//)

		const preview = (
			await bunny.playback(
				{ ...stored(asset), poster: { clip: { duration: 3, start: 0 }, mode: 'animated' } },
				play,
			)
		).urls!
		await expectImage(preview.poster!, /image\/webp/)
	})
})
