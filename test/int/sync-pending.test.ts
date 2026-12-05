import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { getVideo } from '../../src/index.js'
import { createLocalRequest } from '../../src/utils/localReq.js'
import { CAPABILITIES, pendingId, setupTestPayload, SLUG } from '../helpers/payload.js'
import type { TestContext } from '../helpers/payload.js'
import { asDoc, cleanup, json, readDoc } from './_helpers.js'
import type { Doc } from './_helpers.js'
import { queueAndRun, registeredTasks } from './_jobs.js'

let ctx: TestContext

beforeAll(async () => {
	ctx = await setupTestPayload({ pluginOptions: { syncPendingTask: true } })
})

afterAll(async () => {
	await cleanup(ctx)
})

const localReq = async () => createLocalRequest(ctx.payload)
const getDoc = async (id: number | string) => readDoc(ctx, id)

/**
 * @description The first provider call for a pending video: resolving the upload (Mux) or reading
 * the asset.
 */
const firstPendingCall = () => (ctx.provider.resolveUpload ? 'resolveUpload' : 'getAsset')

/** @description The adopted document tracking `assetId`. */
const byAssetId = (docs: Doc[], assetId: string | undefined) =>
	docs.find((d) => d.assetId === assetId)

/** @description Lets the provider receive the file of an upload, returning its asset id. */
const uploaded = (upload: {
	upload: { ref: { assetId?: null | string; uploadId?: null | string } }
}) => ctx.fake.simulateUpload(upload.upload.ref).assetId

const clearPending = async () => {
	// Settle everything from previous tests so counts are exact.
	const { docs } = await ctx.payload.find({
		collection: SLUG,
		limit: 0,
		overrideAccess: true,
		pagination: false,
	})
	for (const doc of docs.map((d) => asDoc(d))) {
		await ctx.payload.delete({ id: doc.id, collection: SLUG, overrideAccess: true })
	}
}

describe('syncPending (no webhooks needed)', () => {
	it('moves processing documents to ready and marks vanished videos as error', async () => {
		await clearPending()
		const api = getVideo(ctx.payload)
		const processing = await api.createUpload({
			filename: 'a.mp4',
			req: await localReq(),
			size: 10,
		})
		const vanished = await api.createUpload({ filename: 'b.mp4', req: await localReq(), size: 10 })
		const ready = await api.createUpload({ filename: 'c.mp4', req: await localReq(), size: 10 })
		const readyId = uploaded(ready)
		ctx.fake.setStatus(readyId, 'ready')
		await api.sync(ready.id)

		ctx.fake.setStatus(uploaded(processing), 'ready')
		ctx.fake.removeAsset(pendingId(vanished))
		const before = ctx.fake.requests.length

		const result = await api.syncPending()
		expect(result).toStrictEqual({ checked: 2, failed: 0, missing: 1 })
		// Ready documents are not re-fetched.
		const fetched = ctx.fake.requests
			.slice(before)
			.filter((r) => r.method === 'GET')
			.map((r) => r.path)
		expect(fetched.some((p) => p.includes(readyId))).toBe(false)

		await expect(getDoc(processing.id)).resolves.toMatchObject({
			readyToStream: true,
			status: 'ready',
		})
		await expect(getDoc(vanished.id)).resolves.toMatchObject({
			error: { code: 'notFound' },
			readyToStream: false,
			status: 'error',
		})
		// Nothing left to do.
		await expect(api.syncPending()).resolves.toStrictEqual({ checked: 0, failed: 0, missing: 0 })
	})

	it('respects the limit and counts API failures without aborting', async () => {
		await clearPending()
		const api = getVideo(ctx.payload)
		const a = await api.createUpload({ filename: 'a.mp4', req: await localReq(), size: 10 })
		await api.createUpload({ filename: 'b.mp4', req: await localReq(), size: 10 })
		const limited = await api.syncPending({ limit: 1 })
		expect(limited.checked).toBe(1)

		const spy = vi
			.spyOn(ctx.provider, firstPendingCall())
			.mockRejectedValueOnce(new Error('network down'))
		try {
			await expect(api.syncPending()).resolves.toStrictEqual({ checked: 2, failed: 1, missing: 0 })
		} finally {
			spy.mockRestore()
		}
		const doc = await getDoc(a.id)
		expect(doc.status).toBe('waiting')
	})

	it('POST /sync-pending requires update access', async () => {
		await clearPending()
		const api = getVideo(ctx.payload)
		const upload = await api.createUpload({ filename: 'a.mp4', req: await localReq(), size: 10 })
		ctx.fake.setStatus(uploaded(upload), 'ready')

		const asViewer = await ctx.api('POST', `/${SLUG}/sync-pending`, { as: 'viewer' })
		expect(asViewer.status).toBe(403)
		const anonymous = await ctx.api('POST', `/${SLUG}/sync-pending`)
		expect(anonymous.status).toBe(403)
		const res = await ctx.api('POST', `/${SLUG}/sync-pending?limit=10`, { as: 'editor' })
		expect(res.status).toBe(200)
		await expect(json(res)).resolves.toStrictEqual({ checked: 1, failed: 0, missing: 0 })
		const doc = await getDoc(upload.id)
		expect(doc.status).toBe('ready')
	})

	it('registers a Payload jobs task that syncs pending videos', async () => {
		await clearPending()
		const api = getVideo(ctx.payload)
		const upload = await api.createUpload({ filename: 'a.mp4', req: await localReq(), size: 10 })
		ctx.fake.setStatus(uploaded(upload), 'ready')

		expect(registeredTasks(ctx.payload)).toContain('videoSyncPending')

		await queueAndRun(ctx.payload, 'videoSyncPending')
		await expect(getDoc(upload.id)).resolves.toMatchObject({ readyToStream: true, status: 'ready' })
	})
})

