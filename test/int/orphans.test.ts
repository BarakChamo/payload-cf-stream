import type { PayloadRequest } from 'payload'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { getVideo } from '../../src/index.js'
import { createLocalRequest } from '../../src/utils/localReq.js'
import { defined } from '../helpers/defined.js'
import { CAPABILITIES, createVideoDoc, setupTestPayload, SLUG } from '../helpers/payload.js'
import type { TestContext } from '../helpers/payload.js'
import { cleanup } from './_helpers.js'
import { FAILED_PREFIX, OLD, failedRecords as failedRecordsOf, resetLibrary } from './_orphans.js'

let ctx: TestContext

beforeAll(async () => {
	ctx = await setupTestPayload({ pluginOptions: { orphans: { task: true } } })
})

beforeEach(async () => {
	await resetLibrary(ctx)
})

afterAll(async () => {
	await cleanup(ctx)
})

const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString()
const failedRecords = async () => failedRecordsOf(ctx)

/** @description The reported orphans' asset ids, sorted. */
const ids = (r: { orphans: { assetId: string }[] }) => r.orphans.map((o) => o.assetId).toSorted()

/** @description An `upload.creator` that is constant for requests without a user. */
const perUserCreator = (req: PayloadRequest) => (req.user ? 'per-user' : 'site-a')

/** @description An `upload.creator` that needs a user (throws without one). */
const userIdCreator = (req: PayloadRequest) => String(defined(req.user, 'user').id)

