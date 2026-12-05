/** @description The watermarks collection: access, validation and provider profiles. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import type { TestContext } from '../helpers/payload.js'
import { cleanup, firstError } from './_helpers.js'
import {
	cloudflareFake,
	createWatermark,
	LOGO,
	profileOf,
	setupWatermarks,
	supported,
	updateWatermark,
	WM,
} from './_watermarks.js'

let ctx: TestContext

beforeAll(async () => {
	ctx = await setupWatermarks()
})

afterAll(async () => {
	await cleanup(ctx)
})

const statusOf = async (method: string, path: string, as: 'editor' | 'viewer') => {
	const res = await ctx.api(method, path, { as })
	return res.status
}

describe('watermarks collection', () => {
	it('lets users with update access manage watermarks, and nobody else', async () => {
		const created = await createWatermark(ctx, { name: 'Access check' })
		expect(created.status).toBe(201)
		expect(created.body.doc).toMatchObject({
			imageUrl: LOGO,
			margin: 5,
			name: 'Access check',
			opacity: 100,
			position: 'bottom-right',
			scale: 15,
		})
		const byViewer = await createWatermark(ctx, { name: 'Viewer' }, 'viewer')
		expect(byViewer.status).toBe(403)
		// Viewers can't upload videos, so they can't read watermarks either.
		await expect(statusOf('GET', `/${WM}/${created.body.doc.id}`, 'viewer')).resolves.toBe(403)
		await expect(statusOf('GET', `/${WM}/${created.body.doc.id}`, 'editor')).resolves.toBe(200)
	})

	it('requires an image URL or upload', async () => {
		const noImage = await createWatermark(ctx, { name: 'No image', url: undefined })
		expect(noImage.status).toBe(400)
		const badUrl = await createWatermark(ctx, { name: 'Bad URL', url: 'ftp://example.com/a.png' })
		expect(badUrl.status).toBe(400)
	})

	it.skipIf(supported !== 'profiles')(
		'keeps a provider profile per settings, replacing and deleting it with the watermark',
		async () => {
			const fake = cloudflareFake(ctx)
			const { body } = await createWatermark(ctx, {
				margin: 2,
				name: 'Profiled',
				opacity: 80,
				scale: 20,
			})
			const first = profileOf(body.doc, ctx.providerId)
			expect(fake.watermarks.get(first)).toMatchObject({
				downloadedFrom: LOGO,
				name: 'Profiled',
				opacity: 0.8,
				padding: 0.02,
				position: 'lowerRight',
				scale: 0.2,
			})

			// A new name is only a label: the profile stays.
			const renamed = await updateWatermark(ctx, body.doc.id, { name: 'Profiled 2' })
			expect(profileOf(renamed.doc, ctx.providerId)).toBe(first)

			// Profiles can't change: new settings make a new one and delete the old one.
			const moved = await updateWatermark(ctx, body.doc.id, { position: 'center' })
			const second = profileOf(moved.doc, ctx.providerId)
			expect(second).not.toBe(first)
			expect(fake.watermarks.has(first)).toBe(false)
			expect(fake.watermarks.get(second)).toMatchObject({ position: 'center' })

			const deleted = await ctx.api('DELETE', `/${WM}/${body.doc.id}`, { as: 'editor' })
			expect(deleted.status).toBe(200)
			expect(fake.watermarks.has(second)).toBe(false)
		},
	)

	it.skipIf(supported !== 'profiles')(
		"shows the provider's refusal when the watermark is saved",
		async () => {
			const fake = cloudflareFake(ctx)
			const before = fake.watermarks.size
			// Cloudflare takes PNG images only.
			const { body, status } = await createWatermark(ctx, {
				name: 'JPEG',
				url: 'https://example.com/logo.jpg',
			})
			expect(status).toBe(400)
			expect(firstError(body)).toMatch(/could not create the watermark: .*PNG/u)
			expect(fake.watermarks.size).toBe(before)
			const stored = await ctx.payload.count({
				collection: WM,
				overrideAccess: true,
				where: { name: { equals: 'JPEG' } },
			})
			expect(stored.totalDocs).toBe(0)
		},
	)
})
