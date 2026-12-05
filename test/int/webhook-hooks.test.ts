import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import type { NeutralAsset } from '../../src/core/provider.js'
import { defined } from '../helpers/defined.js'
import { CAPABILITIES, createVideoDoc, setupTestPayload, SLUG } from '../helpers/payload.js'
import type { TestContext } from '../helpers/payload.js'
import { untyped } from '../helpers/typed.js'
import { cleanup, readDoc, statusOf } from './_helpers.js'

const SECRET = 'whsec-test'
let ctx: TestContext

beforeAll(async () => {
	ctx = await setupTestPayload({ providerOptions: (fake) => fake.webhookOptions(SECRET) })
})

afterAll(async () => {
	await cleanup(ctx)
})

const postWebhook = async (
	body: string,
	headers: Record<string, string> = {},
	provider = ctx.providerId,
) =>
	ctx.api('POST', `/${SLUG}/webhook/${provider}`, {
		body,
		headers: { 'content-type': 'application/json', ...headers },
	})

const ORIGINS = ['example.com', '*.example.com']

/** @description The edits the push test makes: every syncable field the provider supports. */
const pushedEdits = (): Record<string, unknown> => ({
	meta: { campaign: 'launch' },
	title: 'Renamed',
	...(CAPABILITIES.signedPlayback === 'video' ? { signedPlayback: true } : {}),
	...(CAPABILITIES.allowedOrigins ? { allowedOrigins: ORIGINS } : {}),
	...(CAPABILITIES.thumbnailTime ? { thumbnailTime: 1.25 } : {}),
})

/**
 * @description Checks that the provider's asset carries `pushedEdits()` (as far as it supports
 * them).
 */
const expectPushed = (found: NeutralAsset | null): void => {
	const asset = defined(found, 'the asset')
	expect(asset.title).toBe('Renamed')
	if (CAPABILITIES.signedPlayback === 'video') {
		expect(asset.signedPlayback).toBe(true)
	}
	if (CAPABILITIES.allowedOrigins) {
		expect(asset.allowedOrigins).toStrictEqual(ORIGINS)
	}
	if (CAPABILITIES.thumbnailTime) {
		expect(asset.thumbnailTime).toBeCloseTo(1.25, 2)
	}
}

/** @description Checks the asset's poster time, for providers that have one. */
const expectPosterTime = async (assetId: string, time: number): Promise<void> => {
	if (!CAPABILITIES.thumbnailTime) {
		return
	}
	const asset = defined(await ctx.provider.getAsset({ assetId }), 'the asset')
	expect(asset.thumbnailTime).toBeCloseTo(time, 2)
}

/** @description A poster time, with "none" read as 0 (the start). */
const orZero = (time: null | number | undefined): number => time ?? 0

describe.skipIf(!CAPABILITIES.webhooks)('webhook endpoint', () => {
	it('applies a correctly signed notification (no Payload auth needed)', async () => {
		const { assetId, doc } = await createVideoDoc(ctx, { readyToStream: false, status: 'waiting' })
		ctx.fake.setStatus(assetId, 'ready')
		const { body, headers } = ctx.fake.buildWebhook(assetId, SECRET)
		const res = await postWebhook(body, headers)
		expect(res.status).toBe(200)
		await expect(res.json()).resolves.toStrictEqual({ matched: true, ok: true })
		await expect(readDoc(ctx, doc.id)).resolves.toMatchObject({
			readyToStream: true,
			status: 'ready',
		})
	})

	it('applies error notifications', async () => {
		const { assetId, doc } = await createVideoDoc(ctx, {
			readyToStream: false,
			status: 'processing',
		})
		ctx.fake.setStatus(assetId, 'error', {
			code: 'ERR_DURATION_EXCEED_CONSTRAINT',
			message: 'Too long',
		})
		const { body, headers } = ctx.fake.buildWebhook(assetId, SECRET)
		await expect(statusOf(postWebhook(body, headers))).resolves.toBe(200)
		await expect(readDoc(ctx, doc.id)).resolves.toMatchObject({
			error: { code: 'ERR_DURATION_EXCEED_CONSTRAINT', message: 'Too long' },
			status: 'error',
		})
	})

	it('rejects missing and invalid signatures', async () => {
		const { assetId } = await createVideoDoc(ctx)
		const { body, headers } = ctx.fake.buildWebhook(assetId, SECRET)
		await expect(statusOf(postWebhook(body))).resolves.toBe(401)
		const wrong = ctx.fake.buildWebhook(assetId, 'wrong')
		await expect(statusOf(postWebhook(body, wrong.headers))).resolves.toBe(401)
		await expect(statusOf(postWebhook(`${body} `, headers))).resolves.toBe(401)
	})

	it('acknowledges notifications for untracked videos', async () => {
		const { assetId } = ctx.fake.addAsset()
		const { body, headers } = ctx.fake.buildWebhook(assetId, SECRET)
		const res = await postWebhook(body, headers)
		expect(res.status).toBe(200)
		await expect(res.json()).resolves.toStrictEqual({ matched: false, ok: true })
	})

	it('routes by provider: unknown providers are 404', async () => {
		const { assetId } = await createVideoDoc(ctx)
		const { body, headers } = ctx.fake.buildWebhook(assetId, SECRET)
		await expect(statusOf(postWebhook(body, headers, 'not-a-provider'))).resolves.toBe(404)
		// The old, provider-less path is gone.
		await expect(statusOf(ctx.api('POST', `/${SLUG}/webhook`, { body, headers }))).resolves.toBe(
			404,
		)
	})
})

