import { getPayload } from 'payload'
import { afterAll, beforeAll, expect, it, test } from 'vitest'

import { getVideo } from '../../src/index.js'
import { setupTestPayload, SLUG, waitFor } from '../helpers/payload.js'
import type { TestContext } from '../helpers/payload.js'

// The documented webhook-free setup: just `syncPendingTask.cron` (the plugin adds the schedule and the
// Jobs.autoRun entry). Every second here to keep the test fast.
const EVERY_SECOND = '* * * * * *'
let ctx: TestContext

beforeAll(async () => {
	ctx = await setupTestPayload({ pluginOptions: { syncPendingTask: { cron: EVERY_SECOND } } })
	// Next.js starts crons on the first request; standalone code opts in like this.
	await getPayload({ config: ctx.config, cron: true })
})

afterAll(async () => {
	await ctx?.cleanup()
})

test('settles processing videos on schedule without webhooks or manual syncs', async () => {
	const upload = await getVideo(ctx.payload).createUpload({ filename: 'a.mp4', size: 10 })
	ctx.fake.setStatus(ctx.fake.simulateUpload(upload.upload.ref).assetId, 'ready')
	const doc = await waitFor(
		async () => {
			const d = (await ctx.payload.findByID({
				id: upload.id,
				collection: SLUG,
				overrideAccess: true,
			})) as any
			return d.readyToStream ? d : null
		},
		{ interval: 250, timeout: 20_000 },
	)
	expect(doc).toMatchObject({ status: 'ready' })
}, 30_000)
