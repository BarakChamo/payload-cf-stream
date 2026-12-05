import type { TaskConfig } from 'payload'

import { nonEmpty } from '../utils/guards.js'

/** @description Signed tokens never live longer than this, whatever the providers allow. */
export const MAX_TOKEN_TTL_SECONDS = 24 * 60 * 60

export const fail = (message: string): never => {
	throw new Error(`[payload-video-streaming] ${message}`)
}

export const FIELD_NAME_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/u

/** @description Collection slugs: letters, digits, `-` and `_`. */
export const SLUG_RE = /^[a-zA-Z0-9\-_]+$/u

export interface TaskOption {
	autoRun?: boolean
	cron?: string
	queue?: string
	schedule?: TaskConfig['schedule']
	slug?: string
}

export interface ResolvedTask {
	autoRun: boolean
	cron: string | undefined
	queue: string
	schedule: TaskConfig['schedule']
	slug: string
}

/**
 * @description The schedule settings shared by the plugin's jobs tasks (`syncPendingTask`,
 * `orphans.task`).
 */
export const resolveTask = (
	name: string,
	config: TaskOption,
	defaultSlug: string,
): ResolvedTask => {
	const cron = nonEmpty(config.cron?.trim())
	if (cron !== undefined && ![5, 6].includes(cron.split(/\s+/u).length)) {
		fail(`\`${name}.cron\` must be a cron expression with 5 fields (or 6 with seconds)`)
	}
	const queue = nonEmpty(config.queue?.trim()) ?? 'videos'
	return {
		autoRun: cron !== undefined && config.autoRun !== false,
		cron,
		queue,
		schedule: config.schedule ?? (cron === undefined ? undefined : [{ cron, queue }]),
		slug: nonEmpty(config.slug) ?? defaultSlug,
	}
}
