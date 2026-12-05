/**
 * @description Payload's jobs Local API for the plugin's tasks. Payload types `jobs.queue` against
 * the generated task slugs, and the dev config's generated types have none, so the suites reach the
 * API through this checked, loosely typed view.
 */
import type { Payload } from 'payload'

interface JobsApi {
	queue: (args: { input: object; overrideAccess: boolean; task: string }) => Promise<unknown>
	run: (args: { overrideAccess: boolean }) => Promise<unknown>
}

const isJobsApi = (value: unknown): value is JobsApi =>
	typeof value === 'object' &&
	value !== null &&
	'queue' in value &&
	typeof value.queue === 'function' &&
	'run' in value &&
	typeof value.run === 'function'

/** @description The slugs of the jobs tasks registered in the config. */
export const registeredTasks = (payload: Payload): string[] =>
	(payload.config.jobs.tasks ?? []).map((task) => task.slug)

/** @description Queues the task `task` and runs the queue. */
export const queueAndRun = async (payload: Payload, task: string): Promise<void> => {
	const jobs: unknown = payload.jobs
	if (!isJobsApi(jobs)) {
		throw new Error('payload.jobs has no queue/run API')
	}
	await jobs.queue({ input: {}, overrideAccess: true, task })
	await jobs.run({ overrideAccess: true })
}
