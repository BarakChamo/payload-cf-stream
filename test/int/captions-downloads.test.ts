import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import type { CaptionTrack, Downloads } from '../../src/core/provider.js'
import type { VideoPlayback } from '../../src/types.js'
import { defined } from '../helpers/defined.js'
import {
	CAPABILITIES,
	createVideoDoc,
	setupTestPayload,
	SLUG,
	waitFor,
} from '../helpers/payload.js'
import type { TestContext } from '../helpers/payload.js'
import { cleanup, json, readDoc } from './_helpers.js'

const VTT = 'WEBVTT\n\n00:00.000 --> 00:01.000\nHello\n'
let ctx: TestContext

beforeAll(async () => {
	ctx = await setupTestPayload()
})

afterAll(async () => {
	await cleanup(ctx)
})

const captions = CAPABILITIES.captions
const downloads = CAPABILITIES.downloads
const hasCaptions = captions !== false
const canUploadCaptions = captions !== false && captions.upload
const canGenerateCaptions = captions !== false && captions.generate
const managedDownloads = downloads !== false && downloads.managed === 'video'
const types = downloads === false ? [] : downloads.types

interface CaptionsBody {
	caption: CaptionTrack
	captions: CaptionTrack[]
}

/** @description Whether the video's first caption track is ready (and in `language`, if given). */
const captionReady = async (id: number | string, language?: string) => {
	const res = await ctx.api('GET', `/${SLUG}/${id}/captions`, { as: 'viewer' })
	const list = await json<{ captions?: CaptionTrack[] }>(res)
	const first = list.captions?.[0]
	return first?.status === 'ready' && (language === undefined || first.language === language)
}

const listDownloads = async (id: number | string) => {
	const res = await ctx.api('GET', `/${SLUG}/${id}/downloads`, { as: 'viewer' })
	return json<{ downloads: Downloads }>(res)
}

describe.skipIf(!canUploadCaptions)('caption uploads', () => {
	it('uploads a VTT file (multipart) and mirrors captions onto the doc', async () => {
		const { doc } = await createVideoDoc(ctx)
		const form = new FormData()
		form.append('file', new Blob([VTT], { type: 'text/vtt' }), 'en.vtt')
		const res = await ctx.api('PUT', `/${SLUG}/${doc.id}/captions/en`, { as: 'editor', body: form })
		expect(res.status).toBe(200)
		const body = await json<CaptionsBody>(res)
		expect(body.caption).toMatchObject({ language: 'en' })
		expect(body.captions).toMatchObject([{ language: 'en' }])
		// Ready at once (Cloudflare), or once the provider has fetched the file (Mux).
		expect(['processing', 'ready']).toContain(body.captions[0]?.status)
		await waitFor(async () => captionReady(doc.id))
		const synced = await readDoc(ctx, doc.id)
		expect(synced.captions).toMatchObject([{ language: 'en', status: 'ready' }])
	})

	it('accepts a raw text/vtt body', async () => {
		const { doc } = await createVideoDoc(ctx)
		const res = await ctx.api('PUT', `/${SLUG}/${doc.id}/captions/pt-BR`, {
			as: 'editor',
			body: VTT,
			headers: { 'content-type': 'text/vtt' },
		})
		expect(res.status).toBe(200)
	})

	it('validates language tags and file contents', async () => {
		const { doc } = await createVideoDoc(ctx)
		const bad = async (path: string, body: string) =>
			ctx.api('PUT', `/${SLUG}/${doc.id}/captions/${path}`, {
				as: 'editor',
				body,
				headers: { 'content-type': 'text/vtt' },
			})
		const badLanguage = await bad('not_a_lang!', VTT)
		expect(badLanguage.status).toBe(400)
		const notVtt = await bad('en', 'just text')
		expect(notVtt.status).toBe(400)
		const empty = await bad('en', '')
		expect(empty.status).toBe(400)
	})

	it('rejects caption files over 10MB', async () => {
		const { doc } = await createVideoDoc(ctx)
		const big = `WEBVTT\n\n${'x'.repeat(10 * 1024 * 1024)}`
		const res = await ctx.api('PUT', `/${SLUG}/${doc.id}/captions/en`, {
			as: 'editor',
			body: big,
			headers: { 'content-type': 'text/vtt' },
		})
		expect(res.status).toBe(413)
	})

	it('requires update access to change captions', async () => {
		const { doc } = await createVideoDoc(ctx)
		const res = await ctx.api('PUT', `/${SLUG}/${doc.id}/captions/en`, {
			as: 'viewer',
			body: VTT,
			headers: { 'content-type': 'text/vtt' },
		})
		expect(res.status).toBe(403)
	})
})

