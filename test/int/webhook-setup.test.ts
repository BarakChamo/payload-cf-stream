/**
 * @description Webhook setup and health: the status endpoint (URL to register, setup steps, last delivery and
 * rejection), actionable rejection messages, and who may see it. Runs against any provider's fake.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { getVideo } from '../../src/index.js'
import type { WebhookStatus } from '../../src/types.js'
import { defined } from '../helpers/defined.js'
import {
	CAPABILITIES,
	createVideoDoc,
	SERVER_URL,
	setupTestPayload,
	SLUG,
} from '../helpers/payload.js'
import type { TestContext } from '../helpers/payload.js'
import { cleanup, json } from './_helpers.js'

const SECRET = 'whsec-setup'
let ctx: TestContext

beforeAll(async () => {
	ctx = await setupTestPayload({ providerOptions: (fake) => fake.webhookOptions(SECRET) })
})

afterAll(async () => {
	await cleanup(ctx)
})

const status = async (as: 'admin' | 'editor' | 'viewer' = 'admin') => {
	const res = await ctx.api('GET', `/${SLUG}/webhooks/status`, { as })
	return { body: await json<{ providers: WebhookStatus[] }>(res), res }
}
const statusCode = async (as?: 'editor' | 'viewer') => {
	const { res } = await status(as)
	return res.status
}
const ours = async () => {
	const { body } = await status()
	return defined(
		body.providers.find((p) => p.provider === ctx.providerId),
		`${ctx.providerId} webhook status`,
	)
}
const postWebhook = async (body: string, headers: Record<string, string>) => {
	const res = await ctx.api('POST', `/${SLUG}/webhook/${ctx.providerId}`, { body, headers })
	return res.status
}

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
		expect(entry.setup?.secret).toMatch(/_SECRET/u)
		const steps = defined(entry.setup, 'setup').steps.join('\n')
		expect(steps).not.toContain('{url}')
		expect(steps).toContain(url)
	})

	it('records accepted deliveries', async () => {
		const { assetId } = await createVideoDoc(ctx, { readyToStream: false, status: 'waiting' })
		ctx.fake.setStatus(assetId, 'ready')
		const { body, headers } = ctx.fake.buildWebhook(assetId, SECRET)
		await expect(postWebhook(body, headers)).resolves.toBe(200)
		const entry = await ours()
		expect(entry.lastDelivery).toMatchObject({ matched: true })
	})

	it('records rejections and says which secret to check', async () => {
		const warn = vi.spyOn(ctx.payload.logger, 'warn')
		const { assetId } = await createVideoDoc(ctx, { readyToStream: false, status: 'waiting' })
		const { body, headers } = ctx.fake.buildWebhook(assetId, 'the-wrong-secret')
		await expect(postWebhook(body, headers)).resolves.toBe(401)
		const entry = await ours()
		expect(entry.lastRejection).toMatchObject({ status: 401 })
		const rejection = defined(entry.lastRejection, 'lastRejection')
		const delivery = defined(entry.lastDelivery, 'lastDelivery')
		expect(Date.parse(rejection.at)).toBeGreaterThanOrEqual(Date.parse(delivery.at))
		const logged = warn.mock.calls.map((c) => String(c[0])).find((m) => m.includes('rejected'))
		const setup = defined(entry.setup, 'setup')
		expect(logged).toContain(`Check that ${setup.secret} is ${setup.secretLocation}.`)
		warn.mockRestore()
	})

	it('is only for users who may update every video', async () => {
		await expect(statusCode('editor')).resolves.toBe(200)
		await expect(statusCode('viewer')).resolves.toBe(403)
		const anonymous = await ctx.api('GET', `/${SLUG}/webhooks/status`)
		expect(anonymous.status).toBe(403)
	})

	it('is available from the server API with a public base URL', async () => {
		const [first] = await getVideo(ctx.payload).webhookStatus(undefined, 'https://example.com/')
		const entry = defined(first, 'a webhook status')
		expect(entry.url).toBe(`https://example.com/api/${SLUG}/webhook/${entry.provider}`)
	})
})
