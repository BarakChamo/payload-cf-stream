import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { CAPABILITIES, setupTestPayload, SLUG } from '../helpers/payload.js'
import type { TestContext } from '../helpers/payload.js'
import { cleanup, json } from './_helpers.js'
import type { UploadResponse } from './_helpers.js'

let ctx: TestContext
beforeAll(async () => {
	ctx = await setupTestPayload()
})

afterAll(async () => {
	await cleanup(ctx)
})

describe('smoke', () => {
	it('boots with the plugin collection and endpoints', async () => {
		expect(ctx.payload.collections[SLUG]).toBeDefined()
		const res = await ctx.api('POST', `/${SLUG}/upload`, {
			as: 'admin',
			body: { filename: 'a.mp4', size: 1000 },
		})
		const body = await json<UploadResponse>(res)
		// The body rides along so a failure shows the error, not just the status.
		expect({ body, status: res.status }).toMatchObject({ status: 201 })
		expect(body.provider).toBe(ctx.providerId)
		expect(CAPABILITIES.uploadProtocols).toContain(body.upload.protocol)
	})
})
