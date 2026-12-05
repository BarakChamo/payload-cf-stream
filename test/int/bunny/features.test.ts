import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { getVideo } from '../../../src/index.js'
import type { FakeBunnyStreamOptions } from '../../../src/testing/bunny.js'
import type { FakeRequestLog } from '../../../src/testing/types.js'
import type { VideoDoc, VideoPlayback } from '../../../src/types.js'
/**
 * @description Bunny captions (base64 upload, AI transcription), library MP4 fallback and adopting
 * a large library.
 */
import { defined } from '../../helpers/defined.js'
import { createVideoDoc, setupBunnyPayload, SLUG, waitFor } from '../../helpers/payload.js'
import { cleanup, json, readDoc, fetchStatus, jsonOf, statusOf, urlsOf } from '../_helpers.js'

const VTT = 'WEBVTT\n\n00:00.000 --> 00:01.000\nBonjour\n'
let ctx: Awaited<ReturnType<typeof setupBunnyPayload>>

type Caption = NonNullable<VideoDoc['captions']>[number]

interface CaptionsResponse {
	caption?: Caption
	captions: Caption[]
}

/** @description The status of a video's first caption track, if it has one. */
const firstCaptionStatus = (list: CaptionsResponse): null | string | undefined =>
	list.captions[0]?.status

/** @description The body of fetching `url`, as text. */
const fetchText = async (url: string): Promise<string> => {
	const res = await fetch(url)
	return res.text()
}

/** @description Adds `count` videos to the fake library; every fifth belongs to `team-a`. */
const seedLibrary = (count: number): void => {
	for (let i = 0; i < count; i += 1) {
		ctx.fake.addAsset({
			creator: i % 5 === 0 ? 'team-a' : undefined,
			title: `Library video ${i}`,
		})
	}
}

/** @description Whether `requests` include a `method` request to a path ending in `suffix`. */
const requested = (requests: FakeRequestLog[], method: string, suffix: string): boolean =>
	requests.some((r) => r.method === method && r.path.endsWith(suffix))

/** @description The `page` of every video list request logged in `requests`. */
const listedPages = (requests: FakeRequestLog[]): (null | string)[] =>
	requests
		.filter((r) => r.method === 'GET' && r.path.includes('/videos?'))
		.map((r) => new URL(r.path, 'http://x').searchParams.get('page'))

beforeAll(async () => {
	// Small pages, so adopting walks several of them.
	const fakeOptions: FakeBunnyStreamOptions = { maxItemsPerPage: 10 }
	ctx = await setupBunnyPayload({ fakeOptions })
})

afterAll(async () => {
	await cleanup(ctx)
})

describe('captions', () => {
	it('uploads WebVTT base64-encoded and serves it from the CDN', async () => {
		const { assetId, doc } = await createVideoDoc(ctx)
		const form = new FormData()
		form.append('file', new Blob([VTT], { type: 'text/vtt' }), 'fr.vtt')
		const res = await ctx.api('PUT', `/${SLUG}/${doc.id}/captions/fr`, { as: 'editor', body: form })
		expect(res.status).toBe(200)
		const added = await json<CaptionsResponse>(res)
		expect(added.captions).toStrictEqual([
			{ generated: false, label: 'fr', language: 'fr', status: 'ready' },
		])
		expect(defined(ctx.fake.videos.get(assetId), 'the video').captionFiles.get('fr')).toBe(VTT)
		await expect(fetchText(`${ctx.fake.cdnBaseUrl}/${assetId}/captions/fr.vtt`)).resolves.toBe(VTT)

		const del = await ctx.api('DELETE', `/${SLUG}/${doc.id}/captions/fr`, { as: 'editor' })
		const remaining = await json<CaptionsResponse>(del)
		expect(remaining.captions).toStrictEqual([])
	})

	it('transcribes with AI into an -auto track', async () => {
		const { assetId, doc } = await createVideoDoc(ctx)
		const res = await ctx.api('POST', `/${SLUG}/${doc.id}/captions/de/generate`, { as: 'editor' })
		expect(res.status).toBe(200)
		const body = await json<CaptionsResponse>(res)
		expect(body.caption).toStrictEqual({
			generated: true,
			label: 'de (auto-generated)',
			language: 'de-auto',
			status: 'processing',
		})
		expect(body.captions).toStrictEqual([body.caption])
		expect(requested(ctx.fake.requests, 'POST', `/videos/${assetId}/transcribe`)).toBe(true)
		await waitFor(async () => {
			const list = await jsonOf<CaptionsResponse>(
				ctx.api('GET', `/${SLUG}/${doc.id}/captions`, { as: 'viewer' }),
			)
			return firstCaptionStatus(list) === 'ready'
		})
		const updated = await readDoc(ctx, doc.id)
		expect(updated.captions).toMatchObject([
			{ generated: true, language: 'de-auto', status: 'ready' },
		])
	})

	it('rejects languages Bunny cannot transcribe into', async () => {
		const { doc } = await createVideoDoc(ctx)
		await expect(
			statusOf(ctx.api('POST', `/${SLUG}/${doc.id}/captions/deu/generate`, { as: 'editor' })),
		).resolves.toBe(400)
	})
})

