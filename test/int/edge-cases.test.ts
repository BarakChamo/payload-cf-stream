import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { getVideo, VideoService } from '../../src/index.js'
import { resolveOptions } from '../../src/options.js'
import { createLocalRequest } from '../../src/utils/localReq.js'
/**
 * @description Failure paths and less common branches: provider clean-up on delete, rollback when the document
 * write fails, validation, disabled webhooks and size limits.
 */
import { defined } from '../helpers/defined.js'
import {
	CAPABILITIES,
	offlineProvider,
	pendingId,
	setupTestPayload,
	SLUG,
} from '../helpers/payload.js'
import type { TestContext } from '../helpers/payload.js'
import { untyped } from '../helpers/typed.js'
import { cleanup, json, readDoc } from './_helpers.js'
import type { ErrorResponse } from './_helpers.js'

let ctx: TestContext

// No webhook secret on purpose.
beforeAll(async () => {
	ctx = await setupTestPayload()
})

afterAll(async () => {
	await cleanup(ctx)
})

const service = () => getVideo(ctx.payload)
const localReq = async () => createLocalRequest(ctx.payload)
const readyUpload = async () => {
	const upload = await service().createUpload({ filename: 'a.mp4', size: 10 })
	const { assetId } = ctx.fake.simulateUpload(upload.upload.ref)
	ctx.fake.setStatus(assetId, 'ready')
	await service().sync(upload.id)
	return { ...upload, assetId }
}

/** @description The `msg` of a pino log call's first argument, if it has one. */
const logMessage = (arg: unknown): string =>
	typeof arg === 'object' && arg !== null && 'msg' in arg ? String(arg.msg) : String(undefined)

/** @description The status of an admin `POST` to `path`. */
const adminPostStatus = async (path: string, body: object): Promise<number> => {
	const res = await ctx.api('POST', path, { as: 'admin', body })
	return res.status
}

/** @description The message of the first error in an error response. */
const firstErrorMessage = async (res: Response): Promise<string> => {
	const body = await json<ErrorResponse>(res)
	return defined(body.errors?.[0], 'an error').message
}

describe('deleting documents', () => {
	it('also deletes a pending replaced asset', async () => {
		const original = await readyUpload()
		const replacement = await service().createUpload({
			filename: 'b.mp4',
			id: original.id,
			size: 10,
		})
		const pending = await readDoc(ctx, original.id)
		expect(pending.replacedAssetId).toBe(original.assetId)

		await ctx.payload.delete({ id: original.id, collection: SLUG, overrideAccess: true })
		expect(ctx.fake.hasAsset(original.assetId)).toBe(false)
		// The pending replacement is deleted too (or, for two-step providers, its upload cancelled).
		expect(ctx.fake.hasAsset(pendingId(replacement))).toBe(false)
	})

	it('keeps provider assets when deleteFromProvider is false', async () => {
		const upload = await readyUpload()
		const { options } = service()
		options.deleteFromProvider = false
		try {
			await ctx.payload.delete({ id: upload.id, collection: SLUG, overrideAccess: true })
		} finally {
			options.deleteFromProvider = true
		}
		expect(ctx.fake.hasAsset(upload.assetId)).toBe(true)
	})

	it('still deletes the document when the provider fails (and logs it)', async () => {
		const upload = await readyUpload()
		const spy = vi
			.spyOn(ctx.provider, 'deleteAsset')
			.mockRejectedValueOnce(new Error('provider is down'))
		const log = vi.spyOn(ctx.payload.logger, 'error')
		try {
			await ctx.payload.delete({ id: upload.id, collection: SLUG, overrideAccess: true })
		} finally {
			spy.mockRestore()
		}
		const { totalDocs } = await ctx.payload.count({
			collection: SLUG,
			overrideAccess: true,
			where: { id: { equals: upload.id } },
		})
		expect(totalDocs).toBe(0)
		expect(log.mock.calls.some(([arg]) => logMessage(arg).includes(upload.assetId))).toBe(true)
		log.mockRestore()
	})
})

