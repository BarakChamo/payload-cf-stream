import type { Config } from 'payload'
import { describe, expect, it } from 'vitest'

import { resolveOptions } from '../../src/options.js'
import type { VideoPluginOptions } from '../../src/types.js'
import { defined } from '../helpers/defined.js'
import { typed } from '../helpers/typed.js'
import { base, pluginConfig, taskOf, tasksOf } from './options-support.js'

const apply = (options: Partial<VideoPluginOptions>, config: Partial<Config> = {}): Config =>
	pluginConfig({ ...base, ...options }, { collections: [], ...config })

describe('videoPlugin jobs wiring', () => {
	it('adds no task by default', () => {
		expect(tasksOf(apply({}))).toStrictEqual([])
	})

	it('registers the task, schedule and an autoRun entry from `cron`, keeping existing jobs config', () => {
		const existingTask = { handler: () => ({ output: {} }), slug: 'mine' }
		const config = apply(
			{ syncPendingTask: { cron: '*/2 * * * *' } },
			{
				jobs: {
					autoRun: [{ cron: '0 * * * *', queue: 'default' }],
					tasks: [typed(existingTask)],
				},
			},
		)
		expect(tasksOf(config)).toStrictEqual(['mine', 'videoSyncPending'])
		const task = taskOf(config, 'videoSyncPending')
		expect(task.schedule).toStrictEqual([{ cron: '*/2 * * * *', queue: 'videos' }])
		expect(defined(config.jobs).autoRun).toStrictEqual([
			{ cron: '0 * * * *', queue: 'default' },
			{ cron: '*/2 * * * *', queue: 'videos' },
		])
	})

	it('extends an autoRun function and respects autoRun: false', async () => {
		const fnConfig = apply(
			{ syncPendingTask: { cron: '* * * * *' } },
			{ jobs: { autoRun: async () => [{ cron: '0 0 * * *', queue: 'nightly' }] } },
		)
		const autoRun = typed<(p: unknown) => Promise<unknown[]>>(defined(fnConfig.jobs).autoRun)
		await expect(autoRun({})).resolves.toStrictEqual([
			{ cron: '0 0 * * *', queue: 'nightly' },
			{ cron: '* * * * *', queue: 'videos' },
		])
		const manual = apply({ syncPendingTask: { autoRun: false, cron: '* * * * *' } })
		expect(defined(manual.jobs).autoRun).toBeUndefined()
		expect(tasksOf(manual)).toStrictEqual(['videoSyncPending'])
	})

	it('keeps the task (for the jobs schema) but no schedule or autoRun when disabled', () => {
		const config = apply({
			disabled: true,
			providers: [],
			syncPendingTask: { autoRun: true, cron: '* * * * *' },
		})
		const tasks = defined(defined(config.jobs).tasks)
		expect(tasks.map((t) => t.slug)).toHaveLength(1)
		expect(defined(tasks[0]).schedule).toBeUndefined()
		expect(defined(config.jobs).autoRun).toBeUndefined()
	})

	it('registers the orphan cleanup task only when asked, next to the sync task', () => {
		expect(tasksOf(apply({ orphans: { olderThanDays: 3 } }))).toStrictEqual([])
		const config = apply({
			orphans: { task: { cron: '0 3 * * 0' } },
			syncPendingTask: { cron: '*/5 * * * *' },
		})
		expect(tasksOf(config)).toStrictEqual(['videoSyncPending', 'videoCleanupOrphans'])
		expect(taskOf(config, 'videoCleanupOrphans').schedule).toStrictEqual([
			{ cron: '0 3 * * 0', queue: 'videos' },
		])
		expect(defined(config.jobs).autoRun).toStrictEqual([
			{ cron: '*/5 * * * *', queue: 'videos' },
			{ cron: '0 3 * * 0', queue: 'videos' },
		])
		const disabled = apply({
			disabled: true,
			orphans: { task: { cron: '0 3 * * 0' } },
			providers: [],
		})
		expect(tasksOf(disabled)).toStrictEqual(['videoCleanupOrphans'])
		expect(defined(disabled.jobs).autoRun).toBeUndefined()
	})
})

describe('orphan cleanup options', () => {
	it('defaults to a 7-day grace period, no creator and no task', () => {
		expect(resolveOptions(base).orphans).toStrictEqual({ olderThanDays: 7 })
	})

	it('resolves the creator, grace period and task', () => {
		expect(
			resolveOptions({ ...base, orphans: { creator: 'my-site', olderThanDays: 0 } }).orphans,
		).toStrictEqual({ creator: 'my-site', olderThanDays: 0 })
		expect(resolveOptions({ ...base, orphans: { creator: false } }).orphans.creator).toBe(false)
		expect(resolveOptions({ ...base, orphans: { task: true } }).orphans.task).toStrictEqual({
			autoRun: false,
			cron: undefined,
			dryRun: true,
			queue: 'videos',
			schedule: undefined,
			slug: 'videoCleanupOrphans',
		})
		expect(
			resolveOptions({
				...base,
				orphans: {
					task: {
						autoRun: false,
						cron: '0 3 * * *',
						dryRun: false,
						queue: 'nightly',
						slug: 'orphans',
					},
				},
			}).orphans.task,
		).toStrictEqual({
			autoRun: false,
			cron: '0 3 * * *',
			dryRun: false,
			queue: 'nightly',
			schedule: [{ cron: '0 3 * * *', queue: 'nightly' }],
			slug: 'orphans',
		})
	})

	it.each([
		[{ olderThanDays: -1 }, /olderThanDays/u],
		[{ olderThanDays: Number.NaN }, /olderThanDays/u],
		[{ creator: '' }, /orphans.creator/u],
		[{ creator: 42 }, /orphans.creator/u],
		[{ task: { cron: 'weekly' } }, /orphans.task.cron/u],
	])('rejects invalid orphans option %#', (orphans, error) => {
		expect(() => resolveOptions({ ...base, orphans: typed(orphans) })).toThrow(error)
	})
})