describe.skipIf(!CAPABILITIES.adoptExisting)('cleanupOrphans', () => {
	it('reports unreferenced videos in a dry run, then deletes only those', async () => {
		const api = getVideo(ctx.payload)
		const orphan = ctx.fake.addAsset({ createdAt: OLD, title: 'Forgotten' })
		const recent = ctx.fake.addAsset({ createdAt: daysAgo(1), title: 'Uploading' })
		const { assetId: tracked } = await createVideoDoc(ctx)
		const replaced = ctx.fake.addAsset({ createdAt: OLD })
		await createVideoDoc(ctx, { replacedAssetId: replaced.assetId })

		const dry = await api.cleanupOrphans()
		expect(dry).toMatchObject({
			creator: null,
			deleted: 0,
			dryRun: true,
			failed: 0,
			olderThanDays: 7,
			providers: [ctx.providerId],
			recent: 1,
		})
		expect(dry.scanned).toBe(5)
		expect(dry.orphans).toStrictEqual([
			expect.objectContaining({
				assetId: orphan.assetId,
				deleted: false,
				provider: ctx.providerId,
				reason: 'unreferenced',
				title: 'Forgotten',
			}),
		])
		expect(defined(dry.orphans[0]).createdAt?.slice(0, 10)).toBe('2025-01-01')
		expect(ctx.fake.hasAsset(orphan.assetId)).toBe(true)

		const done = await api.cleanupOrphans({ dryRun: false })
		expect(done).toMatchObject({ deleted: 1, dryRun: false, failed: 0 })
		expect(done.orphans[0]).toMatchObject({ assetId: orphan.assetId, deleted: true })
		expect(ctx.fake.hasAsset(orphan.assetId)).toBe(false)
		for (const kept of [recent.assetId, tracked, replaced.assetId]) {
			expect(ctx.fake.hasAsset(kept)).toBe(true)
		}

		// The grace period is configurable per run.
		const all = await api.cleanupOrphans({ olderThanDays: 0 })
		expect(all.orphans.map((o) => o.assetId)).toStrictEqual([recent.assetId])
	})

	it('filters by creator: per run, from `orphans.creator`, or a constant `upload.creator`', async () => {
		const api = getVideo(ctx.payload)
		const mine = ctx.fake.addAsset({ createdAt: OLD, creator: 'site-a' })
		const theirs = ctx.fake.addAsset({ createdAt: OLD, creator: 'other-app' })

		const siteA = await api.cleanupOrphans({ creator: 'site-a' })
		expect(ids(siteA)).toStrictEqual([mine.assetId])
		const everyone = await api.cleanupOrphans()
		expect(ids(everyone)).toStrictEqual([mine.assetId, theirs.assetId].toSorted())

		const { options } = api
		options.orphans.creator = 'site-a'
		try {
			const result = await api.cleanupOrphans()
			expect(result.creator).toBe('site-a')
			expect(ids(result)).toStrictEqual([mine.assetId])
			// Null: every creator, whatever the default.
			const anyCreator = await api.cleanupOrphans({ creator: null })
			expect(ids(anyCreator)).toHaveLength(2)
			options.orphans.creator = false
			const disabled = await api.cleanupOrphans()
			expect(ids(disabled)).toHaveLength(2)
		} finally {
			delete options.orphans.creator
		}

		const previous = options.upload.creator
		options.upload.creator = perUserCreator
		try {
			await expect(api.orphanCreator()).resolves.toBe('site-a')
			const constant = await api.cleanupOrphans()
			expect(ids(constant)).toStrictEqual([mine.assetId])
			options.upload.creator = userIdCreator
			await expect(api.orphanCreator()).resolves.toBeUndefined()
		} finally {
			options.upload.creator = previous
		}
	})

	it('never reports a video whose document is still waiting for it (two-step providers)', async () => {
		const api = getVideo(ctx.payload)
		const upload = await api.createUpload({
			filename: 'a.mp4',
			req: await createLocalRequest(ctx.payload),
			size: 10,
		})
		const { assetId } = ctx.fake.simulateUpload(upload.upload.ref)
		// Mux: the document only knows the upload id until it syncs.
		const result = await api.cleanupOrphans({ dryRun: false, olderThanDays: 0 })
		expect(result.orphans).toStrictEqual([])
		expect(ctx.fake.hasAsset(assetId)).toBe(true)
	})

	it('records a failed delete and retries it on the next run, whatever its age or creator', async () => {
		const api = getVideo(ctx.payload)
		const { assetId, doc } = await createVideoDoc(ctx)
		const spy = vi
			.spyOn(ctx.provider, 'deleteAsset')
			.mockRejectedValueOnce(new Error('provider down'))
		try {
			await ctx.payload.delete({ id: doc.id, collection: SLUG, overrideAccess: true })
		} finally {
			spy.mockRestore()
		}
		expect(ctx.fake.hasAsset(assetId)).toBe(true)
		await expect(failedRecords()).resolves.toHaveLength(1)

		// Brand new and with another creator, yet included.
		const dry = await api.cleanupOrphans({ creator: 'nobody' })
		expect(dry.orphans).toStrictEqual([
			expect.objectContaining({ assetId, reason: 'failedDelete' }),
		])
		await expect(failedRecords()).resolves.toHaveLength(1)

		const done = await api.cleanupOrphans({ creator: 'nobody', dryRun: false })
		expect(done.deleted).toBe(1)
		expect(ctx.fake.hasAsset(assetId)).toBe(false)
		await expect(failedRecords()).resolves.toStrictEqual([])
	})

	it('keeps a failed delete recorded until it succeeds, and forgets one that is gone or referenced again', async () => {
		const api = getVideo(ctx.payload)
		const stuck = ctx.fake.addAsset({ createdAt: OLD })
		const gone = ctx.fake.addAsset({ createdAt: OLD })
		const revived = await createVideoDoc(ctx)
		for (const id of [stuck.assetId, gone.assetId, revived.assetId]) {
			await api.recordFailedDelete(
				ctx.provider,
				id,
				new Error('x'),
				await createLocalRequest(ctx.payload),
			)
		}
		ctx.fake.removeAsset(gone.assetId)

		const spy = vi.spyOn(ctx.provider, 'deleteAsset').mockRejectedValue(new Error('still down'))
		try {
			const result = await api.cleanupOrphans({ dryRun: false })
			expect(result).toMatchObject({ deleted: 0, failed: 1 })
			expect(result.orphans).toStrictEqual([
				expect.objectContaining({
					assetId: stuck.assetId,
					deleteError: 'still down',
					deleted: false,
				}),
			])
		} finally {
			spy.mockRestore()
		}
		await expect(failedRecords()).resolves.toStrictEqual([
			`${FAILED_PREFIX}${ctx.providerId}:${stuck.assetId}`,
		])
		expect(ctx.fake.hasAsset(revived.assetId)).toBe(true)

		const retried = await api.cleanupOrphans({ dryRun: false })
		expect(retried.deleted).toBe(1)
		await expect(failedRecords()).resolves.toStrictEqual([])
	})

	it('pages through large libraries', async () => {
		const api = getVideo(ctx.payload)
		const start = Date.parse(OLD)
		for (let i = 0; i < 1005; i += 1) {
			ctx.fake.addAsset({ createdAt: new Date(start + i * 60_000).toISOString() })
		}
		const result = await api.cleanupOrphans()
		expect(result.scanned).toBe(1005)
		expect(new Set(result.orphans.map((o) => o.assetId)).size).toBe(1005)
	})

	it('validates its arguments', async () => {
		const api = getVideo(ctx.payload)
		await expect(api.cleanupOrphans({ olderThanDays: -1 })).rejects.toThrow(/olderThanDays/u)
		await expect(api.cleanupOrphans({ provider: 'nope' })).rejects.toThrow(
			'The video provider "nope" is not configured',
		)
	})
})
