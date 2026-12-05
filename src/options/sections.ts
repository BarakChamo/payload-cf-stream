/**
 * @description Validation and defaults for the stats, playback and jobs sections of the plugin
 * options (see `../options.ts`).
 */
import type { VideoProvider } from '../core/provider.js'
import { STATS_ADMIN_SECTIONS, STATS_RANGES } from '../core/stats.js'
import type { ResolvedVideoOptions, VideoPluginOptions } from '../types.js'
import { isTruthy } from '../utils/guards.js'
import { fail, MAX_TOKEN_TTL_SECONDS, resolveTask } from './shared.js'

type StatsOptions = Exclude<VideoPluginOptions['stats'], false>

const checkStats = (statsOptions: StatsOptions, providers: VideoProvider[]): void => {
	const cacheSeconds = statsOptions?.cacheSeconds
	if (cacheSeconds !== undefined && !(cacheSeconds >= 0)) {
		fail('`stats.cacheSeconds` must be 0 or more')
	}
	if (isTruthy(statsOptions?.defaultRange) && !(statsOptions.defaultRange in STATS_RANGES)) {
		fail(`\`stats.defaultRange\` must be one of ${Object.keys(STATS_RANGES).join(', ')}`)
	}
	const adminOptions = statsOptions?.admin === false ? undefined : statsOptions?.admin
	for (const section of adminOptions?.sections ?? []) {
		if (!(STATS_ADMIN_SECTIONS as readonly string[]).includes(section)) {
			fail(
				`\`stats.admin.sections\` has an unknown section "${section}" (use ${STATS_ADMIN_SECTIONS.join(', ')})`,
			)
		}
	}
	for (const id of statsOptions?.providers ?? []) {
		if (!providers.some((p) => p.id === id)) {
			fail(`\`stats.providers\` names an unknown provider "${id}"`)
		}
	}
}

const resolveStatsAdmin = (statsOptions: StatsOptions): ResolvedVideoOptions['stats']['admin'] => {
	if (statsOptions?.admin === false) {
		return false
	}
	const adminOptions = statsOptions?.admin
	return {
		collapsed: adminOptions?.collapsed ?? false,
		sections: adminOptions?.sections ?? [...STATS_ADMIN_SECTIONS],
	}
}

/** @description Checks `stats` and fills its defaults. */
export const resolveStats = (
	options: VideoPluginOptions,
	providers: VideoProvider[],
): ResolvedVideoOptions['stats'] => {
	const statsOptions = options.stats === false ? undefined : options.stats
	checkStats(statsOptions, providers)
	return {
		admin: resolveStatsAdmin(statsOptions),
		cacheSeconds: statsOptions?.cacheSeconds ?? 900,
		defaultRange: statsOptions?.defaultRange ?? '30d',
		enabled: options.stats !== false,
		...(statsOptions?.providers ? { providers: statsOptions.providers } : {}),
	}
}

/** @description The token lifetime limits: `playback.expiresIn` and the providers' maximum. */
export const resolveTokenLifetime = (
	options: VideoPluginOptions,
	providers: VideoProvider[],
): { expiresIn: number; maxTokenTtlSeconds: number } => {
	const maxTokenTtlSeconds = Math.min(
		MAX_TOKEN_TTL_SECONDS,
		...providers.map((p) => p.maxTokenTtlSeconds ?? MAX_TOKEN_TTL_SECONDS),
	)
	const expiresIn = options.playback?.expiresIn ?? Math.min(3600, maxTokenTtlSeconds)
	if (!(expiresIn > 0 && expiresIn <= maxTokenTtlSeconds)) {
		fail(`\`playback.expiresIn\` must be between 1 and ${maxTokenTtlSeconds} seconds`)
	}
	return { expiresIn, maxTokenTtlSeconds }
}

/** @description Checks `upload.thumbnailTime`. */
export const resolveThumbnailTime = (options: VideoPluginOptions): number | undefined => {
	const thumbnailTime = options.upload?.thumbnailTime
	if (thumbnailTime !== undefined && !(Number.isFinite(thumbnailTime) && thumbnailTime >= 0)) {
		fail('`upload.thumbnailTime` must be a number of seconds (0 or more)')
	}
	return thumbnailTime
}

/** @description Checks `playback.coverDuration` and fills its defaults. */
export const resolveCoverDuration = (
	options: VideoPluginOptions,
): ResolvedVideoOptions['playback']['coverDuration'] => {
	const coverDurationOption = options.playback?.coverDuration ?? true
	const coverDuration =
		coverDurationOption === false
			? false
			: {
					factor: (coverDurationOption === true ? undefined : coverDurationOption.factor) ?? 2,
					marginSeconds:
						(coverDurationOption === true ? undefined : coverDurationOption.marginSeconds) ?? 600,
				}
	if (coverDuration !== false && !(coverDuration.factor >= 1 && coverDuration.marginSeconds >= 0)) {
		fail('`playback.coverDuration` needs `factor >= 1` and `marginSeconds >= 0`')
	}
	return coverDuration
}

/** @description Checks `syncPendingTask` and fills its defaults. */
export const resolveSyncPendingTask = (
	options: VideoPluginOptions,
): ResolvedVideoOptions['syncPendingTask'] => {
	const taskOption = options.syncPendingTask
	const taskConfig = typeof taskOption === 'object' ? taskOption : {}
	const batchSize = taskConfig.batchSize ?? 50
	if (isTruthy(taskOption) && !(Number.isInteger(batchSize) && batchSize >= 1)) {
		fail('`syncPendingTask.batchSize` must be a positive integer')
	}
	return isTruthy(taskOption)
		? { ...resolveTask('syncPendingTask', taskConfig, 'videoSyncPending'), batchSize }
		: undefined
}

/** @description Checks `orphans` and fills its defaults. */
export const resolveOrphans = (options: VideoPluginOptions): ResolvedVideoOptions['orphans'] => {
	const orphanOptions = options.orphans ?? {}
	const olderThanDays = orphanOptions.olderThanDays ?? 7
	if (!(Number.isFinite(olderThanDays) && olderThanDays >= 0)) {
		fail('`orphans.olderThanDays` must be a number of days (0 or more)')
	}
	const orphanCreator = orphanOptions.creator
	if (
		orphanCreator !== undefined &&
		orphanCreator !== false &&
		(typeof orphanCreator !== 'string' || !orphanCreator.trim())
	) {
		fail('`orphans.creator` must be a non-empty string, or `false` to consider every video')
	}
	const orphanTaskOption = orphanOptions.task
	const orphanTaskConfig = typeof orphanTaskOption === 'object' ? orphanTaskOption : {}
	return {
		...(orphanCreator === undefined ? {} : { creator: orphanCreator }),
		olderThanDays,
		...(isTruthy(orphanTaskOption)
			? {
					task: {
						...resolveTask('orphans.task', orphanTaskConfig, 'videoCleanupOrphans'),
						dryRun: orphanTaskConfig.dryRun !== false,
					},
				}
			: {}),
	}
}
