import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { runOrphans } from '../../src/bin/orphans.js'
import { getVideo } from '../../src/index.js'
import { createLocalRequest } from '../../src/utils/localReq.js'
import {
	CAPABILITIES,
	createVideoDoc,
	setupTestPayload,
	SKIP_SYNC,
	SLUG,
} from '../helpers/payload.js'
import type { TestContext } from '../helpers/payload.js'

let ctx: TestContext

beforeAll(async () => {
	ctx = await setupTestPayload({ pluginOptions: { orphans: { task: true } } })
})

afterAll(async () => {
	await ctx?.cleanup()
})

const OLD = '2025-01-01T00:00:00.000Z'
const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString()
const FAILED_PREFIX = 'payload-video-streaming:failed-delete:'

const failedRecords = async () =>
	(await ctx.payload.kv.keys()).filter((k) => k.startsWith(FAILED_PREFIX))

beforeEach(async () => {
	const { docs } = await ctx.payload.find({
		collection: SLUG,
		limit: 0,
		overrideAccess: true,
		pagination: false,
	})
	for (const doc of docs as any[]) {
		await ctx.payload.delete({
			id: doc.id,
			collection: SLUG,
			context: SKIP_SYNC,
			overrideAccess: true,
		})
	}
	for (const id of ctx.fake.assetIds()) {
		ctx.fake.removeAsset(id)
	}
	for (const key of await failedRecords()) {
		await ctx.payload.kv.delete(key)
	}
})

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
		expect(dry.orphans).toEqual([
			expect.objectContaining({
				assetId: orphan.assetId,
				deleted: false,
				provider: ctx.providerId,
				reason: 'unreferenced',
				title: 'Forgotten',
			}),
		])
		expect(dry.orphans[0]!.createdAt?.slice(0, 10)).toBe('2025-01-01')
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
		expect(all.orphans.map((o) => o.assetId)).toEqual([recent.assetId])
	})

	it('filters by creator: per run, from `orphans.creator`, or a constant `upload.creator`', async () => {
		const api = getVideo(ctx.payload)
		const mine = ctx.fake.addAsset({ createdAt: OLD, creator: 'site-a' })
		const theirs = ctx.fake.addAsset({ createdAt: OLD, creator: 'other-app' })
		const ids = (r: { orphans: { assetId: string }[] }) => r.orphans.map((o) => o.assetId).sort()

		expect(ids(await api.cleanupOrphans({ creator: 'site-a' }))).toEqual([mine.assetId])
		expect(ids(await api.cleanupOrphans())).toEqual([mine.assetId, theirs.assetId].sort())

		const options = api.options as any
		options.orphans.creator = 'site-a'
		try {
			const result = await api.cleanupOrphans()
			expect(result.creator).toBe('site-a')
			expect(ids(result)).toEqual([mine.assetId])
			// Null: every creator, whatever the default.
			expect(ids(await api.cleanupOrphans({ creator: null }))).toHaveLength(2)
			options.orphans.creator = false
			expect(ids(await api.cleanupOrphans())).toHaveLength(2)
		} finally {
			delete options.orphans.creator
		}

		const previous = options.upload.creator
		options.upload.creator = (req: { user?: unknown }) => (req.user ? 'per-user' : 'site-a')
		try {
			await expect(api.orphanCreator()).resolves.toBe('site-a')
			expect(ids(await api.cleanupOrphans())).toEqual([mine.assetId])
			options.upload.creator = (req: { user?: { id: string } }) => req.user!.id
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
		expect(result.orphans).toEqual([])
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
		expect(dry.orphans).toEqual([expect.objectContaining({ assetId, reason: 'failedDelete' })])
		await expect(failedRecords()).resolves.toHaveLength(1)

		const done = await api.cleanupOrphans({ creator: 'nobody', dryRun: false })
		expect(done.deleted).toBe(1)
		expect(ctx.fake.hasAsset(assetId)).toBe(false)
		await expect(failedRecords()).resolves.toEqual([])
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
			expect(result.orphans).toEqual([
				expect.objectContaining({
					assetId: stuck.assetId,
					deleteError: 'still down',
					deleted: false,
				}),
			])
		} finally {
			spy.mockRestore()
		}
		await expect(failedRecords()).resolves.toEqual([
			`${FAILED_PREFIX}${ctx.providerId}:${stuck.assetId}`,
		])
		expect(ctx.fake.hasAsset(revived.assetId)).toBe(true)

		expect((await api.cleanupOrphans({ dryRun: false })).deleted).toBe(1)
		await expect(failedRecords()).resolves.toEqual([])
	})

	it('pages through large libraries', async () => {
		const api = getVideo(ctx.payload)
		const start = Date.parse(OLD)
		for (let i = 0; i < 1005; i++) {
			ctx.fake.addAsset({ createdAt: new Date(start + i * 60_000).toISOString() })
		}
		const result = await api.cleanupOrphans()
		expect(result.scanned).toBe(1005)
		expect(new Set(result.orphans.map((o) => o.assetId)).size).toBe(1005)
	})

	it('validates its arguments', async () => {
		const api = getVideo(ctx.payload)
		await expect(api.cleanupOrphans({ olderThanDays: -1 })).rejects.toThrow(/olderThanDays/)
		await expect(api.cleanupOrphans({ provider: 'nope' })).rejects.toThrow()
	})

	it('runs as a Payload jobs task, reporting only by default', async () => {
		const orphan = ctx.fake.addAsset({ createdAt: OLD })
		expect((ctx.payload.config.jobs?.tasks ?? []).map((t) => t.slug)).toContain(
			'videoCleanupOrphans',
		)
		const api = getVideo(ctx.payload)
		const cleanup = vi.spyOn(api, 'cleanupOrphans')
		const info = vi.spyOn(ctx.payload.logger, 'info')
		try {
			const jobs = ctx.payload.jobs as any
			await jobs.queue({ input: {}, overrideAccess: true, task: 'videoCleanupOrphans' })
			await jobs.run({ overrideAccess: true })
			expect(cleanup).toHaveBeenCalledWith(expect.objectContaining({ dryRun: true }))
			await expect(cleanup.mock.results[0]!.value).resolves.toMatchObject({
				deleted: 0,
				orphans: [{ assetId: orphan.assetId }],
			})
			expect(info.mock.calls.flat().join('\n')).toContain(`${ctx.providerId}:${orphan.assetId}`)
		} finally {
			cleanup.mockRestore()
			info.mockRestore()
		}
		expect(ctx.fake.hasAsset(orphan.assetId)).toBe(true)
	})

	it('has a CLI command: a dry run by default, --delete to delete', async () => {
		const orphan = ctx.fake.addAsset({ createdAt: OLD, title: 'CLI orphan' })
		const lines: string[] = []
		const io = {
			error: (l: string) => lines.push(`ERR ${l}`),
			log: (l: string) => lines.push(l),
			payload: ctx.payload,
		}

		await expect(runOrphans([], io)).resolves.toBe(0)
		expect(lines.join('\n')).toContain(orphan.assetId)
		expect(lines.join('\n')).toContain('Dry run: nothing was deleted')
		expect(ctx.fake.hasAsset(orphan.assetId)).toBe(true)

		lines.length = 0
		await expect(runOrphans(['--json', '--creator', 'nobody'], io)).resolves.toBe(0)
		expect(JSON.parse(lines.join('\n'))).toMatchObject({
			creator: 'nobody',
			dryRun: true,
			orphans: [],
		})

		lines.length = 0
		await expect(runOrphans(['--delete', '--older-than', '30'], io)).resolves.toBe(0)
		expect(lines.join('\n')).toContain('Deleted 1, failed 0.')
		expect(ctx.fake.hasAsset(orphan.assetId)).toBe(false)

		lines.length = 0
		await expect(runOrphans(['--older-than', 'soon'], io)).resolves.toBe(1)
		expect(lines[0]).toMatch(/^ERR --older-than/)
	})
})