describe('beforeChange: pushing edits to the provider', () => {
	it('pushes signed playback, allowed origins, poster time and title', async () => {
		const { assetId, doc } = await createVideoDoc(ctx)
		const res = await ctx.api('PATCH', `/${SLUG}/${doc.id}`, {
			as: 'editor',
			body: pushedEdits(),
		})
		expect(res.status).toBe(200)
		expectPushed(await ctx.provider.getAsset({ assetId }))
	})

	it('clears the poster time at the provider when the field is emptied, so a sync does not bring it back', async () => {
		const { assetId, doc } = await createVideoDoc(ctx, { duration: 5 })
		await expect(
			statusOf(
				ctx.api('PATCH', `/${SLUG}/${doc.id}`, { as: 'editor', body: { thumbnailTime: 1.25 } }),
			),
		).resolves.toBe(200)
		await expectPosterTime(assetId, 1.25)
		await expect(
			statusOf(
				ctx.api('PATCH', `/${SLUG}/${doc.id}`, { as: 'editor', body: { thumbnailTime: null } }),
			),
		).resolves.toBe(200)
		const asset = defined(await ctx.provider.getAsset({ assetId }), 'the asset')
		// Back to the provider's default frame: none set (Mux), the first frame (Cloudflare); Bunny has no poster time.
		expect(orZero(asset.thumbnailTime)).toBe(0)
		await ctx.api('POST', `/${SLUG}/${doc.id}/sync`, { as: 'admin' })
		const synced = await readDoc(ctx, doc.id)
		expect(orZero(synced.thumbnailTime)).toBe(0)
	})

	it('does not call the provider when nothing syncable changed', async () => {
		const { assetId, doc } = await createVideoDoc(ctx)
		const before = ctx.fake.requests.length
		await ctx.payload.update({
			id: doc.id,
			collection: SLUG,
			data: untyped({ status: 'ready' }),
			overrideAccess: true,
		})
		expect(ctx.fake.requests.slice(before).filter((r) => r.path.includes(assetId))).toStrictEqual(
			[],
		)
	})

	it('does not push back updates that came from the provider (sync)', async () => {
		const { doc } = await createVideoDoc(ctx)
		const before = ctx.fake.requests.length
		await ctx.api('POST', `/${SLUG}/${doc.id}/sync`, { as: 'admin' })
		expect(ctx.fake.requests.slice(before).filter((r) => r.method !== 'GET')).toStrictEqual([])
	})

	it('fails the update when the provider rejects the change', async () => {
		const { assetId, doc } = await createVideoDoc(ctx)
		ctx.fake.removeAsset(assetId)
		const res = await ctx.api('PATCH', `/${SLUG}/${doc.id}`, {
			as: 'editor',
			body: { title: 'Will fail' },
		})
		expect(res.status).toBeGreaterThanOrEqual(400)
		const unchanged = await readDoc(ctx, doc.id)
		expect(unchanged.title).toBe('v')
	})
})

describe('afterDelete', () => {
	it('deletes the asset with the document', async () => {
		const { assetId, doc } = await createVideoDoc(ctx)
		const res = await ctx.api('DELETE', `/${SLUG}/${doc.id}`, { as: 'admin' })
		expect(res.status).toBe(200)
		expect(ctx.fake.hasAsset(assetId)).toBe(false)
	})

	it('tolerates assets already removed at the provider', async () => {
		const { assetId, doc } = await createVideoDoc(ctx)
		ctx.fake.removeAsset(assetId)
		const res = await ctx.api('DELETE', `/${SLUG}/${doc.id}`, { as: 'admin' })
		expect(res.status).toBe(200)
	})

	it('respects collection delete access', async () => {
		const { assetId, doc } = await createVideoDoc(ctx)
		const res = await ctx.api('DELETE', `/${SLUG}/${doc.id}`, { as: 'editor' })
		expect(res.status).toBe(403)
		expect(ctx.fake.hasAsset(assetId)).toBe(true)
	})
})
