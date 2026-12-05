import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import type { CollectionConfig } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { posterCapabilities } from '../../src/core/provider.js'
import type { PlaybackUrls } from '../../src/core/provider.js'
import { parseStoryboardVtt } from '../../src/core/storyboard.js'
import { FakeBunnyStream } from '../../src/testing/bunny.js'
import type { VideoPlayback } from '../../src/types.js'
import { defined } from '../helpers/defined.js'
import {
	CAPABILITIES,
	createVideoDoc,
	Posts,
	SERVER_URL,
	setupTestPayload,
	SLUG,
	testProvider,
	Users,
} from '../helpers/payload.js'
import type { TestContext } from '../helpers/payload.js'
/**
 * @description Posters and storyboards through Payload, for any provider's fake: the poster fields,
 * what reaches the provider, the playback URLs, image posters from an upload collection, and
 * generated storyboards served at signed URLs.
 */
import { untyped } from '../helpers/typed.js'
import { asDoc, cleanup, json, readDoc } from './_helpers.js'

// 1×1 PNG
const PNG = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
	'base64',
)

const caps = posterCapabilities(CAPABILITIES)
const onBunny = testProvider() === 'bunny'
/** @description Generated storyboards: Bunny tiles its seek sprites, the others take frames by time. */
const generatedFromSprites = caps.storyboard === 'generated' && onBunny
const generatedByTime = caps.storyboard === 'generated' && !onBunny
/**
 * @description What identifies an animated poster starting 2 s in: the clip start in its URL
 * (`clip` providers), or the provider's preview file.
 */
const ANIMATED_POSTER = caps.animatedPoster === 'clip' ? /^2s?$/u : /preview\.webp/u
const animatedPosterMark = (url: string): string => {
	if (caps.animatedPoster !== 'clip') {
		return url
	}
	const params = new URL(url).searchParams
	return params.get('time') ?? params.get('start') ?? ''
}

let ctx: TestContext
let mediaDir: string

beforeAll(async () => {
	mediaDir = await mkdtemp(path.join(tmpdir(), 'pvs-media-'))
	const Media: CollectionConfig = {
		slug: 'media',
		access: { read: () => true },
		fields: [],
		upload: { staticDir: mediaDir },
	}
	ctx = await setupTestPayload({
		configOverrides: { collections: [Users, Posts, Media] },
		pluginOptions: { poster: { imageCollection: 'media' } },
	})
})

afterAll(async () => {
	await cleanup(ctx)
	await rm(mediaDir, { force: true, recursive: true })
})

const urlsOf = async (id: number | string): Promise<PlaybackUrls> => {
	const res = await ctx.api('GET', `/${SLUG}/${id}`, { as: 'admin' })
	const { playback } = await json<{ playback: VideoPlayback }>(res)
	return defined(playback.urls, 'playback URLs')
}

const patchStatus = async (id: number | string, body: object): Promise<number> => {
	const res = await ctx.api('PATCH', `/${SLUG}/${id}`, { as: 'editor', body })
	return res.status
}

/** @description `GET` a plugin URL (absolute, as in playback) without a session. */
const getStatus = async (url: URL): Promise<number> => {
	const res = await ctx.api('GET', `${url.pathname.replace(/^\/api/u, '')}${url.search}`)
	return res.status
}

/** @description The Bunny fake's record of a video. */
const bunnyVideo = (assetId: string) => {
	if (!(ctx.fake instanceof FakeBunnyStream)) {
		throw new TypeError('Frame choices are only checked against the Bunny fake')
	}
	return defined(ctx.fake.videos.get(assetId), `video ${assetId}`)
}

/**
 * @description Reads a generated storyboard: checks it is served at a signed URL without a session,
 * and that a tampered or expired signature is refused. Resolves its cues.
 */
const generatedStoryboard = async () => {
	const { doc } = await createVideoDoc(ctx, { duration: 10, height: 720, width: 1280 })
	const urls = await urlsOf(doc.id)
	const url = new URL(defined(urls.storyboard, 'storyboard URL'))
	expect(url.pathname).toBe(`/api/${SLUG}/storyboard/${doc.id}.vtt`)
	const res = await ctx.api('GET', `${url.pathname.replace(/^\/api/u, '')}${url.search}`)
	expect(res.status).toBe(200)
	expect(res.headers.get('content-type')).toMatch(/text\/vtt/u)
	const cues = parseStoryboardVtt(await res.text())
	expect(cues).toHaveLength(5)

	const tampered = new URL(url)
	tampered.searchParams.set('sig', 'x'.repeat(43))
	await expect(getStatus(tampered)).resolves.toBe(404)
	const expired = new URL(url)
	expired.searchParams.set('expires', '1000')
	await expect(getStatus(expired)).resolves.toBe(404)
	return { cues, doc }
}

