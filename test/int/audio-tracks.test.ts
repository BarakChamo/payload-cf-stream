import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { CollectionConfig } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { FakeCloudflareStream } from '../../src/testing/cloudflare.js'
import { FakeMux } from '../../src/testing/mux.js'
import {
	CAPABILITIES,
	createVideoDoc,
	Posts,
	SERVER_URL,
	setupTestPayload,
	SLUG,
	Users,
	waitFor,
} from '../helpers/payload.js'
import type { TestContext } from '../helpers/payload.js'
import { untyped } from '../helpers/typed.js'
import { asDoc, cleanup, json, readDoc } from './_helpers.js'

const audio = CAPABILITIES.audioTracks === false ? undefined : CAPABILITIES.audioTracks
const languageRequired = audio?.language === true
const canRename = audio?.rename === true
const canSetDefault = audio?.setDefault === true
/** @description The language to send where the provider requires one. */
const language = languageRequired ? { language: 'es' } : {}
const french = languageRequired ? { language: 'fr' } : {}
/** @description What adding a track without a language answers. */
const statusWithoutLanguage = languageRequired ? 400 : 201
const AUDIO_URL = 'https://example.com/dubs/es.m4a'

interface TrackBody {
	audioTrack: { default: boolean; id: string; label: string; status: string }
	audioTracks: { default: boolean; id: string; label: string; status: string }[]
}

let ctx: TestContext
let staticDir: string

beforeAll(async () => {
	staticDir = await mkdtemp(join(tmpdir(), 'pvs-audio-'))
	const Media: CollectionConfig = {
		slug: 'media',
		access: { read: ({ req }) => Boolean(req.user) },
		fields: [],
		upload: { staticDir },
	}
	ctx = await setupTestPayload({
		configOverrides: { collections: [Users, Posts, Media] },
		pluginOptions: { audioTracks: { sourceCollection: 'media' } },
	})
})

afterAll(async () => {
	await cleanup(ctx)
	await rm(staticDir, { force: true, recursive: true })
})

/** @description The audio sources the provider's fake was asked to fetch. */
const audioSources = (): { label?: string; url: string }[] => {
	if (ctx.fake instanceof FakeCloudflareStream || ctx.fake instanceof FakeMux) {
		return ctx.fake.audioSources
	}
	throw new Error(`The ${ctx.providerId} fake records no audio sources`)
}

const add = async (id: number | string, body: object, as: 'editor' | 'viewer' = 'editor') =>
	ctx.api('POST', `/${SLUG}/${id}/audio-tracks`, { as, body })

const addTrack = async (id: number | string, body: object) => {
	const { audioTrack } = await json<TrackBody>(await add(id, body))
	return audioTrack
}

const addStatus = async (
	id: number | string,
	body: object,
	as: 'editor' | 'viewer' = 'editor',
): Promise<number> => {
	const res = await add(id, body, as)
	return res.status
}

const apiStatus = async (
	method: string,
	path: string,
	as: 'admin' | 'editor' | 'viewer',
	body?: object,
): Promise<number> => {
	const res = await ctx.api(method, path, { as, body })
	return res.status
}

const tracksOf = async (id: number | string) => {
	const doc = await readDoc(ctx, id)
	return doc.audioTracks
}

