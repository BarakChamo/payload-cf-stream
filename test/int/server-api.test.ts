import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { getVideo } from '../../src/index.js'
import { createLocalRequest } from '../../src/utils/localReq.js'
import { CAPABILITIES, getDoc, setupTestPayload, waitFor } from '../helpers/payload.js'
import type { TestContext } from '../helpers/payload.js'

let ctx: TestContext

beforeAll(async () => {
	ctx = await setupTestPayload()
})

afterAll(async () => {
	await ctx?.cleanup()
})

const localReq = async () => createLocalRequest(ctx.payload)

describe('server API (getVideo)', () => {
	it.skipIf(!CAPABILITIES.serverUpload)(
		'uploads a file from the server and creates a document',
		async () => {
			const api = getVideo(ctx.payload)
			const doc = await api.uploadFile({
				data: { title: 'Server upload' },
				file: new Uint8Array([0, 1, 2, 3]),
				filename: 'server.mp4',
				req: await localReq(),
				signedPlayback: true,
			})
			// Providers that sign per library (Bunny) report the library's setting instead.
			expect(doc).toMatchObject({
				provider: ctx.providerId,
				signedPlayback: CAPABILITIES.signedPlayback === 'video',
				title: 'Server upload',
			})
			expect((await ctx.provider.getAsset({ assetId: doc.assetId }))!.title).toBe('Server upload')
			const synced = await waitFor(async () => {
				const d = await api.sync(doc.id, await localReq())
				return d.readyToStream ? d : null
			})
			expect(synced!.status).toBe('ready')
		},
	)

	it.skipIf(!CAPABILITIES.importFromUrl)('imports from URL and builds playback', async () => {
		const api = getVideo(ctx.payload)
		const doc = await api.importFromUrl({ url: 'https://example.com/a.mp4' }) // Req is optional
		expect(doc.title).toBe('a')
		const playback = await api.getPlayback(doc)
		expect(playback).toMatchObject({ assetId: doc.assetId, provider: ctx.providerId })
		expect(playback.urls?.hls).toBeTruthy()
	})

	it('creates upload URLs for custom (non-admin) frontends', async () => {
		const api = getVideo(ctx.payload)
		const result = await api.createUpload({ filename: 'x.webm', req: await localReq(), size: 42 })
		expect(result.provider).toBe(ctx.providerId)
		expect(CAPABILITIES.uploadProtocols).toContain(result.upload.protocol)
		const doc = await getDoc(ctx, result.id)
		expect(doc.assetId ?? null).toBe(result.assetId ?? null)
	})

	it('exposes the configured providers', () => {
		const api = getVideo(ctx.payload)
		expect(api.provider().id).toBe(ctx.providerId)
		expect(api.providers.all.map((p) => p.id)).toEqual([ctx.providerId])
		expect(() => api.provider('nope')).toThrow(/not configured/)
	})
})
