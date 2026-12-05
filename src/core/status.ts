/**
 * @description Provider-neutral processing status of a video. Every provider maps its own states
 * onto these.
 *
 * - `waiting`: the provider is waiting for the upload (the file hasn't arrived yet)
 * - `queued`: received (or being fetched from a URL), waiting to be processed
 * - `processing`: encoding; `progress` holds a percentage when the provider reports one
 * - `ready`: playable
 * - `error`: processing failed (see the document's `error` field)
 */
export type VideoStatus = 'error' | 'processing' | 'queued' | 'ready' | 'waiting'

export const VIDEO_STATUSES: readonly VideoStatus[] = [
	'waiting',
	'queued',
	'processing',
	'ready',
	'error',
] as const

export const VIDEO_STATUS_LABELS: Record<VideoStatus, string> = {
	error: 'Error',
	processing: 'Processing',
	queued: 'Queued',
	ready: 'Ready',
	waiting: 'Waiting for upload',
}

/** @description Statuses after which a video no longer changes on its own (the sync job skips them). */
export const SETTLED_STATUSES: readonly VideoStatus[] = ['ready', 'error'] as const

export const isVideoStatus = (value: unknown): value is VideoStatus =>
	typeof value === 'string' && (VIDEO_STATUSES as readonly string[]).includes(value)
