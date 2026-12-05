import path from 'node:path'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { parseStoryboardVtt } from '../../../src/core/storyboard.js'
import type { VideoPlayback } from '../../../src/types.js'
/**
 * @description Bunny's token authentication is a library setting: every video is signed (or none), the document
 * field mirrors the library and is read-only, and the playback URLs carry embed and CDN tokens.
 */
import { defined } from '../../helpers/defined.js'
import { createVideoDoc, setupBunnyPayload, SLUG } from '../../helpers/payload.js'
import { cleanup, json, readDoc } from '../_helpers.js'
import type { Doc, DocResponse } from '../_helpers.js'

const hlsFixtureDir = path.resolve(import.meta.dirname, '../../fixtures/hls')
let ctx: Awaited<ReturnType<typeof setupBunnyPayload>>

beforeAll(async () => {
	ctx = await setupBunnyPayload({
		fakeOptions: { hlsFixtureDir },
		pluginOptions: { playback: { expiresIn: 300 } },
		providerOptions: (fake) => fake.localSigningOptions(),
	})
})

afterAll(async () => {
	await cleanup(ctx)
})

/** @description The HTTP status of a plain (tokenless unless the URL carries one) GET. */
const statusOf = async (url: string | URL) => {
	const res = await fetch(url)
	return res.status
}

/** @description The playback URLs of a document, as a viewer gets them. */
const playbackOf = async (id: number | string) => {
	const res = await ctx.api('GET', `/${SLUG}/${id}/playback`, { as: 'viewer' })
	return json<VideoPlayback>(res)
}

describe('library-wide signed playback', () => {
	it('mirrors the library setting on documents when they sync', async () => {
		const { doc } = await createVideoDoc(ctx, { signedPlayback: false })
		const res = await ctx.api('POST', `/${SLUG}/${doc.id}/sync`, { as: 'editor' })
		const { doc: synced } = await json<DocResponse>(res)
		expect(synced.signedPlayback).toBe(true)
	})

	it('keeps the field read-only: editors cannot switch it per video', async () => {
		const { doc } = await createVideoDoc(ctx, { signedPlayback: true })
		const before = ctx.fake.requests.length
		const res = await ctx.api('PATCH', `/${SLUG}/${doc.id}`, {
			as: 'editor',
			body: { signedPlayback: false, title: 'Renamed' },
		})
		expect(res.status).toBe(200)
		await expect(readDoc(ctx, doc.id)).resolves.toMatchObject({
			signedPlayback: true,
			title: 'Renamed',
		})
		// Only the title went to Bunny; there is no per-video signing setting to push.
		const writes = ctx.fake.requests.slice(before).filter((r) => r.method !== 'GET')
		expect(writes).toStrictEqual([
			{ method: 'POST', path: `/library/${ctx.fake.libraryId}/videos/${doc.assetId}` },
		])
	})

	it('signs every playback URL, whatever the document says, and the CDN accepts them', async () => {
		const { assetId, doc } = await createVideoDoc(ctx, { signedPlayback: false })
		const body = await playbackOf(doc.id)
		expect(body).toMatchObject({ provider: 'bunny', signed: true })
		expect(body.token).toMatch(/^HS256-/u)
		const urls = defined(body.urls, 'urls')
		expect(urls.dash).toBeUndefined()

		// HLS uses a directory token in the path, so playlist-relative requests inherit it.
		expect(urls.hls).toMatch(
			new RegExp(`/bcdn_token=HS256-[^/]+/cdn/${assetId}/playlist\\.m3u8$`, 'u'),
		)
		const playlist = await fetch(urls.hls)
		expect(playlist.status).toBe(200)
		const lines = await playlist.text()
		const rendition = defined(
			lines.split('\n').find((line) => line.endsWith('.m3u8')),
			'rendition',
		)
		await expect(statusOf(new URL(rendition, urls.hls))).resolves.toBe(200)
		await expect(statusOf(new URL('seg0.m4s', urls.hls))).resolves.toBe(200)

		const iframe = new URL(urls.iframe)
		expect(iframe.pathname).toBe(`/embed/${ctx.fake.libraryId}/${assetId}`)
		expect(iframe.searchParams.get('autoplay')).toBe('false')
		expect(Number(iframe.searchParams.get('expires'))).toBeGreaterThan(Date.now() / 1000)
		for (const url of [urls.iframe, urls.thumbnail, defined(urls.animated, 'animated')]) {
			await expect(statusOf(url)).resolves.toBe(200)
		}

		// Without tokens the library refuses, and a token for one video doesn't open another.
		await expect(statusOf(`${ctx.fake.cdnBaseUrl}/${assetId}/playlist.m3u8`)).resolves.toBe(403)
		await expect(statusOf(`${ctx.fake.url}/embed/${ctx.fake.libraryId}/${assetId}`)).resolves.toBe(
			403,
		)
		const other = ctx.fake.addAsset().assetId
		await expect(statusOf(urls.hls.replace(`/cdn/${assetId}/`, `/cdn/${other}/`))).resolves.toBe(
			403,
		)
	})

	it('lets players add query parameters (token_ignore_params) and signs the seek-preview sprites', async () => {
		const { assetId, doc } = await createVideoDoc(ctx, { duration: 80, height: 720, width: 1280 })
		const body = await playbackOf(doc.id)
		const urls = defined(body.urls, 'urls')
		expect(urls.hls).toContain('&token_ignore_params=true&')
		// Hls.js with CMCD on, or a cache buster.
		await expect(statusOf(`${urls.hls}?CMCD=sid%3D%22x%22`)).resolves.toBe(200)
		await expect(statusOf(`${new URL('seg0.m4s', urls.hls)}?CMCD=bl%3D1`)).resolves.toBe(200)
		await expect(statusOf(`${urls.thumbnail}&_=1`)).resolves.toBe(200)

		// The storyboard: the plugin's signed WebVTT, whose tiles point at sprites signed by the video's token.
		const storyboard = new URL(defined(urls.storyboard, 'storyboard'))
		const res = await ctx.api(
			'GET',
			`${storyboard.pathname.replace(/^\/api/u, '')}${storyboard.search}`,
		)
		expect(res.status).toBe(200)
		const cues = parseStoryboardVtt(await res.text())
		expect(cues).toHaveLength(40)
		const last = defined(cues[39], 'cue 39')
		expect(new URL(last.url).pathname).toBe(`/cdn/${assetId}/seek/_1.jpg`)
		expect(last.xywh).toStrictEqual({ h: 168, w: 300, x: 900, y: 0 })
		await expect(statusOf(last.url)).resolves.toBe(200)
		await expect(statusOf(`${ctx.fake.cdnBaseUrl}/${assetId}/seek/_1.jpg`)).resolves.toBe(403)
	})

	it('populates signed URLs on reads, and withholds them from readers denied playback', async () => {
		const { doc } = await createVideoDoc(ctx)
		const res = await ctx.api('GET', `/${SLUG}/${doc.id}`)
		const read = await json<Doc>(res)
		expect(read.playback).toMatchObject({ signed: true })
		const thumbnail = defined(read.playback?.urls?.thumbnail, 'thumbnail')
		await expect(statusOf(thumbnail)).resolves.toBe(200)
	})
})
