import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { CollectionConfig } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import {
	CAPABILITIES,
	createVideoDoc,
	getDoc,
	Posts,
	SERVER_URL,
	setupTestPayload,
	SLUG,
	type TestContext,
	Users,
	waitFor,
} from '../helpers/payload.js'

const audio = CAPABILITIES.audioTracks
const AUDIO_URL = 'https://example.com/dubs/es.m4a'
const staticDir = mkdtempSync(join(tmpdir(), 'pvs-audio-'))

const Media: CollectionConfig = {
	slug: 'media',
	access: { read: ({ req }) => Boolean(req.user) },
	fields: [],
	upload: { staticDir },
}

type Sources = { audioSources: { label: string; trackId: string; url: string }[] }

let ctx: TestContext
beforeAll(async () => {
	ctx = await setupTestPayload({
		configOverrides: { collections: [Users, Posts, Media] },
		pluginOptions: { audioTracks: { sourceCollection: 'media' } },
	})
})
afterAll(async () => {
	await ctx?.cleanup()
	rmSync(staticDir, { force: true, recursive: true })
})

const add = (id: number | string, body: object, as: 'editor' | 'viewer' = 'editor') =>
	ctx.api('POST', `/${SLUG}/${id}/audio-tracks`, { as, body })

describe.skipIf(!audio)('audio tracks', () => {
	const language = audio && audio.language ? { language: 'es' } : {}

	it('adds a track from a URL, follows it to ready and mirrors it onto the document', async () => {
		const { doc } = await createVideoDoc(ctx)
		const res = await add(doc.id, { label: 'Español', url: AUDIO_URL, ...language })
		expect(res.status).toBe(201)
		const body = (await res.json()) as any
		expect(body.audioTrack).toMatchObject({
			default: false,
			label: 'Español',
			status: 'processing',
		})
		expect(body.audioTracks).toHaveLength(1)
		expect((ctx.fake as unknown as Sources).audioSources.at(-1)).toMatchObject({
			label: 'Español',
			url: AUDIO_URL,
		})

		await waitFor(async () => {
			const list = (await (
				await ctx.api('GET', `/${SLUG}/${doc.id}/audio-tracks`, { as: 'viewer' })
			).json()) as any
			return list.audioTracks?.[0]?.status === 'ready'
		})
		expect((await getDoc(ctx, doc.id)).audioTracks).toMatchObject([
			{
				isDefault: false,
				label: 'Español',
				status: 'ready',
				trackId: body.audioTrack.id,
				...(audio && audio.language ? { language: 'es' } : {}),
			},
		])
	})

	it.skipIf(!audio || !audio.rename)('renames a track', async () => {
		const { doc } = await createVideoDoc(ctx)
		const { audioTrack } = (await (
			await add(doc.id, { label: 'Dub', url: AUDIO_URL, ...language })
		).json()) as any
		const res = await ctx.api('PATCH', `/${SLUG}/${doc.id}/audio-tracks/${audioTrack.id}`, {
			as: 'editor',
			body: { label: 'Doblaje' },
		})
		expect(res.status).toBe(200)
		expect(((await res.json()) as any).audioTracks).toMatchObject([
			{ id: audioTrack.id, label: 'Doblaje' },
		])
		expect((await getDoc(ctx, doc.id)).audioTracks).toMatchObject([{ label: 'Doblaje' }])
		await add(doc.id, { label: 'Other', url: AUDIO_URL, ...language })
		const clash = await ctx.api('PATCH', `/${SLUG}/${doc.id}/audio-tracks/${audioTrack.id}`, {
			as: 'editor',
			body: { label: 'Other' },
		})
		expect(clash.status).toBe(409)
	})

	it.skipIf(!audio || !audio.setDefault)('makes one track the default at a time', async () => {
		const { doc } = await createVideoDoc(ctx)
		const first = ((await (await add(doc.id, { label: 'One', url: AUDIO_URL })).json()) as any)
			.audioTrack
		const second = ((await (await add(doc.id, { label: 'Two', url: AUDIO_URL })).json()) as any)
			.audioTrack
		const setDefault = (id: string, value: boolean) =>
			ctx.api('PATCH', `/${SLUG}/${doc.id}/audio-tracks/${id}`, {
				as: 'editor',
				body: { default: value },
			})
		await setDefault(first.id, true)
		const body = (await (await setDefault(second.id, true)).json()) as any
		expect(body.audioTracks.map((t: any) => [t.label, t.default])).toEqual([
			['One', false],
			['Two', true],
		])
		expect((await getDoc(ctx, doc.id)).audioTracks?.map((t) => t.isDefault)).toEqual([false, true])
		// A default can only move to another track (Cloudflare ignores `default: false`), and can't be deleted.
		expect((await setDefault(second.id, false)).status).toBe(400)
		expect(
			(await ctx.api('DELETE', `/${SLUG}/${doc.id}/audio-tracks/${second.id}`, { as: 'editor' }))
				.status,
		).toBe(502)
		expect(
			(await ctx.api('DELETE', `/${SLUG}/${doc.id}/audio-tracks/${first.id}`, { as: 'editor' }))
				.status,
		).toBe(200)
	})

	it.skipIf(!audio || audio.setDefault)(
		'refuses to set a default where the provider has none',
		async () => {
			const { doc } = await createVideoDoc(ctx)
			const { audioTrack } = (await (
				await add(doc.id, { label: 'Dub', url: AUDIO_URL, ...language })
			).json()) as any
			const res = await ctx.api('PATCH', `/${SLUG}/${doc.id}/audio-tracks/${audioTrack.id}`, {
				as: 'editor',
				body: { default: true },
			})
			expect(res.status).toBe(501)
		},
	)

	it('deletes a track', async () => {
		const { doc } = await createVideoDoc(ctx)
		const { audioTrack } = (await (
			await add(doc.id, { label: 'Dub', url: AUDIO_URL, ...language })
		).json()) as any
		const res = await ctx.api('DELETE', `/${SLUG}/${doc.id}/audio-tracks/${audioTrack.id}`, {
			as: 'editor',
		})
		expect(res.status).toBe(200)
		expect(((await res.json()) as any).audioTracks).toEqual([])
		expect((await getDoc(ctx, doc.id)).audioTracks).toEqual([])
	})

	it('adds a track from an uploaded file, passing its absolute URL to the provider', async () => {
		const { doc } = await createVideoDoc(ctx)
		const file = (await ctx.payload.create({
			collection: 'media' as never,
			data: {} as never,
			file: { data: Buffer.from('ID3fake'), mimetype: 'audio/mpeg', name: 'dub-fr.mp3', size: 7 },
			overrideAccess: true,
		} as never)) as { id: number | string }
		const res = await add(doc.id, {
			label: 'Français',
			source: file.id,
			...(audio && audio.language ? { language: 'fr' } : {}),
		})
		expect(res.status).toBe(201)
		expect((ctx.fake as unknown as Sources).audioSources.at(-1)?.url).toBe(
			`${SERVER_URL}/api/media/file/dub-fr.mp3`,
		)
		expect((await add(doc.id, { label: 'Missing', source: 'nope', ...language })).status).toBe(404)
	})

	it('validates input and access', async () => {
		const { doc } = await createVideoDoc(ctx)
		expect((await add(doc.id, { url: AUDIO_URL, ...language })).status).toBe(400)
		expect(
			(await add(doc.id, { label: 'x', url: 'ftp://example.com/a.mp3', ...language })).status,
		).toBe(400)
		expect((await add(doc.id, { label: 'x', ...language })).status).toBe(400)
		expect((await add(doc.id, { label: 'x', language: 'not a tag!', url: AUDIO_URL })).status).toBe(
			400,
		)
		if (audio && audio.language) {
			expect((await add(doc.id, { label: 'x', url: AUDIO_URL })).status).toBe(400)
		}
		expect((await add(doc.id, { label: 'x', url: AUDIO_URL, ...language }, 'viewer')).status).toBe(
			403,
		)
		expect(
			(await ctx.api('DELETE', `/${SLUG}/${doc.id}/audio-tracks/abc`, { as: 'viewer' })).status,
		).toBe(403)
		expect(
			(
				await ctx.api('PATCH', `/${SLUG}/${doc.id}/audio-tracks/a%20b`, {
					as: 'editor',
					body: { label: 'y' },
				})
			).status,
		).toBe(400)
		// Track names are unique per video.
		expect((await add(doc.id, { label: 'Same', url: AUDIO_URL, ...language })).status).toBe(201)
		expect((await add(doc.id, { label: 'Same', url: AUDIO_URL, ...language })).status).toBe(409)
		const empty = await ctx.payload.create({
			collection: SLUG,
			data: { title: 'x' } as never,
			overrideAccess: true,
		})
		expect(
			(await ctx.api('GET', `/${SLUG}/${empty.id}/audio-tracks`, { as: 'admin' })).status,
		).toBe(409)
	})
})

describe.skipIf(Boolean(audio))('audio tracks on a provider without them', () => {
	it('answers 501', async () => {
		const { doc } = await createVideoDoc(ctx)
		expect((await ctx.api('GET', `/${SLUG}/${doc.id}/audio-tracks`, { as: 'admin' })).status).toBe(
			501,
		)
		expect((await add(doc.id, { label: 'x', url: AUDIO_URL })).status).toBe(501)
	})
})
