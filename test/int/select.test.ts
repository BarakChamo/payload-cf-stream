import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createVideoDoc, setupTestPayload, SLUG } from '../helpers/payload.js'
import type { TestContext } from '../helpers/payload.js'
import { asDoc, cleanup } from './_helpers.js'

describe('select', () => {
	let ctx: TestContext
	beforeAll(async () => {
		ctx = await setupTestPayload()
	})

	afterAll(async () => {
		await cleanup(ctx)
	})

	it('still populates playback when the caller selects only a few fields (admin list view)', async () => {
		const { doc } = await createVideoDoc(ctx)
		const res = await ctx.payload.find({
			collection: SLUG,
			overrideAccess: true,
			select: { title: true },
			where: { id: { equals: doc.id } },
		})
		const found = asDoc(res.docs[0])
		expect(found.title).toBe('v')
		expect(found.playback?.urls?.thumbnail).toMatch(/./u)
		expect(found.playback?.provider).toBe(ctx.providerId)
	})

	it('leaves exclusion selects alone', async () => {
		const { doc } = await createVideoDoc(ctx)
		const found = asDoc(
			await ctx.payload.findByID({
				id: doc.id,
				collection: SLUG,
				overrideAccess: true,
				select: { providerData: false },
			}),
		)
		expect(found.providerData).toBeUndefined()
		expect(found.title).toBe('v')
	})
})
