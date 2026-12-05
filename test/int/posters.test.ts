import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

/**
 * @description Posters and storyboards through Payload, for any provider's fake: the poster fields,
 * what reaches the provider, the playback URLs, image posters from an upload collection, and
 * generated storyboards served at signed URLs.
 */
import type { CollectionConfig } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { posterCapabilities } from '../../src/core/provider.js'
import { parseStoryboardVtt } from '../../src/core/storyboard.js'
import type { VideoPlayback } from '../../src/types.js'
import {
	CAPABILITIES,
	createVideoDoc,
	Posts,
	SERVER_URL,
	setupTestPayload,
	SLUG,
	Users,
} from '../helpers/payload.js'
import type { TestContext } from '../helpers/payload.js'

const mediaDir = mkdtempSync(path.join(tmpdir(), 'pvs-media-'))
const Media: CollectionConfig = {
	slug: 'media',
	access: { read: () => true },
	fields: [],
	upload: { staticDir: mediaDir },
}
// 1×1 PNG
const PNG = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
	'base64',
)

let ctx: TestContext
const caps = posterCapabilities(CAPABILITIES)

beforeAll(async () => {
	ctx = await setupTestPayload({
		configOverrides: { collections: [Users, Posts, Media] },
		pluginOptions: { poster: { imageCollection: 'media' } },
	})
})

afterAll(async () => {
	await ctx?.cleanup()
	rmSync(mediaDir, { force: true, recursive: true })
})

const playbackOf = async (id: number | string) =>
	(
		(await (await ctx.api('GET', `/${SLUG}/${id}`, { as: 'admin' })).json()) as {
			playback: VideoPlayback
		}
	).playback

const patch = async (id: number | string, body: object) =>
	ctx.api('PATCH', `/${SLUG}/${id}`, { as: 'editor', body })

describe('poster fields', () => {
	it('shows the still frame by default', async () => {
		const { doc } = await createVideoDoc(ctx, { duration: 10 })
		const { urls } = await playbackOf(doc.id)
		expect(urls!.poster).toBe(urls!.thumbnail)
	})

	it('animated posters: a chosen clip, or the provider preview', async () => {
		const { doc } = await createVideoDoc(ctx, { duration: 10 })
		expect(
			(await patch(doc.id, { poster: { clipDuration: 4, clipStart: 2, mode: 'animated' } })).status,
		).toBe(200)
		const { urls } = await playbackOf(doc.id)
		expect(urls!.poster).not.toBe(urls!.thumbnail)
		expect(urls!.poster).toBe(urls!.animated)
		if (caps.animatedPoster === 'clip') {
			const params = new URL(urls!.poster!).searchParams
			expect(params.get('time') ?? params.get('start')).toMatch(/^2s?$/)
		} else {
			expect(urls!.poster).toMatch(/preview\.webp/)
		}
	})

	it('image posters from the upload collection, resolved to an absolute URL', async () => {
		const warn = vi.spyOn(ctx.payload.logger, 'warn')
		const media = (await ctx.payload.create({
			collection: 'media' as never,
			data: {} as never,
			file: { data: PNG, mimetype: 'image/png', name: 'poster.png', size: PNG.length },
			overrideAccess: true,
		})) as unknown as { id: number | string }
		const { doc } = await createVideoDoc(ctx, { duration: 10 })
		// On Bunny, Bunny fetches the image itself and can't reach localhost: the save still succeeds.
		expect((await patch(doc.id, { poster: { image: media.id, mode: 'image' } })).status).toBe(200)
		const saved = (await ctx.payload.findByID({
			id: doc.id,
			collection: SLUG,
			overrideAccess: true,
		})) as unknown as {
			poster: { imageUrl: string }
		}
		expect(saved.poster.imageUrl).toMatch(
			new RegExp(`^${SERVER_URL}/api/media/file/poster.*\\.png$`),
		)
		const { urls } = await playbackOf(doc.id)
		expect(urls!.poster).toBe(saved.poster.imageUrl)
		if (caps.posterFrame === 'choices') {
			expect(
				warn.mock.calls.some((c) =>
					JSON.stringify(c[0]).includes('could not fetch the poster image'),
				),
			).toBe(true)
		}
		warn.mockRestore()
	})

	it('refuses unknown poster modes', async () => {
		const { doc } = await createVideoDoc(ctx, { duration: 10 })
		expect((await patch(doc.id, { poster: { mode: 'gif' } })).status).toBe(400)
	})

	it.runIf(caps.posterFrame === 'choices')(
		'frame choices: lists them and applies the chosen one at the provider',
		async () => {
			const { assetId, doc } = await createVideoDoc(ctx, { duration: 10 })
			const res = await ctx.api('GET', `/${SLUG}/${doc.id}/poster-choices`, { as: 'viewer' })
			const { choices } = (await res.json()) as { choices: string[] }
			expect(choices).toHaveLength(5)
			expect((await patch(doc.id, { poster: { choice: 4, mode: 'frame' } })).status).toBe(200)
			const fakeVideo = (
				ctx.fake as unknown as {
					videos: Map<string, { thumbnailFileName: string; thumbnailSource?: string }>
				}
			).videos.get(assetId)
			expect(fakeVideo?.thumbnailSource).toBe('thumbnail_4.jpg')
			// The provider copies it to a new file name; playback follows it.
			expect(
				(await playbackOf(doc.id)).urls!.thumbnail.endsWith(`/${fakeVideo!.thumbnailFileName}`),
			).toBe(true)
		},
	)

	it.runIf(caps.posterFrame === 'time')(
		'frame choices are not offered where frames are picked by time',
		async () => {
			const { doc } = await createVideoDoc(ctx, { duration: 10 })
			expect(
				(await ctx.api('GET', `/${SLUG}/${doc.id}/poster-choices`, { as: 'viewer' })).status,
			).toBe(501)
		},
	)
})

