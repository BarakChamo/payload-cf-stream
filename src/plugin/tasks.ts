/** @description The plugin's Payload jobs tasks (see `../plugin.ts`). */
import type { Config, TaskConfig } from 'payload'

import type { VideoService } from '../service.js'
import type { OrphanVideo, ResolvedVideoOptions, SyncPendingResult } from '../types.js'
import { isNonEmptyString } from '../utils/guards.js'

/** @description Output of the orphan cleanup jobs task (the orphans themselves are logged). */
interface CleanupOrphansSummary {
	deleted: number
	dryRun: boolean
	failed: number
	found: number
	recent: number
	scanned: number
}

type ScheduledTask = { autoRun: boolean; cron?: string; queue: string } | undefined

type JobsTask = NonNullable<NonNullable<Config['jobs']>['tasks']>[number]

const addTask = (config: Config, task: JobsTask): void => {
	config.jobs = {
		...config.jobs,
		tasks: [...(config.jobs?.tasks ?? []), task],
	}
}

/**
 * @description Registers `syncPendingTask`. Registered even when disabled: the task slug is part of
 * the jobs collection's schema.
 */
export const addSyncPendingTask = (
	config: Config,
	service: VideoService,
	task: NonNullable<ResolvedVideoOptions['syncPendingTask']>,
	enabled: boolean,
): void => {
	const syncTask: TaskConfig<{ input: object; output: SyncPendingResult }> = {
		slug: task.slug,
		handler: async ({ req }) => ({
			output: enabled
				? await service.syncPending({ limit: task.batchSize, req })
				: { checked: 0, failed: 0, missing: 0 },
		}),
		label: 'Videos: sync pending videos',
		retries: 0,
		...(enabled && task.schedule ? { schedule: task.schedule } : {}),
	}
	addTask(config, syncTask)
}

const orphanOutcome = (o: OrphanVideo): string => {
	if (o.deleted) {
		return 'deleted'
	}
	return isNonEmptyString(o.deleteError) ? `delete failed: ${o.deleteError}` : 'would be deleted'
}

/** @description Registers `orphans.task` (registered even when disabled, like the sync task). */
export const addCleanupOrphansTask = (
	config: Config,
	service: VideoService,
	orphanTask: NonNullable<ResolvedVideoOptions['orphans']['task']>,
	enabled: boolean,
): void => {
	const cleanupTask: TaskConfig<{ input: object; output: CleanupOrphansSummary }> = {
		slug: orphanTask.slug,
		handler: async ({ req }) => {
			if (!enabled) {
				return {
					output: {
						deleted: 0,
						dryRun: orphanTask.dryRun,
						failed: 0,
						found: 0,
						recent: 0,
						scanned: 0,
					},
				}
			}
			const { orphans, ...result } = await service.cleanupOrphans({
				dryRun: orphanTask.dryRun,
				req,
			})
			for (const o of orphans) {
				req.payload.logger.info(
					`[payload-video-streaming] orphan ${o.provider}:${o.assetId} "${o.title ?? ''}" (${o.reason}): ${orphanOutcome(o)}`,
				)
			}
			return {
				output: {
					deleted: result.deleted,
					dryRun: result.dryRun,
					failed: result.failed,
					found: orphans.length,
					recent: result.recent,
					scanned: result.scanned,
				},
			}
		},
		label: 'Videos: clean up orphaned provider videos',
		retries: 0,
		...(enabled && orphanTask.schedule ? { schedule: orphanTask.schedule } : {}),
	}
	addTask(config, cleanupTask)
}

/** @description Adds the tasks' cron schedules to `jobs.autoRun`, when they run automatically. */
export const addAutoRun = (config: Config, tasks: ScheduledTask[], enabled: boolean): void => {
	for (const scheduled of tasks) {
		if (enabled && scheduled?.autoRun === true && isNonEmptyString(scheduled.cron) && config.jobs) {
			const jobs = config.jobs
			const entry = { cron: scheduled.cron, queue: scheduled.queue }
			const existing = jobs.autoRun
			jobs.autoRun =
				typeof existing === 'function'
					? async (payload) => [...(await existing(payload)), entry]
					: [...(existing ?? []), entry]
		}
	}
}