describe.skipIf(!canGenerateCaptions)('generated captions', () => {
	it('generates captions, lists and deletes them', async () => {
		const { doc } = await createVideoDoc(ctx)
		const gen = await ctx.api('POST', `/${SLUG}/${doc.id}/captions/fr/generate`, { as: 'editor' })
		expect(gen.status).toBe(200)
		const { caption } = await json<Pick<CaptionsBody, 'caption'>>(gen)
		// The provider names the track: `fr`, or e.g. `fr-auto` on Bunny.
		expect(caption).toMatchObject({ generated: true })
		expect(caption.language).toMatch(/^fr\b/u)
		await waitFor(async () => captionReady(doc.id, caption.language))
		const del = await ctx.api('DELETE', `/${SLUG}/${doc.id}/captions/${caption.language}`, {
			as: 'editor',
		})
		const deleted = await json<Pick<CaptionsBody, 'captions'>>(del)
		expect(deleted.captions).toStrictEqual([])
		const synced = await readDoc(ctx, doc.id)
		expect(synced.captions).toStrictEqual([])
		const anonymous = await ctx.api('POST', `/${SLUG}/${doc.id}/captions/en/generate`)
		expect(anonymous.status).toBe(403)
	})
})

describe.skipIf(!hasCaptions)('captions without a video', () => {
	it('returns 409 for documents without a video', async () => {
		const empty = await ctx.payload.create({
			collection: SLUG,
			data: { title: 'x' },
			overrideAccess: true,
		})
		const res = await ctx.api('GET', `/${SLUG}/${empty.id}/captions`, { as: 'admin' })
		expect(res.status).toBe(409)
	})
})

describe.skipIf(!managedDownloads)('downloads', () => {
	it.skipIf(!types.includes('default'))(
		'creates an MP4 download, tracks it to ready and exposes it in playback',
		async () => {
			const { doc } = await createVideoDoc(ctx)
			const res = await ctx.api('POST', `/${SLUG}/${doc.id}/downloads`, {
				as: 'editor',
				body: { type: 'default' },
			})
			expect(res.status).toBe(201)
			const created = await json<{ downloads: Downloads }>(res)
			expect(created.downloads.default?.status).toBe('processing')
			const processing = await readDoc(ctx, doc.id)
			expect(processing.downloads).toMatchObject({ mp4: 'processing' })

			await waitFor(async () => {
				const body = await listDownloads(doc.id)
				return body.downloads.default?.status === 'ready'
			})
			const ready = await readDoc(ctx, doc.id)
			expect(ready.downloads).toMatchObject({ mp4: 'ready', mp4Percent: 100 })

			const playbackRes = await ctx.api('GET', `/${SLUG}/${doc.id}/playback`)
			const playback = await json<VideoPlayback>(playbackRes)
			const mp4 = await fetch(defined(playback.urls?.downloadMp4, 'downloadMp4'))
			expect(mp4.status).toBe(200)
		},
	)

	it.skipIf(!types.includes('audio'))('creates and deletes audio downloads', async () => {
		const { doc } = await createVideoDoc(ctx)
		const created = await ctx.api('POST', `/${SLUG}/${doc.id}/downloads`, {
			as: 'editor',
			body: { type: 'audio' },
		})
		expect(created.status).toBe(201)
		const processing = await readDoc(ctx, doc.id)
		expect(processing.downloads).toMatchObject({ audio: 'processing' })
		const del = await ctx.api('DELETE', `/${SLUG}/${doc.id}/downloads/audio`, { as: 'editor' })
		expect(del.status).toBe(200)
		const deleted = await json<{ downloads: Downloads }>(del)
		expect(deleted.downloads.audio).toBeUndefined()
		const after = await readDoc(ctx, doc.id)
		expect(after.downloads).toMatchObject({ audio: null })
	})

	it('validates type and access', async () => {
		const { doc } = await createVideoDoc(ctx)
		const badCreate = await ctx.api('POST', `/${SLUG}/${doc.id}/downloads`, {
			as: 'editor',
			body: { type: 'gif' },
		})
		expect(badCreate.status).toBe(400)
		const badDelete = await ctx.api('DELETE', `/${SLUG}/${doc.id}/downloads/gif`, { as: 'editor' })
		expect(badDelete.status).toBe(400)
		const asViewer = await ctx.api('POST', `/${SLUG}/${doc.id}/downloads`, {
			as: 'viewer',
			body: {},
		})
		expect(asViewer.status).toBe(403)
	})
})
