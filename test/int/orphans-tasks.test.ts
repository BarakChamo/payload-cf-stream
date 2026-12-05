import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { runOrphans } from '../../src/bin/orphans.js'
import { getVideo } from '../../src/index.js'
/**
 * @description `cleanupOrphans` as a Payload jobs task and as a CLI command (the API itself is in
 * orphans.test.ts).
 */
import { defined } from '../helpers/defined.js'
import { CAPABILITIES, setupTestPayload } from '../helpers/payload.js'
import type { TestContext } from '../helpers/payload.js'
import { cleanup } from './_helpers.js'
import { queueAndRun, registeredTasks } from './_jobs.js'
import { OLD, resetLibrary } from './_orphans.js'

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

describe.skipIf(!CAPABILITIES.adoptExisting)('cleanupOrphans', () => {
	it('runs as a Payload jobs task, reporting only by default', async () => {
		const orphan = ctx.fake.addAsset({ createdAt: OLD })
		expect(registeredTasks(ctx.payload)).toContain('videoCleanupOrphans')
		const api = getVideo(ctx.payload)
		const cleanupSpy = vi.spyOn(api, 'cleanupOrphans')
		const info = vi.spyOn(ctx.payload.logger, 'info')
		try {
			await queueAndRun(ctx.payload, 'videoCleanupOrphans')
			expect(cleanupSpy).toHaveBeenCalledWith(expect.objectContaining({ dryRun: true }))
			await expect(defined(cleanupSpy.mock.results[0]).value).resolves.toMatchObject({
				deleted: 0,
				orphans: [{ assetId: orphan.assetId }],
			})
			expect(info.mock.calls.flat().join('\n')).toContain(`${ctx.providerId}:${orphan.assetId}`)
		} finally {
			cleanupSpy.mockRestore()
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
		expect(lines[0]).toMatch(/^ERR --older-than/u)
	})
})