describe.skipIf(audio === undefined)('audio tracks', () => {
	it('adds a track from a URL, follows it to ready and mirrors it onto the document', async () => {
		const { doc } = await createVideoDoc(ctx)
		const res = await add(doc.id, { label: 'Español', url: AUDIO_URL, ...language })
		expect(res.status).toBe(201)
		const body = await json<TrackBody>(res)
		expect(body.audioTrack).toMatchObject({
			default: false,
			label: 'Español',
			status: 'processing',
		})
		expect(body.audioTracks).toHaveLength(1)
		expect(audioSources().at(-1)).toMatchObject({
			label: 'Español',
			url: AUDIO_URL,
		})

		await waitFor(async () => {
			const listed = await ctx.api('GET', `/${SLUG}/${doc.id}/audio-tracks`, { as: 'viewer' })
			const list = await json<Partial<TrackBody>>(listed)
			return list.audioTracks?.[0]?.status === 'ready'
		})
		await expect(tracksOf(doc.id)).resolves.toMatchObject([
			{
				isDefault: false,
				label: 'Español',
				status: 'ready',
				trackId: body.audioTrack.id,
				...language,
			},
		])
	})

	it.skipIf(!canRename)('renames a track', async () => {
		const { doc } = await createVideoDoc(ctx)
		const audioTrack = await addTrack(doc.id, { label: 'Dub', url: AUDIO_URL, ...language })
		const path = `/${SLUG}/${doc.id}/audio-tracks/${audioTrack.id}`
		const res = await ctx.api('PATCH', path, { as: 'editor', body: { label: 'Doblaje' } })
		expect(res.status).toBe(200)
		const { audioTracks } = await json<TrackBody>(res)
		expect(audioTracks).toMatchObject([{ id: audioTrack.id, label: 'Doblaje' }])
		await expect(tracksOf(doc.id)).resolves.toMatchObject([{ label: 'Doblaje' }])
		await add(doc.id, { label: 'Other', url: AUDIO_URL, ...language })
		await expect(apiStatus('PATCH', path, 'editor', { label: 'Other' })).resolves.toBe(409)
	})

	it.skipIf(!canSetDefault)('makes one track the default at a time', async () => {
		const { doc } = await createVideoDoc(ctx)
		const first = await addTrack(doc.id, { label: 'One', url: AUDIO_URL })
		const second = await addTrack(doc.id, { label: 'Two', url: AUDIO_URL })
		const setDefault = async (id: string, value: boolean) =>
			ctx.api('PATCH', `/${SLUG}/${doc.id}/audio-tracks/${id}`, {
				as: 'editor',
				body: { default: value },
			})
		await setDefault(first.id, true)
		const body = await json<TrackBody>(await setDefault(second.id, true))
		expect(body.audioTracks.map((t) => [t.label, t.default])).toStrictEqual([
			['One', false],
			['Two', true],
		])
		const tracks = await tracksOf(doc.id)
		expect(tracks?.map((t) => t.isDefault)).toStrictEqual([false, true])
		// A default can only move to another track (Cloudflare ignores `default: false`), and can't be deleted.
		const unset = await setDefault(second.id, false)
		expect(unset.status).toBe(400)
		const tracksPath = `/${SLUG}/${doc.id}/audio-tracks`
		await expect(apiStatus('DELETE', `${tracksPath}/${second.id}`, 'editor')).resolves.toBe(502)
		await expect(apiStatus('DELETE', `${tracksPath}/${first.id}`, 'editor')).resolves.toBe(200)
	})

	it.skipIf(canSetDefault)('refuses to set a default where the provider has none', async () => {
		const { doc } = await createVideoDoc(ctx)
		const audioTrack = await addTrack(doc.id, { label: 'Dub', url: AUDIO_URL, ...language })
		await expect(
			apiStatus('PATCH', `/${SLUG}/${doc.id}/audio-tracks/${audioTrack.id}`, 'editor', {
				default: true,
			}),
		).resolves.toBe(501)
	})

	it('deletes a track', async () => {
		const { doc } = await createVideoDoc(ctx)
		const audioTrack = await addTrack(doc.id, { label: 'Dub', url: AUDIO_URL, ...language })
		const res = await ctx.api('DELETE', `/${SLUG}/${doc.id}/audio-tracks/${audioTrack.id}`, {
			as: 'editor',
		})
		expect(res.status).toBe(200)
		const { audioTracks } = await json<TrackBody>(res)
		expect(audioTracks).toStrictEqual([])
		await expect(tracksOf(doc.id)).resolves.toStrictEqual([])
	})

	it('adds a track from an uploaded file, passing its absolute URL to the provider', async () => {
		const { doc } = await createVideoDoc(ctx)
		const file = asDoc(
			await ctx.payload.create({
				collection: untyped('media'),
				data: untyped({}),
				file: { data: Buffer.from('ID3fake'), mimetype: 'audio/mpeg', name: 'dub-fr.mp3', size: 7 },
				overrideAccess: true,
			}),
		)
		const res = await add(doc.id, { label: 'Français', source: file.id, ...french })
		expect(res.status).toBe(201)
		expect(audioSources().at(-1)?.url).toBe(`${SERVER_URL}/api/media/file/dub-fr.mp3`)
		await expect(
			addStatus(doc.id, { label: 'Missing', source: 'nope', ...language }),
		).resolves.toBe(404)
	})

	it('validates input and access', async () => {
		const { doc } = await createVideoDoc(ctx)
		await expect(addStatus(doc.id, { url: AUDIO_URL, ...language })).resolves.toBe(400)
		await expect(
			addStatus(doc.id, { label: 'x', url: 'ftp://example.com/a.mp3', ...language }),
		).resolves.toBe(400)
		await expect(addStatus(doc.id, { label: 'x', ...language })).resolves.toBe(400)
		await expect(
			addStatus(doc.id, { label: 'x', language: 'not a tag!', url: AUDIO_URL }),
		).resolves.toBe(400)
		// Refused where the provider requires a language.
		await expect(addStatus(doc.id, { label: 'x', url: AUDIO_URL })).resolves.toBe(
			statusWithoutLanguage,
		)
		await expect(
			addStatus(doc.id, { label: 'x', url: AUDIO_URL, ...language }, 'viewer'),
		).resolves.toBe(403)
		await expect(
			apiStatus('DELETE', `/${SLUG}/${doc.id}/audio-tracks/abc`, 'viewer'),
		).resolves.toBe(403)
		await expect(
			apiStatus('PATCH', `/${SLUG}/${doc.id}/audio-tracks/a%20b`, 'editor', { label: 'y' }),
		).resolves.toBe(400)
		// Track names are unique per video.
		await expect(addStatus(doc.id, { label: 'Same', url: AUDIO_URL, ...language })).resolves.toBe(
			201,
		)
		await expect(addStatus(doc.id, { label: 'Same', url: AUDIO_URL, ...language })).resolves.toBe(
			409,
		)
		const empty = await ctx.payload.create({
			collection: SLUG,
			data: { title: 'x' },
			overrideAccess: true,
		})
		await expect(apiStatus('GET', `/${SLUG}/${empty.id}/audio-tracks`, 'admin')).resolves.toBe(409)
	})
})

describe.skipIf(audio !== undefined)('audio tracks on a provider without them', () => {
	it('answers 501', async () => {
		const { doc } = await createVideoDoc(ctx)
		await expect(apiStatus('GET', `/${SLUG}/${doc.id}/audio-tracks`, 'admin')).resolves.toBe(501)
		await expect(addStatus(doc.id, { label: 'x', url: AUDIO_URL })).resolves.toBe(501)
	})
})