describe('storyboards', () => {
	it('exposes the provider storyboard, a generated one, or none', async () => {
		const { doc } = await createVideoDoc(ctx, { duration: 10, height: 720, width: 1280 })
		const { urls } = await playbackOf(doc.id)
		if (caps.storyboard === false) {
			expect(urls!.storyboard).toBeUndefined()
			return
		}
		expect(urls!.storyboard).toBeTruthy()
		if (caps.storyboard === 'native') {
			return
		}
		// Generated: served by the plugin at a signed URL, no session needed.
		const url = new URL(urls!.storyboard!)
		expect(url.pathname).toBe(`/api/${SLUG}/storyboard/${doc.id}.vtt`)
		const res = await ctx.api('GET', `${url.pathname.replace(/^\/api/, '')}${url.search}`)
		expect(res.status).toBe(200)
		expect(res.headers.get('content-type')).toMatch(/text\/vtt/)
		const cues = parseStoryboardVtt(await res.text())
		expect(cues).toHaveLength(5)
		if (ctx.providerId === 'bunny') {
			// Tiles of Bunny's seek sprites: one frame every 2 s, 300 px wide, 6 per row.
			expect(new URL(cues[0]!.url).pathname).toMatch(new RegExp(`/${doc.assetId}/seek/_0\\.jpg$`))
			expect(cues.map((c) => c.xywh)).toEqual(
				[0, 1, 2, 3, 4].map((i) => ({ h: 168, w: 300, x: i * 300, y: 0 })),
			)
			expect((await fetch(cues[0]!.url)).status).toBe(200)
		} else {
			expect(new URL(cues[0]!.url).searchParams.get('time')).toBe('1s')
		}

		const tampered = new URL(url)
		tampered.searchParams.set('sig', 'x'.repeat(43))
		expect(
			(await ctx.api('GET', `${tampered.pathname.replace(/^\/api/, '')}${tampered.search}`)).status,
		).toBe(404)
		const expired = new URL(url)
		expired.searchParams.set('expires', '1000')
		expect(
			(await ctx.api('GET', `${expired.pathname.replace(/^\/api/, '')}${expired.search}`)).status,
		).toBe(404)
	})
})