describe('rollback and validation', () => {
	it('deletes the new asset when the document cannot be written', async () => {
		const before = new Set(ctx.fake.assetIds())
		const spy = vi.spyOn(ctx.payload, 'create').mockRejectedValueOnce(new Error('db down'))
		try {
			await expect(
				service().createUpload({ filename: 'x.mp4', req: await localReq(), size: 10 }),
			).rejects.toThrow('db down')
		} finally {
			spy.mockRestore()
		}
		expect(ctx.fake.assetIds().filter((id) => !before.has(id))).toStrictEqual([])
	})

	it('refuses to track the same asset twice', async () => {
		const upload = await readyUpload()
		await expect(
			ctx.payload.create({
				collection: SLUG,
				data: { assetId: upload.assetId, provider: ctx.providerId, title: 'duplicate' },
				overrideAccess: true,
			}),
		).rejects.toThrow(/assetKey/u)
		// A different provider id may use the same asset id.
		const other = await ctx.payload.create({
			collection: SLUG,
			context: { videoSkipSync: true },
			data: { assetId: upload.assetId, provider: 'other-provider', title: 'elsewhere' },
			overrideAccess: true,
		})
		expect(Boolean(other.id)).toBe(true)
		await ctx.payload.delete({ id: other.id, collection: SLUG, overrideAccess: true })
	})

	it('validates server API input', async () => {
		await expect(service().createUpload({ size: 0 })).rejects.toThrow(/size/u)
		await expect(service().importFromUrl({ url: 'not a url' })).rejects.toThrow(/absolute URL/u)
		await expect(service().importFromUrl({ url: 'ftp://example.com/a.mp4' })).rejects.toThrow(
			/http or https/u,
		)
		await expect(service().getPlayback({ id: 1 })).rejects.toThrow(/not been uploaded/u)
		await expect(service().createUpload({ provider: 'nope', size: 10 })).rejects.toThrow(
			/"nope" is not configured/u,
		)
	})

	it('requires an initialised Payload instance (or req) for server API calls', async () => {
		const detached = new VideoService(resolveOptions({ providers: [offlineProvider()] }))
		await expect(detached.sync(1)).rejects.toThrow(/pass `req`/u)
	})

	it('rejects non-object JSON bodies', async () => {
		const res = await ctx.api('POST', `/${SLUG}/upload`, {
			as: 'editor',
			body: '[1,2]',
			headers: { 'content-type': 'application/json' },
		})
		expect(res.status).toBe(400)
		const empty = await ctx.api('POST', `/${SLUG}/upload`, { as: 'editor', body: '' })
		expect(empty.status).toBe(400)
	})
})

describe('endpoint guards', () => {
	it.skipIf(!CAPABILITIES.webhooks)('disables the webhook endpoint without a secret', async () => {
		const res = await ctx.api('POST', `/${SLUG}/webhook/${ctx.providerId}`, { body: { uid: 'x' } })
		expect(res.status).toBe(404)
		const message = await firstErrorMessage(res)
		expect(message).toMatch(/not configured/u)
		// Says how to turn it on, e.g. "Set MUX_WEBHOOK_SECRET (`webhook.secret`)".
		expect(message).toMatch(/Set \w+_SECRET/u)
	})

	it.skipIf(!CAPABILITIES.webhooks)('reports webhooks as off in the status endpoint', async () => {
		const res = await ctx.api('GET', `/${SLUG}/webhooks/status`, { as: 'admin' })
		expect(res.status).toBe(200)
		const { providers } = await json<{ providers: { configured: boolean; provider: string }[] }>(
			res,
		)
		expect(providers.find((p) => p.provider === ctx.providerId)).toMatchObject({
			configured: false,
		})
	})

	it('enforces access.upload for imports and replacements', async () => {
		const upload = await readyUpload()
		const { access } = service().options
		access.upload = () => false
		try {
			await expect(
				adminPostStatus(`/${SLUG}/import`, { url: 'https://example.com/a.mp4' }),
			).resolves.toBe(403)
			await expect(adminPostStatus(`/${SLUG}/upload`, { id: upload.id, size: 10 })).resolves.toBe(
				403,
			)
		} finally {
			delete access.upload
		}
	})

	it('answers 501 for documents whose provider is no longer configured', async () => {
		const doc = await ctx.payload.create({
			collection: SLUG,
			context: { videoSkipSync: true },
			data: untyped({
				assetId: 'gone-asset',
				provider: 'removed-provider',
				readyToStream: true,
				status: 'ready',
				title: 'orphan',
			}),
			overrideAccess: true,
		})
		const res = await ctx.api('POST', `/${SLUG}/${doc.id}/sync`, { as: 'admin' })
		expect(res.status).toBe(501)
		await expect(firstErrorMessage(res)).resolves.toMatch(/"removed-provider" is not configured/u)
		// Reads still work; the playback field is just empty.
		const stored = await readDoc(ctx, doc.id)
		expect(stored.playback).toBeNull()
		// Deleting it doesn't try to reach a provider.
		await ctx.payload.delete({ id: doc.id, collection: SLUG, overrideAccess: true })
	})
})
