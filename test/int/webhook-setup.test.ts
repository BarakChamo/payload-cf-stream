/**
 * @description Webhook setup and health: the status endpoint (URL to register, setup steps, last delivery and
 * rejection), actionable rejection messages, and who may see it. Runs against any provider's fake.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import type { WebhookStatus } from '../../src/types.js'
import {
	CAPABILITIES,
	createVideoDoc,
	SERVER_URL,
	setupTestPayload,
	SLUG,
} from '../helpers/payload.js'
import type { TestContext } from '../helpers/payload.js'

const SECRET = 'whsec-setup'
let ctx: TestContext

beforeAll(async () => {
	ctx = await setupTestPayload({ providerOptions: (fake) => fake.webhookOptions(SECRET) })
})

afterAll(async () => {
	await ctx?.cleanup()
})

const status = async (as: 'admin' | 'editor' | 'viewer' = 'admin') => {
	const res = await ctx.api('GET', `/${SLUG}/webhooks/status`, { as })
	return { body: (await res.json()) as { providers: WebhookStatus[] }, res }
}
const ours = async () => (await status()).body.providers.find((p) => p.provider === ctx.providerId)!

describe.skipIf(!CAPABILITIES.webhooks)('webhook setup and health', () => {
	it('lists the URL to register and how, with no deliveries yet', async () => {
		const entry = await ours()
		const url = `${SERVER_URL}/api/${SLUG}/webhook/${ctx.providerId}`
		expect(entry).toMatchObject({
			configured: true,
			label: ctx.provider.label,
			supported: true,
			url,
		})
		expect(entry.lastDelivery).toBeUndefined()
		expect(entry.setup?.secret).toMatch(/_SECRET/)
		expect(entry.setup?.steps.join('\n')).not.toContain('{url}')
		if (ctx.providerId !== 'cloudflare') {
			expect(entry.setup?.steps.join('\n')).toContain(url)
		}
	})

	it('records accepted deliveries', async () => {
		const { assetId } = await createVideoDoc(ctx, { readyToStream: false, status: 'waiting' })
		ctx.fake.setStatus(assetId, 'ready')
		const { body, headers } = ctx.fake.buildWebhook(assetId, SECRET)
		expect(
			(await ctx.api('POST', `/${SLUG}/webhook/${ctx.providerId}`, { body, headers })).status,
		).toBe(200)
		expect((await ours()).lastDelivery).toMatchObject({ matched: true })
	})

	it('records rejections and says which secret to check', async () => {
		const warn = vi.spyOn(ctx.payload.logger, 'warn')
		const { assetId } = await createVideoDoc(ctx, { readyToStream: false, status: 'waiting' })
		const { body, headers } = ctx.fake.buildWebhook(assetId, 'the-wrong-secret')
		expect(
			(await ctx.api('POST', `/${SLUG}/webhook/${ctx.providerId}`, { body, headers })).status,
		).toBe(401)
		const entry = await ours()
		expect(entry.lastRejection).toMatchObject({ status: 401 })
		expect(Date.parse(entry.lastRejection!.at)).toBeGreaterThanOrEqual(Date.parse(entry.lastDelivery!.at))
		const logged = warn.mock.calls.map((c) => String(c[0])).find((m) => m.includes('rejected'))
		expect(logged).toContain(`Check that ${entry.setup!.secret} is ${entry.setup!.secretLocation}.`)
		warn.mockRestore()
	})

	it('is only for users who may update every video', async () => {
		expect((await status('editor')).res.status).toBe(200)
		expect((await status('viewer')).res.status).toBe(403)
		expect((await ctx.api('GET', `/${SLUG}/webhooks/status`)).status).toBe(403)
	})

	it('is available from the server API with a public base URL', async () => {
		const { getVideo } = await import('../../src/index.js')
		const [entry] = await getVideo(ctx.payload).webhookStatus(undefined, 'https://example.com/')
		expect(entry!.url).toBe(`https://example.com/api/${SLUG}/webhook/${entry!.provider}`)
	})
})
