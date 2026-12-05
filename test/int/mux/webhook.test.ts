/**
 * @description Mux webhooks for uploads: video.upload.asset_created, then asset events; the uploadId
 * link; duplicate and out-of-order deliveries; signature checks.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { SLUG, waitFor } from '../../helpers/payload.js'
import { cleanup, json, readDoc } from '../_helpers.js'
import {
	muxAsset,
	postWebhook as post,
	SECRET,
	setupMux,
	upload as createUpload,
} from './_shared.js'
import type { MuxContext } from './_shared.js'

let ctx: MuxContext

beforeAll(async () => {
	ctx = await setupMux({ autoProcess: false })
})

beforeEach(() => {
	ctx.fake.setWebhook(null)
})

afterAll(async () => {
	await cleanup(ctx)
})

const upload = async () => createUpload(ctx)

const postWebhook = async (webhook: { body: string; headers: Record<string, string> }) =>
	post(ctx, webhook)

/** @description Delivers a webhook, returning the endpoint's JSON answer. */
const deliver = async (webhook: { body: string; headers: Record<string, string> }) => {
	const res = await postWebhook(webhook)
	return json<{ matched: boolean; ok: boolean }>(res)
}

/** @description Delivers a webhook, returning the endpoint's status. */
const statusOf = async (webhook: { body: string; headers: Record<string, string> }) => {
	const res = await postWebhook(webhook)
	return res.status
}

const urlOf = (input: RequestInfo | URL) => {
	if (typeof input === 'string') {
		return input
	}
	return input instanceof URL ? input.href : input.url
}

/**
 * @description A `fetch` that hands requests to `http://payload.test/` to the Payload handler
 * (collecting the responses in `delivered`), and everything else to `realFetch`. There is no HTTP
 * server in these tests.
 */
const deliverToPayload =
	(realFetch: typeof fetch, delivered: Promise<Response>[]): typeof fetch =>
	async (input, init) => {
		if (!urlOf(input).startsWith('http://payload.test/')) {
			return realFetch(input, init)
		}
		const body = init?.body
		if (typeof body !== 'string') {
			throw new TypeError('The fake sends webhooks as string bodies')
		}
		const response = ctx.api('POST', `/${SLUG}/webhook/mux`, {
			body,
			headers: Object.fromEntries(new Headers(init?.headers).entries()),
		})
		delivered.push(response)
		return response
	}

describe('webhooks', () => {
	it('follows video.upload.asset_created, then video.asset.ready', async () => {
		const body = await upload()
		const { assetId } = ctx.fake.simulateUpload(body.upload.ref)
		const created = await deliver(ctx.fake.buildUploadWebhook(body.upload.ref.uploadId, SECRET))
		expect(created).toStrictEqual({ matched: true, ok: true })
		await expect(readDoc(ctx, body.id)).resolves.toMatchObject({
			assetId,
			status: 'processing',
			uploadId: body.upload.ref.uploadId,
		})

		ctx.fake.setStatus(assetId, 'ready')
		await expect(deliver(ctx.fake.buildWebhook(assetId, SECRET))).resolves.toStrictEqual({
			matched: true,
			ok: true,
		})
		await expect(readDoc(ctx, body.id)).resolves.toMatchObject({
			readyToStream: true,
			status: 'ready',
		})
	})

	it('links an asset event by its upload id when video.upload.asset_created was missed', async () => {
		const body = await upload()
		const { assetId } = ctx.fake.simulateUpload(body.upload.ref)
		ctx.fake.setStatus(assetId, 'ready')
		// The document has no asset id yet: only `data.upload_id` ties the event to it.
		const waiting = await readDoc(ctx, body.id)
		expect(waiting.assetId).toBeNull()
		await expect(deliver(ctx.fake.buildWebhook(assetId, SECRET))).resolves.toStrictEqual({
			matched: true,
			ok: true,
		})
		await expect(readDoc(ctx, body.id)).resolves.toMatchObject({
			assetId,
			status: 'ready',
			uploadId: body.upload.ref.uploadId,
		})
	})

	it('reads the current state, so duplicate and out-of-order deliveries are harmless', async () => {
		const body = await upload()
		const { assetId } = ctx.fake.simulateUpload(body.upload.ref)
		// Sent while preparing…
		const stale = ctx.fake.buildWebhook(assetId, SECRET)
		ctx.fake.setStatus(assetId, 'ready')
		const ready = ctx.fake.buildWebhook(assetId, SECRET)
		await postWebhook(ready)
		// …delivered after "ready".
		await postWebhook(stale)
		await expect(readDoc(ctx, body.id)).resolves.toMatchObject({ status: 'ready' })

		const before = ctx.fake.requests.length
		// A duplicate delivery of the same event id.
		await postWebhook(ready)
		expect(ctx.fake.requests).toHaveLength(before)
	})

	it('accepts webhooks the fake sends on its own, end to end', async () => {
		const delivered: Promise<Response>[] = []
		const realFetch = globalThis.fetch
		globalThis.fetch = deliverToPayload(realFetch, delivered)
		try {
			ctx.fake.setWebhook('http://payload.test/webhook', SECRET)
			const body = await upload()
			const { assetId } = ctx.fake.simulateUpload(body.upload.ref)
			await waitFor(async () => delivered.length >= 2)
			await Promise.all(delivered)
			await expect(readDoc(ctx, body.id)).resolves.toMatchObject({ assetId, status: 'processing' })
		} finally {
			globalThis.fetch = realFetch
		}
	})

	it('rejects stale, tampered and unsigned notifications', async () => {
		const { assetId } = ctx.fake.addAsset()
		const event = ctx.fake.event('video.asset.ready', 'asset', assetId, muxAsset(ctx.fake, assetId))
		const anHourAgo = Math.floor(Date.now() / 1000) - 3600
		await expect(statusOf(ctx.fake.signedEvent(event, SECRET, anHourAgo))).resolves.toBe(401)
		const good = ctx.fake.signedEvent(event, SECRET)
		const tampered = { body: good.body.replace(assetId, 'other'), headers: good.headers }
		await expect(statusOf(tampered)).resolves.toBe(401)
		const unsigned = { body: good.body, headers: { 'content-type': 'application/json' } }
		await expect(statusOf(unsigned)).resolves.toBe(401)
	})
})
