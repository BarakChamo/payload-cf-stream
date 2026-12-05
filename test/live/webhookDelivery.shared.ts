import { setTimeout as sleep } from 'node:timers/promises'

import { afterAll, assert, beforeAll, expect, test } from 'vitest'

import type { DirectUpload } from '../../src/core/provider.js'
import { defined } from '../helpers/defined.js'
import { SLUG } from '../helpers/payload.js'
import type { TestContext } from '../helpers/payload.js'
import { servePayload, waitForStatus } from '../helpers/serve.js'
import type { Delivery, ServedPayload } from '../helpers/serve.js'
/**
 * @description Shared by test/live/webhook-delivery-{mux,bunny}.test.ts (one file per provider, because each
 * file's Payload instance is cached per worker).
 *
 * Real webhook delivery for providers whose webhook URL is registered by hand (Mux, Bunny Stream):
 * provider → public URL → Payload served on a local port → plugin webhook endpoint. The documents
 * reach `ready` through webhooks alone; nothing here calls sync or polls the provider.
 *
 * Opt-in. Expose a local port publicly (e.g. `cloudflared tunnel --url http://127.0.0.1:<port>`),
 * register `<public URL>/api/videos/webhook/mux` (Mux dashboard → Settings → Webhooks) and/or
 * `<public URL>/api/videos/webhook/bunny` (Bunny library → Webhooks), then:
 *
 * VIDEO_LIVE_WEBHOOK_PUBLIC_URL=https://… VIDEO_LIVE_WEBHOOK_PORT=<port>\
 * npm run test:live -- test/live/webhook-delivery-mux.test.ts test/live/webhook-delivery-bunny.test.ts
 *
 * Mux also needs MUX_WEBHOOK_SECRET (the webhook's signing secret); Bunny signs with the library's
 * Read-Only API key (BUNNY_STREAM_WEBHOOK_SECRET). Each provider is skipped without its
 * credentials.
 */
import { typed } from '../helpers/typed.js'
import { isSet, json, readFixture } from './live.shared.js'
import type { Fixture } from './live.shared.js'

const PUBLIC_URL = process.env.VIDEO_LIVE_WEBHOOK_PUBLIC_URL?.replace(/\/+$/u, '')
const PORT = Number(process.env.VIDEO_LIVE_WEBHOOK_PORT)
const served = isSet(PUBLIC_URL) && Number.isInteger(PORT) && PORT > 0

interface UploadResult {
	assetId?: string
	id: number | string
	upload: DirectUpload
}

/** @description Waits for the document to turn ready. Only webhooks can do that here. */
const waitForWebhookReady = async (ctx: TestContext, id: number | string, timeoutMs = 480_000) => {
	const deadline = Date.now() + timeoutMs
	let doc: Record<string, unknown> | undefined
	while (Date.now() < deadline) {
		doc = typed<Record<string, unknown>>(
			await ctx.payload.findByID({ id, collection: SLUG, overrideAccess: true }),
		)
		if (doc.readyToStream === true || doc.status === 'error') {
			break
		}
		await sleep(3000)
	}
	return doc
}

export interface DeliverySuite {
	/** @description Display name ("Mux", "Bunny Stream"). */
	name: string
	providerId: 'bunny' | 'mux'
	/** @description Whether the provider's credentials are set. */
	enabled: boolean
	setup: () => Promise<TestContext>
	/** @description Sends the fixture to the direct upload the plugin created. */
	send: (upload: DirectUpload, file: Fixture) => Promise<void>
	/** @description Deletes what the test created at the provider. */
	cleanup: (doc: Record<string, unknown>) => Promise<void>
}

/**
 * @description One provider's delivery test on the shared port, one provider at a time, for the
 * provider's file to call inside `describe.skipIf(!enabled)(title, …)`.
 */
export const deliverySuite = ({
	cleanup,
	enabled,
	name,
	providerId,
	send,
	setup,
}: DeliverySuite) => {
	const suite = () => {
		let ctx: TestContext | undefined
		let server: ServedPayload | undefined
		let doc: Record<string, unknown> | undefined
		let file: Fixture

		beforeAll(async () => {
			file = await readFixture(providerId === 'mux' ? 'sample-4s-large.mp4' : 'sample-2s.mp4')
			ctx = await setup()
			server = await servePayload(ctx.payload.config, PORT)
			// An unsigned POST through the public URL reaching the plugin proves the route works end to end.
			await waitForStatus(`${String(PUBLIC_URL)}/api/${SLUG}/webhook/${providerId}`, [400, 401])
			server.deliveries.length = 0
		}, 120_000)

		afterAll(async () => {
			if (doc) {
				await cleanup(doc).catch(() => {})
			}
			await server?.close()
			await ctx?.cleanup()
		})

		test(`a signed ${name} webhook marks the document ready without any sync call`, async () => {
			const current = defined(ctx, 'Payload test context')
			const res = await current.api('POST', `/${SLUG}/upload`, {
				as: 'editor',
				body: {
					filename: 'webhook.mp4',
					size: file.length,
					title: `payload-video-streaming live: ${name} webhook`,
				},
			})
			expect(res.status).toBe(201)
			const result = await json<UploadResult>(res)
			doc = { id: result.id, ...result.upload.ref }
			await send(result.upload, file)

			const ready = await waitForWebhookReady(current, result.id)
			doc = ready
			expect(ready).toMatchObject({ provider: providerId, readyToStream: true, status: 'ready' })
			expect(ready?.duration).toBeGreaterThan(1)

			const ours = defined(server, 'served Payload').deliveries.filter((d: Delivery) =>
				d.path.endsWith(`/webhook/${providerId}`),
			)
			expect(ours.length).toBeGreaterThan(0)
			const assetId = String(ready?.assetId)
			expect(ours.some((d) => d.body.includes(assetId))).toBe(true)
			assert.isTrue(
				ours.every((d) => d.status === 200),
				JSON.stringify(ours.map((d) => d.status)),
			)
		}, 600_000)
	}
	return {
		enabled: served && enabled,
		suite,
		title: `live webhook delivery (${name} → public URL → Payload)`,
	}
}