describe('MP4 fallback (library setting)', () => {
	it('adds an MP4 download URL for videos that have one, and has no per-video downloads API', async () => {
		ctx.fake.library.mp4Fallback = false
		const without = await createVideoDoc(ctx)
		await ctx.api('POST', `/${SLUG}/${without.doc.id}/sync`, { as: 'editor' })
		const withoutPlayback = await jsonOf<VideoPlayback>(
			ctx.api('GET', `/${SLUG}/${without.doc.id}/playback`),
		)
		expect(urlsOf(withoutPlayback).downloadMp4).toBeUndefined()

		ctx.fake.library.mp4Fallback = true
		try {
			const { assetId, doc } = await createVideoDoc(ctx)
			// Finished after the library setting changed
			ctx.fake.setStatus(assetId, 'ready')
			await ctx.api('POST', `/${SLUG}/${doc.id}/sync`, { as: 'editor' })
			const playback = await jsonOf<VideoPlayback>(ctx.api('GET', `/${SLUG}/${doc.id}/playback`))
			const downloadMp4 = urlsOf(playback).downloadMp4
			expect(downloadMp4).toBe(`${ctx.fake.cdnBaseUrl}/${assetId}/play_720p.mp4`)
			await expect(fetchStatus(String(downloadMp4))).resolves.toBe(200)
			await expect(
				statusOf(
					ctx.api('POST', `/${SLUG}/${doc.id}/downloads`, {
						as: 'editor',
						body: { type: 'default' },
					}),
				),
			).resolves.toBe(501)
		} finally {
			ctx.fake.library.mp4Fallback = false
		}
	})
})

describe('adoptExisting', () => {
	it('pages through the whole library', async () => {
		for (const id of ctx.fake.assetIds()) {
			ctx.fake.removeAsset(id)
		}
		const { docs } = await ctx.payload.find({
			collection: SLUG,
			limit: 0,
			overrideAccess: true,
			pagination: false,
		})
		for (const doc of docs) {
			await ctx.payload.delete({ id: doc.id, collection: SLUG, overrideAccess: true })
		}
		seedLibrary(25)
		const before = ctx.fake.requests.length
		await expect(getVideo(ctx.payload).adoptExisting({ creator: 'team-a' })).resolves.toStrictEqual(
			{
				created: 5,
				skipped: 0,
			},
		)
		await expect(getVideo(ctx.payload).adoptExisting()).resolves.toStrictEqual({
			created: 20,
			skipped: 5,
		})
		const pages = listedPages(ctx.fake.requests.slice(before))
		expect(pages).toStrictEqual(['1', '2', '3', '1', '2', '3'])
		const adopted = await ctx.payload.count({ collection: SLUG, overrideAccess: true })
		expect(adopted.totalDocs).toBe(25)
	})
})