describe.skipIf(!CAPABILITIES.adoptExisting)('adoptExisting', () => {
	it('creates documents for untracked provider assets, and is idempotent', async () => {
		await clearPending()
		const api = getVideo(ctx.payload)
		const tracked = await api.createUpload({
			filename: 'tracked.mp4',
			req: await localReq(),
			size: 10,
		})
		// Two-step providers (Mux) only have an asset once the file arrives; the document learns it on sync.
		const trackedAssetId = uploaded(tracked)
		await api.sync(tracked.id)
		const existing = [
			ctx.fake.addAsset({ createdAt: '2025-01-01T00:00:00.000Z', title: 'Old intro' }),
			ctx.fake.addAsset({ createdAt: '2025-01-02T00:00:00.000Z', creator: 'team-a' }),
		]

		const result = await api.adoptExisting()
		expect(result.created).toBe(2)
		// The tracked upload is skipped.
		expect(result.skipped).toBeGreaterThanOrEqual(1)

		const adopted = await ctx.payload.find({
			collection: SLUG,
			overrideAccess: true,
			where: { assetId: { in: existing.map((v) => v.assetId) } },
		})
		const docs = adopted.docs.map((d) => asDoc(d))
		expect(docs).toHaveLength(2)
		const [first, second] = existing
		const intro = byAssetId(docs, first?.assetId)
		expect(intro).toMatchObject({
			provider: ctx.providerId,
			readyToStream: true,
			status: 'ready',
			title: 'Old intro',
		})
		const untitled = byAssetId(docs, second?.assetId)
		expect(untitled?.title).toBe(second?.assetId)

		// Second run: nothing new, and nothing deleted at the provider.
		const again = await api.adoptExisting()
		expect(again.created).toBe(0)
		expect(ctx.fake.hasAsset(trackedAssetId)).toBe(true)
		expect(existing.every((v) => ctx.fake.hasAsset(v.assetId))).toBe(true)
	})

	it('filters by creator', async () => {
		await clearPending()
		const api = getVideo(ctx.payload)
		ctx.fake.addAsset({ creator: 'team-b' })
		ctx.fake.addAsset({ creator: 'someone-else' })
		await expect(api.adoptExisting({ creator: 'team-b' })).resolves.toStrictEqual({
			created: 1,
			skipped: 0,
		})
	})
})
