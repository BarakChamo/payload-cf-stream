import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import type { VideoPlayback } from '../../../src/types.js'
import { createVideoDoc, setupCloudflarePayload, SLUG } from '../../helpers/payload.js'
import { cleanup, json } from '../_helpers.js'
import type { Doc } from '../_helpers.js'

describe('Cloudflare playback without a signing key (/token API fallback)', () => {
	let ctx: Awaited<ReturnType<typeof setupCloudflarePayload>>
	beforeAll(async () => {
		ctx = await setupCloudflarePayload({
			pluginOptions: {
				collection: {
					override: (c) => ({
						...c,
						access: {
							create: () => true,
							delete: () => true,
							read: ({ req }) => Boolean(req.user),
							update: () => true,
						},
					}),
				},
			},
		})
	})

	afterAll(async () => {
		await cleanup(ctx)
	})

	it('mints tokens via the API on the playback endpoint, but never on plain reads', async () => {
		const { doc } = await createVideoDoc(ctx, { signedPlayback: true })
		const before = ctx.fake.requests.filter((r) => r.path.endsWith('/token')).length
		const read = await json<Doc>(await ctx.api('GET', `/${SLUG}/${doc.id}`, { as: 'viewer' }))
		expect(read.playback).toMatchObject({ signed: false, urls: null })
		expect(ctx.fake.requests.filter((r) => r.path.endsWith('/token'))).toHaveLength(before)

		const body = await json<VideoPlayback>(
			await ctx.api('GET', `/${SLUG}/${doc.id}/playback`, { as: 'viewer' }),
		)
		expect(body.signed).toBe(true)
		expect(ctx.fake.requests.filter((r) => r.path.endsWith('/token'))).toHaveLength(before + 1)
		expect(body.urls).not.toBeNull()
		const hls = await fetch(String(body.urls?.hls))
		expect(hls.status).toBe(200)
	})

	it('hides videos from users without collection read access (404, not 403)', async () => {
		const { doc } = await createVideoDoc(ctx)
		const res = await ctx.api('GET', `/${SLUG}/${doc.id}/playback`)
		expect(res.status).toBe(404)
	})
})
