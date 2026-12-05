import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import type { VideoPlayback } from '../../src/types.js'
import { CAPABILITIES, createVideoDoc, setupTestPayload, SLUG } from '../helpers/payload.js'
import type { TestContext } from '../helpers/payload.js'
import { untyped } from '../helpers/typed.js'
import { asDoc, cleanup, json, hasRole, fetchStatus, jsonOf, statusOf, urlsOf } from './_helpers.js'

describe('playback', () => {
	let ctx: TestContext
	let denyPlaybackFor: null | string = null

	beforeAll(async () => {
		ctx = await setupTestPayload({
			pluginOptions: {
				access: {
					playback: ({ req }) => denyPlaybackFor === null || !hasRole(req.user, denyPlaybackFor),
				},
				playback: { expiresIn: 120 },
			},
			// Sign locally, so reads (the virtual `playback` field) can include signed URLs too.
			providerOptions: (fake) => fake.localSigningOptions(),
		})
	})

	afterAll(async () => {
		await cleanup(ctx)
	})

	// Signing every video of the library (Bunny) is covered by the provider's own suite.
	it.skipIf(CAPABILITIES.signedPlayback === 'library')(
		'returns public URLs for unsigned videos (anonymous read allowed by collection access)',
		async () => {
			const { assetId, doc } = await createVideoDoc(ctx)
			const res = await ctx.api('GET', `/${SLUG}/${doc.id}/playback`)
			expect(res.status).toBe(200)
			expect(res.headers.get('cache-control')).toBe('private, no-store')
			const body = await json<VideoPlayback>(res)
			expect(body).toMatchObject({
				assetId,
				provider: ctx.providerId,
				readyToStream: true,
				signed: false,
				signedPlayback: false,
				status: 'ready',
			})
			await expect(fetchStatus(urlsOf(body).hls)).resolves.toBe(200)
			await expect(fetchStatus(urlsOf(body).thumbnail)).resolves.toBe(200)
		},
	)

	it('signs URLs for signed videos, and they work against the provider', async () => {
		const { doc } = await createVideoDoc(ctx, { signedPlayback: true })
		const res = await ctx.api('GET', `/${SLUG}/${doc.id}/playback?expiresIn=60`, { as: 'viewer' })
		const body = await json<VideoPlayback>(res)
		expect(body).toMatchObject({ signed: true, signedPlayback: true })
		const expiresAt = new Date(String(body.expiresAt)).getTime()
		expect(expiresAt).toBeGreaterThan(Date.now())
		expect(expiresAt).toBeLessThanOrEqual(Date.now() + 61_000)
		const urls = urlsOf(body)
		await expect(fetchStatus(urls.hls)).resolves.toBe(200)
		await expect(fetchStatus(urls.iframe)).resolves.toBe(200)
		await expect(fetchStatus(urls.thumbnail)).resolves.toBe(200)
	})

	it('populates a virtual `playback` field on reads, including through relationships', async () => {
		const { doc } = await createVideoDoc(ctx, { signedPlayback: true })
		const post = await ctx.payload.create({
			collection: 'posts',
			data: { title: 'p', video: untyped(doc.id) },
			overrideAccess: true,
		})

		const res = await ctx.api('GET', `/posts/${post.id}?depth=1`)
		const body = await json<{ video: { playback: VideoPlayback } }>(res)
		expect(body.video.playback).toMatchObject({ provider: ctx.providerId, signed: true })
		await expect(fetchStatus(urlsOf(body.video.playback).hls)).resolves.toBe(200)

		const local = asDoc(
			await ctx.payload.findByID({ id: doc.id, collection: SLUG, overrideAccess: true }),
		)
		expect(local.playback?.signed).toBe(true)
	})

	it('withholds signed URLs from readers denied by access.playback', async () => {
		const { doc } = await createVideoDoc(ctx, { signedPlayback: true })
		denyPlaybackFor = 'viewer'
		try {
			await expect(
				statusOf(ctx.api('GET', `/${SLUG}/${doc.id}/playback`, { as: 'viewer' })),
			).resolves.toBe(403)
			const read = await jsonOf<{ playback: VideoPlayback }>(
				ctx.api('GET', `/${SLUG}/${doc.id}`, { as: 'viewer' }),
			)
			expect(read.playback).toMatchObject({ signed: false, urls: null })
			await expect(
				statusOf(ctx.api('GET', `/${SLUG}/${doc.id}/playback`, { as: 'editor' })),
			).resolves.toBe(200)
		} finally {
			denyPlaybackFor = null
		}
	})

	it('validates requests', async () => {
		const { doc } = await createVideoDoc(ctx)
		await expect(
			statusOf(ctx.api('GET', `/${SLUG}/${doc.id}/playback?expiresIn=-5`)),
		).resolves.toBe(400)
		const empty = await ctx.payload.create({
			collection: SLUG,
			data: { title: 'none' },
			overrideAccess: true,
		})
		await expect(statusOf(ctx.api('GET', `/${SLUG}/${empty.id}/playback`))).resolves.toBe(409)
	})

	it('hides videos from users without collection read access (404, not 403)', async () => {
		const { doc } = await createVideoDoc(ctx)
		const read = ctx.payload.collections[SLUG].config.access
		const original = read.read
		read.read = ({ req }) => Boolean(req.user)
		try {
			await expect(statusOf(ctx.api('GET', `/${SLUG}/${doc.id}/playback`))).resolves.toBe(404)
		} finally {
			read.read = original
		}
	})
})