describe('poster fields', () => {
	it('shows the still frame by default', async () => {
		const { doc } = await createVideoDoc(ctx, { duration: 10 })
		const urls = await urlsOf(doc.id)
		expect(urls.poster).toBe(urls.thumbnail)
	})

	it('animated posters: a chosen clip, or the provider preview', async () => {
		const { doc } = await createVideoDoc(ctx, { duration: 10 })
		await expect(
			patchStatus(doc.id, { poster: { clipDuration: 4, clipStart: 2, mode: 'animated' } }),
		).resolves.toBe(200)
		const urls = await urlsOf(doc.id)
		expect(urls.poster).not.toBe(urls.thumbnail)
		expect(urls.poster).toBe(urls.animated)
		expect(animatedPosterMark(defined(urls.poster, 'poster URL'))).toMatch(ANIMATED_POSTER)
	})

	it('image posters from the upload collection, resolved to an absolute URL', async () => {
		const warn = vi.spyOn(ctx.payload.logger, 'warn')
		const media = asDoc(
			await ctx.payload.create({
				collection: untyped('media'),
				data: untyped({}),
				file: { data: PNG, mimetype: 'image/png', name: 'poster.png', size: PNG.length },
				overrideAccess: true,
			}),
		)
		const { doc } = await createVideoDoc(ctx, { duration: 10 })
		// On Bunny, Bunny fetches the image itself and can't reach localhost: the save still succeeds.
		await expect(patchStatus(doc.id, { poster: { image: media.id, mode: 'image' } })).resolves.toBe(
			200,
		)
		const saved = await readDoc(ctx, doc.id)
		const imageUrl = saved.poster?.imageUrl
		expect(imageUrl).toMatch(new RegExp(`^${SERVER_URL}/api/media/file/poster.*\\.png$`, 'u'))
		const urls = await urlsOf(doc.id)
		expect(urls.poster).toBe(imageUrl)
		// Only providers that fetch the image themselves (frame choices: Bunny) fail to reach it.
		expect(
			warn.mock.calls.some((c) =>
				JSON.stringify(c[0]).includes('could not fetch the poster image'),
			),
		).toBe(caps.posterFrame === 'choices')
		warn.mockRestore()
	})

	it('refuses unknown poster modes', async () => {
		const { doc } = await createVideoDoc(ctx, { duration: 10 })
		await expect(patchStatus(doc.id, { poster: { mode: 'gif' } })).resolves.toBe(400)
	})

	it.runIf(caps.posterFrame === 'choices')(
		'frame choices: lists them and applies the chosen one at the provider',
		async () => {
			const { assetId, doc } = await createVideoDoc(ctx, { duration: 10 })
			const res = await ctx.api('GET', `/${SLUG}/${doc.id}/poster-choices`, { as: 'viewer' })
			const { choices } = await json<{ choices: string[] }>(res)
			expect(choices).toHaveLength(5)
			await expect(patchStatus(doc.id, { poster: { choice: 4, mode: 'frame' } })).resolves.toBe(200)
			const fakeVideo = bunnyVideo(assetId)
			expect(fakeVideo.thumbnailSource).toBe('thumbnail_4.jpg')
			// The provider copies it to a new file name; playback follows it.
			const urls = await urlsOf(doc.id)
			expect(urls.thumbnail.endsWith(`/${fakeVideo.thumbnailFileName}`)).toBe(true)
		},
	)

	it.runIf(caps.posterFrame === 'time')(
		'frame choices are not offered where frames are picked by time',
		async () => {
			const { doc } = await createVideoDoc(ctx, { duration: 10 })
			const res = await ctx.api('GET', `/${SLUG}/${doc.id}/poster-choices`, { as: 'viewer' })
			expect(res.status).toBe(501)
		},
	)
})

describe('storyboards', () => {
	it.runIf(caps.storyboard === false)('exposes none where the provider has none', async () => {
		const { doc } = await createVideoDoc(ctx, { duration: 10, height: 720, width: 1280 })
		const urls = await urlsOf(doc.id)
		expect(urls.storyboard).toBeUndefined()
	})

	it.runIf(caps.storyboard === 'native')('exposes the provider storyboard', async () => {
		const { doc } = await createVideoDoc(ctx, { duration: 10, height: 720, width: 1280 })
		const urls = await urlsOf(doc.id)
		expect(urls.storyboard).toMatch(/./u)
	})

	it.runIf(generatedByTime)('generates one from frames by time, at a signed URL', async () => {
		const { cues } = await generatedStoryboard()
		expect(new URL(defined(cues[0], 'first cue').url).searchParams.get('time')).toBe('1s')
	})

	it.runIf(generatedFromSprites)(
		"generates one from tiles of Bunny's seek sprites, at a signed URL",
		async () => {
			const { cues, doc } = await generatedStoryboard()
			const first = defined(cues[0], 'first cue')
			// One frame every 2 s, 300 px wide, 6 per row.
			expect(new URL(first.url).pathname).toMatch(
				new RegExp(`/${defined(doc.assetId, 'assetId')}/seek/_0\\.jpg$`, 'u'),
			)
			expect(cues.map((c) => c.xywh)).toStrictEqual(
				[0, 1, 2, 3, 4].map((i) => ({ h: 168, w: 300, x: i * 300, y: 0 })),
			)
			const sprite = await fetch(first.url)
			expect(sprite.status).toBe(200)
		},
	)
})
